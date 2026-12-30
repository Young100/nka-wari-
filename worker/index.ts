interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  SUPABASE_ANON_KEY?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  APP_BASE_URL?: string;
}

type JsonRecord = Record<string, unknown>;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readConfig(env: Env): { url: string; key: string } | null {
  const rawUrl = env.SUPABASE_URL?.trim();
  const key = env.SUPABASE_PUBLISHABLE_KEY?.trim() || env.SUPABASE_ANON_KEY?.trim();
  if (!rawUrl || !key) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return null;
    return { url: parsed.toString().replace(/\/$/, ""), key };
  } catch {
    return null;
  }
}

class SupabaseQueryError extends Error {
  readonly resource: string;
  readonly status: number;
  readonly code: string | null;

  constructor(resource: string, status: number, code: string | null) {
    super("SUPABASE_QUERY_FAILED");
    this.name = "SupabaseQueryError";
    this.resource = resource;
    this.status = status;
    this.code = code;
  }
}

async function supabaseRequest<T>(
  config: { url: string; key: string },
  token: string,
  resource: string,
  query: Record<string, string>
): Promise<T> {
  const url = new URL(`/rest/v1/${resource}`, config.url);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const response = await fetch(url, {
    method: "GET",
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(8_000),
    headers: {
      apikey: config.key,
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    },
  });
  if (response.status === 401 || response.status === 403) {
    throw new Error("SUPABASE_ACCESS_DENIED");
  }
  if (!response.ok) {
    let code: string | null = null;
    try {
      const body: unknown = await response.json();
      if (isRecord(body) && typeof body.code === "string") code = body.code;
    } catch {
      // Keep diagnostics limited to the HTTP status if the response is not JSON.
    }
    throw new SupabaseQueryError(resource, response.status, code);
  }
  return (await response.json()) as T;
}

function accountKind(accountType: unknown, providerCode: unknown): string {
  const value = String(providerCode ?? accountType ?? "").trim().toUpperCase();
  const known: Record<string, string> = {
    CASH: "CASH",
    BANK: "BANK",
    ORANGE_MONEY: "ORANGE_MONEY",
    ORANGE: "ORANGE_MONEY",
    OM: "ORANGE_MONEY",
    MOOV_MONEY: "MOOV_MONEY",
    MOOV: "MOOV_MONEY",
    TELECEL_MONEY: "TELECEL_MONEY",
    TELECEL: "TELECEL_MONEY",
    WAVE: "WAVE",
    SAVINGS: "SAVINGS",
    MOBILE_MONEY_MANUAL: "MOBILE_MONEY_MANUAL",
  };
  return known[value] ?? "CASH";
}

async function getSpacesOverview(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) {
    return json({ error: "SUPABASE_NOT_CONFIGURED", message: "Configuration Supabase absente côté Worker." }, 503);
  }

  const auth = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(auth);
  if (!match || match[1].length > 16_384) {
    return json({ error: "UNAUTHORIZED", message: "Authentification requise." }, 401);
  }
  const token = match[1];
  let diagnosticStage = "supabase_auth_request";

  try {
    const identityResponse = await fetch(`${config.url}/auth/v1/user`, {
      method: "GET",
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(8_000),
      headers: { apikey: config.key, Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    if (identityResponse.status === 401 || identityResponse.status === 403) {
      return json({ error: "UNAUTHORIZED", message: "Session invalide ou expirée." }, 401);
    }
    if (!identityResponse.ok) {
      return json({ error: "AUTH_UNAVAILABLE", message: "Vérification Supabase temporairement indisponible." }, 503);
    }
    diagnosticStage = "supabase_auth_response";
    const identity: unknown = await identityResponse.json();
    if (!isRecord(identity) || typeof identity.id !== "string" || !UUID_PATTERN.test(identity.id)) {
      return json({ error: "UNAUTHORIZED", message: "Identité Supabase invalide." }, 401);
    }
    const userId = identity.id;

    // Every Data API request carries the verified end-user JWT: PostgreSQL RLS
    // remains the authorization boundary; no service-role key is used.
    diagnosticStage = "workspace_members";
    const memberships = await supabaseRequest<JsonRecord[]>(config, token, "workspace_members", {
      select: "workspace_id,user_id,role,status",
      user_id: `eq.${userId}`,
      status: "eq.active",
    });
    const workspaceIds = [...new Set(memberships
      .map((row) => row.workspace_id)
      .filter((id): id is string => typeof id === "string" && UUID_PATTERN.test(id)))];

    if (workspaceIds.length === 0) {
      diagnosticStage = "user_profiles_without_membership";
      const profiles = await supabaseRequest<JsonRecord[]>(config, token, "user_profiles", {
        select: "id,display_name",
        id: `eq.${userId}`,
        limit: "1",
      });
      return json({
        user: { id: userId, email: typeof identity.email === "string" ? identity.email : null,
          fullName: typeof profiles[0]?.display_name === "string" ? profiles[0].display_name : null,
          defaultCurrency: "XOF" },
        personalSpace: null, businessSpaces: [], accounts: [],
      });
    }

    const ids = `in.(${workspaceIds.join(",")})`;
    diagnosticStage = "workspace_data_queries";
    const [workspaces, activities, accounts, balances, profiles] = await Promise.all([
      supabaseRequest<JsonRecord[]>(config, token, "workspaces", {
        select: "id,type,owner_user_id,name,legal_form,ifu_number,rccm_number,status,created_at,updated_at",
        id: ids, status: "eq.active", order: "created_at.asc",
      }),
      supabaseRequest<JsonRecord[]>(config, token, "business_activities", {
        select: "id,workspace_id,workspace_type,code,name,description,sector,status,created_at",
        workspace_id: ids, workspace_type: "eq.business", status: "eq.active",
        order: "created_at.asc",
      }),
      supabaseRequest<JsonRecord[]>(config, token, "financial_accounts", {
        select: "id,workspace_id,workspace_type,activity_id,name,account_type,provider_code,currency,status",
        workspace_id: ids, order: "created_at.asc",
      }),
      supabaseRequest<JsonRecord[]>(config, token, "account_balances", {
        select: "financial_account_id,balance,currency",
        workspace_id: ids,
      }),
      supabaseRequest<JsonRecord[]>(config, token, "user_profiles", {
        select: "id,display_name",
        id: `eq.${userId}`, limit: "1",
      }),
    ]);

    diagnosticStage = "map_workspace_data";
    const balanceByAccount = new Map<string, number>();
    for (const row of balances) {
      if (typeof row.financial_account_id !== "string") continue;
      const amount = Number(row.balance ?? 0);
      balanceByAccount.set(row.financial_account_id, Number.isFinite(amount) ? amount : 0);
    }

    const personal = workspaces.find((space) => space.type === "personal");
    const businessSpaces = workspaces
      .filter((space) => space.type === "business")
      .map((space) => ({
        id: space.id,
        name: space.name,
        legalForm: space.legal_form ?? null,
        ifuNumber: space.ifu_number ?? null,
        rccmNumber: space.rccm_number ?? null,
        primaryCurrency: "XOF",
        countryCode: "BF",
        activities: activities
          .filter((activity) => activity.workspace_id === space.id)
          .map((activity) => ({
            id: activity.id,
            businessSpaceId: activity.workspace_id,
            code: activity.code ?? null,
            name: activity.name,
            sector: activity.sector ?? activity.description,
            isActive: activity.status === "active",
          })),
      }));

    const mappedAccounts = accounts.map((account) => ({
      id: account.id,
      spaceType: account.workspace_type === "business" ? "BUSINESS" : "PERSONAL",
      businessSpaceId: account.workspace_type === "business" ? account.workspace_id : null,
      activityId: account.activity_id ?? null,
      name: account.name,
      accountKind: accountKind(account.account_type, account.provider_code),
      providerName: account.provider_code ?? null,
      currency: account.currency ?? "XOF",
      computedBalance: typeof account.id === "string" ? balanceByAccount.get(account.id) ?? 0 : 0,
      status: account.status === "closed" ? "ARCHIVÉ" : "ACTIF",
    }));

    diagnosticStage = "build_overview_response";
    return json({
      user: {
        id: userId,
        email: typeof identity.email === "string" ? identity.email : null,
        fullName: typeof profiles[0]?.display_name === "string" ? profiles[0].display_name : null,
        defaultCurrency: "XOF",
      },
      personalSpace: personal ? {
        id: personal.id, label: personal.name, primaryCurrency: "XOF",
      } : null,
      businessSpaces,
      accounts: mappedAccounts,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "SUPABASE_ACCESS_DENIED") {
      return json({ error: "FORBIDDEN", message: "Accès aux données refusé par les règles Supabase." }, 403);
    }
    if (error instanceof SupabaseQueryError) {
      return json({
        error: "WORKSPACE_OVERVIEW_QUERY_FAILED",
        resource: error.resource,
        upstreamStatus: error.status,
        upstreamCode: error.code,
        message: "Une requête Supabase a échoué. Le diagnostic identifie la table ou vue concernée sans exposer de données personnelles.",
      }, 503);
    }
    return json({
      error: "WORKSPACE_OVERVIEW_UNAVAILABLE",
      message: "Le Worker n’a pas pu joindre Supabase ou traiter sa réponse.",
      diagnostic: error instanceof Error ? error.name : "UNKNOWN_ERROR",
      diagnosticMessage: error instanceof Error
        ? error.message.slice(0, 240)
        : String(error).slice(0, 240),
      stage: diagnosticStage,
    }, 503);
  }
}


async function getLedgerTransactions(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(auth);
  if (!match || match[1].length > 16_384) {
    return json({ error: "UNAUTHORIZED", message: "Authentification requise." }, 401);
  }

  let stage = "supabase_auth_request";
  try {
    const identityResponse = await fetch(config.url + "/auth/v1/user", {
      method: "GET", cache: "no-store", redirect: "manual",
      signal: AbortSignal.timeout(8_000),
      headers: { apikey: config.key, Authorization: "Bearer " + match[1], Accept: "application/json" },
    });
    if (identityResponse.status === 401 || identityResponse.status === 403) {
      return json({ error: "UNAUTHORIZED", message: "Session invalide ou expirée." }, 401);
    }
    if (!identityResponse.ok) return json({ error: "AUTH_UNAVAILABLE" }, 503);
    const identity: unknown = await identityResponse.json();
    if (!isRecord(identity) || typeof identity.id !== "string" || !UUID_PATTERN.test(identity.id)) {
      return json({ error: "UNAUTHORIZED" }, 401);
    }

    stage = "workspace_members";
    const memberships = await supabaseRequest<JsonRecord[]>(config, match[1], "workspace_members", {
      select: "workspace_id", user_id: "eq." + identity.id, status: "eq.active",
    });
    const workspaceIds = [...new Set(memberships
      .map((row) => row.workspace_id)
      .filter((id): id is string => typeof id === "string" && UUID_PATTERN.test(id)))];
    if (workspaceIds.length === 0) return json([]);

    stage = "transactions";
    const transactions = await supabaseRequest<JsonRecord[]>(config, match[1], "transactions", {
      select: "id,workspace_id,workspace_type,activity_id,transaction_type,status,amount,currency,financial_account_id,description,reference,transaction_date,adjustment_direction,related_transaction_id,reversal_of_transaction_id,interspace_transfer_id,category,channel,attachment_reference,created_at",
      workspace_id: "in.(" + workspaceIds.join(",") + ")",
      status: "neq.cancelled",
      order: "transaction_date.desc,created_at.desc",
      limit: "500",
    });
    if (transactions.length === 0) return json([]);

    const transactionIds = transactions
      .map((row) => row.id)
      .filter((id): id is string => typeof id === "string" && UUID_PATTERN.test(id));
    const idsFilter = "in.(" + transactionIds.join(",") + ")";

    stage = "transaction_entries";
    const entries = await supabaseRequest<JsonRecord[]>(config, match[1], "transaction_entries", {
      select: "id,transaction_id,financial_account_id,amount,currency,entry_role,reversal_of_entry_id,created_at",
      transaction_id: idsFilter,
      order: "created_at.asc",
    });

    const accountIds = [...new Set([
      ...entries.map((row) => row.financial_account_id),
      ...transactions.map((row) => row.financial_account_id),
    ].filter((id): id is string => typeof id === "string" && UUID_PATTERN.test(id)))];
    let accounts: JsonRecord[] = [];
    if (accountIds.length > 0) {
      stage = "financial_accounts";
      accounts = await supabaseRequest<JsonRecord[]>(config, match[1], "financial_accounts", {
        select: "id,workspace_id,workspace_type,activity_id,name,currency,status",
        id: "in.(" + accountIds.join(",") + ")",
      });
    }

    const accountById = new Map(accounts
      .filter((row) => typeof row.id === "string")
      .map((row) => [row.id as string, row]));
    const entriesByTransaction = new Map<string, JsonRecord[]>();
    for (const entry of entries) {
      if (typeof entry.transaction_id !== "string") continue;
      const group = entriesByTransaction.get(entry.transaction_id) ?? [];
      group.push(entry);
      entriesByTransaction.set(entry.transaction_id, group);
    }

    const mapped: JsonRecord[] = [];
    for (const tx of transactions) {
      if (typeof tx.id !== "string") continue;
      const txType = String(tx.transaction_type ?? "").toLowerCase();
      const entryKindByType: Record<string, string> = {
        income: "INCOME", revenue: "INCOME", expense: "EXPENSE", transfer: "TRANSFER",
        opening_balance: "OPENING_BALANCE", adjustment: "ADJUSTMENT", compensation: "COMPENSATION",
      };
      const entryKind = entryKindByType[txType] ?? "ADJUSTMENT";
      const txEntries = entriesByTransaction.get(tx.id) ?? [];
      const rows = txEntries.length > 0 ? txEntries : [{
        financial_account_id: tx.financial_account_id,
        amount: tx.amount,
        currency: tx.currency,
        entry_role: txType,
        reversal_of_entry_id: null,
      }];

      for (const entry of rows) {
        if (typeof entry.financial_account_id !== "string") continue;
        const account = accountById.get(entry.financial_account_id);
        if (!account) continue;
        const signedAmount = Number(entry.amount ?? 0);
        if (!Number.isFinite(signedAmount)) continue;
        const role = String(entry.entry_role ?? "").toLowerCase();
        const direction = signedAmount < 0 || role.includes("out") || role.includes("debit")
          ? "DEBIT" : "CREDIT";
        const amount = Math.abs(signedAmount);
        if (amount <= 0) continue;
        mapped.push({
          id: tx.id,
          referenceCode: typeof tx.reference === "string" ? tx.reference : null,
          accountId: entry.financial_account_id,
          accountName: typeof account.name === "string" ? account.name : "Compte",
          spaceType: account.workspace_type === "business" ? "BUSINESS" : "PERSONAL",
          businessSpaceId: account.workspace_type === "business" ? account.workspace_id ?? null : null,
          activityId: account.activity_id ?? tx.activity_id ?? null,
          direction,
          entryKind,
          amount,
          currency: entry.currency ?? account.currency ?? tx.currency ?? "XOF",
          category: typeof tx.category === "string" && tx.category.trim() ? tx.category : entryKind,
          label: typeof tx.description === "string" && tx.description.trim()
            ? tx.description : "Opération",
          channel: typeof tx.channel === "string" ? tx.channel : "MANUAL",
          status: tx.status === "draft" ? "DRAFT" : "VALIDATED",
          origin: typeof entry.entry_role === "string" ? entry.entry_role : txType,
          reconciled: tx.status === "validated",
          attachmentName: typeof tx.attachment_reference === "string" ? tx.attachment_reference : null,
          transferGroupId: entryKind === "TRANSFER"
            ? (typeof tx.interspace_transfer_id === "string" ? tx.interspace_transfer_id : tx.id)
            : null,
          reversalOfId: typeof tx.reversal_of_transaction_id === "string"
            ? tx.reversal_of_transaction_id : null,
          occurredAt: typeof tx.transaction_date === "string" ? tx.transaction_date : null,
        });
      }
    }
    return json(mapped);
  } catch (error) {
    if (error instanceof Error && error.message === "SUPABASE_ACCESS_DENIED") {
      return json({ error: "FORBIDDEN", message: "Accès aux écritures refusé par les règles Supabase." }, 403);
    }
    if (error instanceof SupabaseQueryError) {
      return json({
        error: "LEDGER_TRANSACTIONS_QUERY_FAILED", resource: error.resource,
        upstreamStatus: error.status, upstreamCode: error.code, stage,
        message: "La lecture du journal a échoué sur une ressource Supabase.",
      }, 503);
    }
    return json({
      error: "LEDGER_TRANSACTIONS_UNAVAILABLE", stage,
      diagnostic: error instanceof Error ? error.name : "UNKNOWN_ERROR",
    }, 503);
  }
}

async function createPersonalSpace(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED", message: "Configuration Supabase absente côté Worker." }, 503);
  const auth = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(auth);
  if (!match || match[1].length > 16_384) return json({ error: "UNAUTHORIZED", message: "Authentification requise." }, 401);

  let label = "Mon Espace Personnel";
  try {
    const body: unknown = await request.json();
    if (isRecord(body) && typeof body.label === "string" && body.label.trim()) label = body.label.trim().slice(0, 120);
  } catch {
    return json({ error: "INVALID_REQUEST", message: "Corps JSON invalide." }, 400);
  }

  const token = match[1];
  let stage = "supabase_auth_request";
  try {
    const identityResponse = await fetch(`${config.url}/auth/v1/user`, {
      method: "GET", cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(8_000),
      headers: { apikey: config.key, Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    if (identityResponse.status === 401 || identityResponse.status === 403) return json({ error: "UNAUTHORIZED", message: "Session invalide ou expirée." }, 401);
    if (!identityResponse.ok) return json({ error: "AUTH_UNAVAILABLE", message: "Vérification Supabase temporairement indisponible." }, 503);
    const identity: unknown = await identityResponse.json();
    if (!isRecord(identity) || typeof identity.id !== "string" || !UUID_PATTERN.test(identity.id)) {
      return json({ error: "UNAUTHORIZED", message: "Identité Supabase invalide." }, 401);
    }

    stage = "create_personal_workspace_rpc";
    const response = await fetch(new URL("/rest/v1/rpc/create_personal_workspace", config.url), {
      method: "POST",
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(8_000),
      headers: {
        apikey: config.key,
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_name: label }),
    });

    if (!response.ok) {
      let code: string | null = null;
      try {
        const payload: unknown = await response.json();
        if (isRecord(payload) && typeof payload.code === "string") code = payload.code;
      } catch {
        // Keep diagnostics limited to the HTTP status and PostgreSQL code.
      }
      throw new SupabaseQueryError("rpc/create_personal_workspace", response.status, code);
    }

    const result: unknown = await response.json();
    const row = Array.isArray(result) ? result[0] : null;
    if (!isRecord(row) || typeof row.workspace_id !== "string") {
      return json({
        error: "INVALID_SUPABASE_RESPONSE",
        message: "Supabase n’a pas retourné l’identifiant de l’espace créé.",
      }, 502);
    }

    return json({
      id: row.workspace_id,
      label: typeof row.workspace_name === "string" ? row.workspace_name : label,
      primaryCurrency: "XOF",
    });
  } catch (error) {
    if (error instanceof Error && error.message === "SUPABASE_ACCESS_DENIED") {
      return json({ error: "FORBIDDEN", message: "Accès à la création de l’espace refusé par les règles Supabase." }, 403);
    }
    if (error instanceof SupabaseQueryError) {
      return json({
        error: "PERSONAL_SPACE_CREATE_QUERY_FAILED", resource: error.resource,
        upstreamStatus: error.status, upstreamCode: error.code,
        message: "Supabase a refusé la création ou la lecture de l’espace personnel.", stage,
      }, 503);
    }
    return json({
      error: "PERSONAL_SPACE_CREATE_UNAVAILABLE", message: "Le Worker n’a pas pu créer l’espace personnel.",
      diagnostic: error instanceof Error ? error.name : "UNKNOWN_ERROR",
      diagnosticMessage: error instanceof Error ? error.message.slice(0, 240) : String(error).slice(0, 240), stage,
    }, 503);
  }
}


async function createBusinessWorkspace(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);

  const auth = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(auth);
  if (!match || match[1].length > 16_384) {
    return json({ error: "UNAUTHORIZED", message: "Authentification requise." }, 401);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "INVALID_REQUEST", message: "Corps JSON invalide." }, 400);
  }

  if (!isRecord(body)) return json({ error: "INVALID_REQUEST" }, 400);
  const requestId = typeof body.requestId === "string" ? body.requestId : "";
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const legalForm = typeof body.legalForm === "string" ? body.legalForm.trim() : "";
  const ifuNumber = typeof body.ifuNumber === "string" ? body.ifuNumber.trim() : "";
  const rccmNumber = typeof body.rccmNumber === "string" ? body.rccmNumber.trim() : "";
  const activityName = typeof body.activityName === "string" ? body.activityName.trim() : "";
  const sector = typeof body.sector === "string" ? body.sector.trim() : "";

  if (!UUID_PATTERN.test(requestId)) return json({ error: "INVALID_REQUEST_ID" }, 400);
  if (!name || name.length > 120 || !legalForm || legalForm.length > 80
    || ifuNumber.length > 60 || rccmNumber.length > 60
    || !activityName || activityName.length > 120 || !sector || sector.length > 120) {
    return json({ error: "INVALID_BUSINESS_SPACE_FIELDS" }, 400);
  }

  try {
    const response = await fetch(new URL("/rest/v1/rpc/create_business_workspace", config.url), {
      method: "POST",
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(8_000),
      headers: {
        apikey: config.key,
        Authorization: `Bearer ${match[1]}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_request_id: requestId,
        p_name: name,
        p_legal_form: legalForm,
        p_ifu_number: ifuNumber || null,
        p_rccm_number: rccmNumber || null,
        p_activity_name: activityName,
        p_sector: sector,
      }),
    });

    if (!response.ok) {
      let code: string | null = null;
      try {
        const payload: unknown = await response.json();
        if (isRecord(payload) && typeof payload.code === "string") code = payload.code;
      } catch {
        // Keep diagnostics limited to the HTTP status and PostgreSQL code.
      }
      if (response.status === 401 || response.status === 403) {
        return json({ error: "FORBIDDEN", message: "La création de l’espace professionnel a été refusée." }, 403);
      }
      return json({
        error: "BUSINESS_SPACE_CREATE_FAILED",
        upstreamStatus: response.status,
        upstreamCode: code,
        message: "Supabase n’a pas pu créer l’espace professionnel.",
      }, 503);
    }

    const result: unknown = await response.json();
    if (!isRecord(result) || typeof result.id !== "string"
      || !Array.isArray(result.activities) || result.activities.length < 1) {
      return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    }
    return json(result, 201);
  } catch (error) {
    return json({
      error: "BUSINESS_SPACE_CREATE_UNAVAILABLE",
      diagnostic: error instanceof Error ? error.name : "UNKNOWN_ERROR",
    }, 503);
  }
}

async function createLedgerAccount(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get("Authorization") ?? "");
  if (!match || match[1].length > 16_384) return json({ error: "UNAUTHORIZED" }, 401);

  let body: unknown;
  try { body = await request.json(); } catch {
    return json({ error: "INVALID_REQUEST", message: "Corps JSON invalide." }, 400);
  }
  if (!isRecord(body)) return json({ error: "INVALID_REQUEST" }, 400);

  const kind = typeof body.accountKind === "string" ? body.accountKind : "";
  const kinds: Record<string, string> = {
    CASH: "cash", BANK: "bank", SAVINGS: "savings",
    ORANGE_MONEY: "mobile_money", MOOV_MONEY: "mobile_money",
    TELECEL_MONEY: "mobile_money", WAVE: "mobile_money",
    MOBILE_MONEY_MANUAL: "other",
  };
  if (!kinds[kind]) return json({ error: "INVALID_ACCOUNT_KIND" }, 400);

  const spaceType = body.spaceType === "BUSINESS" ? "business"
    : body.spaceType === "PERSONAL" ? "personal" : null;
  const workspaceId = spaceType === "business" ? body.businessSpaceId
    : spaceType === "personal" ? body.personalSpaceId : null;
  const activityId = body.activityId ?? null;
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const currency = typeof body.currency === "string" ? body.currency.trim().toUpperCase() : "XOF";
  const openingRaw = body.openingBalance ?? 0;
  const opening = typeof openingRaw === "number" ? openingRaw
    : typeof openingRaw === "string" && openingRaw.trim() ? Number(openingRaw.trim()) : NaN;

  if (!spaceType || typeof workspaceId !== "string" || !UUID_PATTERN.test(workspaceId)) {
    return json({ error: "INVALID_WORKSPACE", message: "Espace financier invalide." }, 400);
  }
  if ((spaceType === "personal" && activityId !== null)
    || (spaceType === "business" && (typeof activityId !== "string" || !UUID_PATTERN.test(activityId)))) {
    return json({ error: "INVALID_ACTIVITY", message: "Activité financière invalide." }, 400);
  }
  if (!name || name.length > 120) return json({ error: "INVALID_ACCOUNT_NAME" }, 400);
  if (!["XOF", "EUR", "USD"].includes(currency)) return json({ error: "INVALID_CURRENCY" }, 400);
  if (!Number.isFinite(opening) || opening < 0 || opening > 9_999_999_999_999_999.99
    || Math.abs(opening - Number(opening.toFixed(2))) > 1e-9
    || (currency === "XOF" && !Number.isInteger(opening))) {
    return json({ error: "INVALID_OPENING_BALANCE", message: "Solde initial invalide." }, 400);
  }

  try {
    const identityResponse = await fetch(config.url + "/auth/v1/user", {
      method: "GET", cache: "no-store", redirect: "manual",
      signal: AbortSignal.timeout(8_000),
      headers: { apikey: config.key, Authorization: "Bearer " + match[1], Accept: "application/json" },
    });
    if (identityResponse.status === 401 || identityResponse.status === 403) return json({ error: "UNAUTHORIZED" }, 401);
    if (!identityResponse.ok) return json({ error: "AUTH_UNAVAILABLE" }, 503);
    const identity: unknown = await identityResponse.json();
    if (!isRecord(identity) || typeof identity.id !== "string" || !UUID_PATTERN.test(identity.id)) {
      return json({ error: "UNAUTHORIZED" }, 401);
    }

    const rpc = await fetch(new URL("/rest/v1/rpc/create_financial_account", config.url), {
      method: "POST", cache: "no-store", redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: {
        apikey: config.key, Authorization: "Bearer " + match[1],
        Accept: "application/json", "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_workspace_id: workspaceId, p_workspace_type: spaceType,
        p_activity_id: activityId, p_name: name, p_account_kind: kind,
        p_provider_name: typeof body.providerName === "string" ? body.providerName : null,
        p_currency: currency, p_opening_balance: String(openingRaw),
      }),
    });
    if (!rpc.ok) {
      let code: string | null = null;
      let upstreamMessage = "";
      try {
        const data: unknown = await rpc.json();
        if (isRecord(data)) {
          if (typeof data.code === "string") code = data.code;
          if (typeof data.message === "string") upstreamMessage = data.message;
        }
      } catch { /* Keep the response minimal. */ }
      const status = code === "42501" ? 403
        : code === "23505" ? 409
        : code === "22023" || code === "23514" ? 400 : 503;
      const message = upstreamMessage.includes("limit reached")
        ? "La limite de deux comptes pour cet opérateur et ce titulaire est atteinte."
        : code === "42501" ? "Vous ne disposez pas des autorisations nécessaires."
        : "Supabase n’a pas pu créer le compte financier.";
      return json({ error: "ACCOUNT_CREATION_FAILED", upstreamCode: code, message }, status);
    }
    const created: unknown = await rpc.json();
    if (!isRecord(created) || typeof created.id !== "string") {
      return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    }
    return json({
      id: created.id,
      spaceType: created.workspaceType === "business" ? "BUSINESS" : "PERSONAL",
      businessSpaceId: created.workspaceType === "business" ? created.workspaceId : null,
      activityId: created.activityId ?? null,
      name: created.name,
      accountKind: created.accountKind,
      providerName: created.providerName ?? null,
      currency: created.currency ?? currency,
      computedBalance: Number(created.computedBalance ?? 0),
      status: created.status === "archived" ? "ARCHIVÉ" : "ACTIF",
    }, 201);
  } catch (error) {
    return json({
      error: "ACCOUNT_CREATION_UNAVAILABLE",
      diagnostic: error instanceof Error ? error.name : "UNKNOWN_ERROR",
      message: "Le service de création de compte est temporairement indisponible.",
    }, 503);
  }
}


async function createLedgerTransfer(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get("Authorization") ?? "");
  if (!match || match[1].length > 16_384) return json({ error: "UNAUTHORIZED" }, 401);

  let body: unknown;
  try { body = await request.json(); } catch {
    return json({ error: "INVALID_REQUEST", message: "Corps JSON invalide." }, 400);
  }
  if (!isRecord(body)) return json({ error: "INVALID_REQUEST" }, 400);

  const sourceAccountId = typeof body.sourceAccountId === "string" ? body.sourceAccountId.trim() : "";
  const targetAccountId = typeof body.targetAccountId === "string" ? body.targetAccountId.trim() : "";
  const transferGroupId = typeof body.transferGroupId === "string" ? body.transferGroupId.trim().toLowerCase() : "";
  const amountRaw = body.amount;
  const amount = typeof amountRaw === "number" ? amountRaw
    : typeof amountRaw === "string" && amountRaw.trim() ? Number(amountRaw.trim()) : NaN;
  const label = typeof body.label === "string" ? body.label.trim() : "";
  const rawDate = typeof body.occurredAt === "string" ? body.occurredAt.trim() : "";
  const occurredAt = new Date(rawDate);
  const feesRaw = body.fees;
  const fees = feesRaw === undefined || feesRaw === null || feesRaw === "" ? 0 : Number(feesRaw);
  const exchangeRate = body.exchangeRate === undefined || body.exchangeRate === null || body.exchangeRate === ""
    ? 1 : Number(body.exchangeRate);

  if (!UUID_PATTERN.test(sourceAccountId) || !UUID_PATTERN.test(targetAccountId)
    || !UUID_PATTERN.test(transferGroupId) || transferGroupId === "00000000-0000-0000-0000-000000000000") {
    return json({ error: "INVALID_TRANSFER_ACCOUNTS_OR_KEY", message: "Comptes ou clé d’idempotence invalides." }, 400);
  }
  if (sourceAccountId === targetAccountId) {
    return json({ error: "INVALID_TRANSFER_ACCOUNTS", message: "Les comptes source et destination doivent être différents." }, 400);
  }
  if (!Number.isFinite(amount) || amount <= 0 || amount > 9_999_999_999_999_999.99
    || Math.abs(amount - Number(amount.toFixed(2))) > 1e-9) {
    return json({ error: "INVALID_TRANSFER_AMOUNT", message: "Le montant doit être positif et limité à deux décimales." }, 400);
  }
  if (!label || label.length > 180) return json({ error: "INVALID_TRANSFER_LABEL" }, 400);
  if (!rawDate || !rawDate.includes("T") || Number.isNaN(occurredAt.getTime())
    || occurredAt.getUTCFullYear() < 2000 || occurredAt.getUTCFullYear() > 9999) {
    return json({ error: "INVALID_TRANSFER_DATE" }, 400);
  }
  if (!Number.isFinite(fees) || fees !== 0 || !Number.isFinite(exchangeRate) || exchangeRate !== 1
    || body.transferScope === "INTER_SPACE") {
    return json({ error: "UNSUPPORTED_INTERNAL_TRANSFER_OPTIONS", message: "Un transfert interne exige zéro frais et aucune conversion de devise." }, 400);
  }

  const token = match[1];
  try {
    const identityResponse = await fetch(config.url + "/auth/v1/user", {
      method: "GET", cache: "no-store", redirect: "manual",
      signal: AbortSignal.timeout(8_000),
      headers: { apikey: config.key, Authorization: "Bearer " + token, Accept: "application/json" },
    });
    if (identityResponse.status === 401 || identityResponse.status === 403) return json({ error: "UNAUTHORIZED" }, 401);
    if (!identityResponse.ok) return json({ error: "AUTH_UNAVAILABLE" }, 503);
    const identity: unknown = await identityResponse.json();
    if (!isRecord(identity) || typeof identity.id !== "string" || !UUID_PATTERN.test(identity.id)) {
      return json({ error: "UNAUTHORIZED" }, 401);
    }

    const rpc = await fetch(new URL("/rest/v1/rpc/create_internal_transfer", config.url), {
      method: "POST", cache: "no-store", redirect: "manual",
      signal: AbortSignal.timeout(15_000),
      headers: {
        apikey: config.key, Authorization: "Bearer " + token,
        Accept: "application/json", "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_source_account_id: sourceAccountId,
        p_target_account_id: targetAccountId,
        p_amount: String(amountRaw),
        p_label: label,
        p_transfer_group_id: transferGroupId,
        p_occurred_at: occurredAt.toISOString(),
      }),
    });
    if (!rpc.ok) {
      let code: string | null = null;
      try {
        const data: unknown = await rpc.json();
        if (isRecord(data) && typeof data.code === "string") code = data.code;
      } catch { /* Keep the public error response minimal. */ }
      const status = code === "42501" ? 403
        : code === "P0002" || code === "23503" ? 404
        : code === "23505" || code === "55000" ? 409
        : code === "22023" || code === "23514" ? 400 : 503;
      return json({
        error: "TRANSFER_CREATION_FAILED",
        upstreamCode: code,
        message: code === "42501" ? "Vous ne disposez pas des autorisations nécessaires."
          : code === "P0002" || code === "23503" ? "Compte source ou destination introuvable ou inaccessible."
          : code === "23505" ? "Cette clé d’idempotence est déjà utilisée pour une autre opération."
          : code === "55000" ? "Le transfert existant n’est pas dans un état cohérent pour être repris."
          : code === "22023" || code === "23514" ? "Les données du transfert sont invalides ou incompatibles avec les règles comptables."
          : "Supabase n’a pas pu enregistrer le transfert.",
      }, status);
    }

    const created: unknown = await rpc.json();
    if (!isRecord(created) || created.transferGroupId !== transferGroupId || created.entriesCount !== 2) {
      return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    }
    return json(created, created.idempotentReplay === true ? 200 : 201);
  } catch (error) {
    return json({
      error: "TRANSFER_CREATION_UNAVAILABLE",
      diagnostic: error instanceof Error ? error.name : "UNKNOWN_ERROR",
      message: "Le service de transfert est temporairement indisponible.",
    }, 503);
  }
}

async function createLedgerTransaction(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get("Authorization") ?? "");
  if (!match || match[1].length > 16_384) return json({ error: "UNAUTHORIZED" }, 401);

  let body: unknown;
  try { body = await request.json(); } catch {
    return json({ error: "INVALID_REQUEST", message: "Corps JSON invalide." }, 400);
  }
  if (!isRecord(body)) return json({ error: "INVALID_REQUEST" }, 400);

  const accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
  const direction = body.direction;
  const amountRaw = body.amount;
  const amount = typeof amountRaw === "number" ? amountRaw
    : typeof amountRaw === "string" && amountRaw.trim() ? Number(amountRaw.trim()) : NaN;
  const category = typeof body.category === "string" ? body.category.trim() : "";
  const label = typeof body.label === "string" ? body.label.trim() : "";
  const channel = typeof body.channel === "string" ? body.channel.trim() : "MANUAL";
  const attachmentName = typeof body.attachmentName === "string" ? body.attachmentName.trim() : null;
  const rawDate = typeof body.occurredAt === "string" ? body.occurredAt.trim() : "";
  const occurredAt = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
    ? rawDate + "T12:00:00.000Z" : rawDate;
  const parsedDate = new Date(occurredAt);
  const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : crypto.randomUUID();

  if (!UUID_PATTERN.test(accountId)) return json({ error: "INVALID_ACCOUNT", message: "Compte financier invalide." }, 400);
  if (direction !== "CREDIT" && direction !== "DEBIT") return json({ error: "INVALID_DIRECTION" }, 400);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 9_999_999_999_999_999.99
    || Math.abs(amount - Number(amount.toFixed(2))) > 1e-9) {
    return json({ error: "INVALID_AMOUNT", message: "Le montant doit être positif et limité à deux décimales." }, 400);
  }
  if (!category || category.length > 100) return json({ error: "INVALID_CATEGORY" }, 400);
  if (!label || label.length > 180) return json({ error: "INVALID_LABEL" }, 400);
  if (!["CASH", "BANK_TRANSFER", "MOBILE_MONEY_MANUAL", "CARD", "MANUAL"].includes(channel)) {
    return json({ error: "INVALID_CHANNEL" }, 400);
  }
  if (attachmentName && attachmentName.length > 255) return json({ error: "INVALID_ATTACHMENT_REFERENCE" }, 400);
  if (!rawDate || Number.isNaN(parsedDate.getTime()) || parsedDate.getUTCFullYear() < 2000 || parsedDate.getUTCFullYear() > 9999) {
    return json({ error: "INVALID_TRANSACTION_DATE" }, 400);
  }
  if (idempotencyKey.length < 8 || idempotencyKey.length > 200) return json({ error: "INVALID_IDEMPOTENCY_KEY" }, 400);

  try {
    const identityResponse = await fetch(config.url + "/auth/v1/user", {
      method: "GET", cache: "no-store", redirect: "manual",
      signal: AbortSignal.timeout(8_000),
      headers: { apikey: config.key, Authorization: "Bearer " + match[1], Accept: "application/json" },
    });
    if (identityResponse.status === 401 || identityResponse.status === 403) return json({ error: "UNAUTHORIZED" }, 401);
    if (!identityResponse.ok) return json({ error: "AUTH_UNAVAILABLE" }, 503);
    const identity: unknown = await identityResponse.json();
    if (!isRecord(identity) || typeof identity.id !== "string" || !UUID_PATTERN.test(identity.id)) {
      return json({ error: "UNAUTHORIZED" }, 401);
    }

    const rpc = await fetch(new URL("/rest/v1/rpc/create_and_validate_transaction", config.url), {
      method: "POST", cache: "no-store", redirect: "manual",
      signal: AbortSignal.timeout(12_000),
      headers: {
        apikey: config.key, Authorization: "Bearer " + match[1],
        Accept: "application/json", "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_account_id: accountId,
        p_amount: String(amountRaw),
        p_direction: direction,
        p_category: category,
        p_label: label,
        p_channel: channel,
        p_occurred_at: parsedDate.toISOString(),
        p_attachment_reference: attachmentName || null,
        p_idempotency_key: idempotencyKey,
      }),
    });
    if (!rpc.ok) {
      let code: string | null = null;
      try {
        const data: unknown = await rpc.json();
        if (isRecord(data) && typeof data.code === "string") code = data.code;
      } catch { /* No upstream payload is exposed. */ }
      const status = code === "42501" ? 403
        : code === "P0002" ? 404
        : code === "23505" || code === "55000" ? 409
        : code === "22023" || code === "23514" ? 400 : 503;
      return json({
        error: "TRANSACTION_CREATION_FAILED",
        upstreamCode: code,
        message: code === "42501" ? "Vous ne disposez pas des autorisations nécessaires."
          : code === "P0002" ? "Compte introuvable ou inaccessible."
          : code === "23505" ? "Cette opération a déjà été enregistrée avec cette clé."
          : code === "55000" ? "Cette opération ne peut pas être validée dans son état actuel."
          : code === "23514" || code === "22023" ? "Les données de l’opération sont invalides."
          : "Supabase n’a pas pu enregistrer l’opération.",
      }, status);
    }
    const created: unknown = await rpc.json();
    if (!isRecord(created) || typeof created.id !== "string") return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    return json(created, 201);
  } catch (error) {
    return json({
      error: "TRANSACTION_CREATION_UNAVAILABLE",
      diagnostic: error instanceof Error ? error.name : "UNKNOWN_ERROR",
      message: "Le service d’enregistrement est temporairement indisponible.",
    }, 503);
  }
}


async function supabaseRpc(
  config: { url: string; key: string },
  token: string,
  functionName: string,
  args: JsonRecord
): Promise<unknown> {
  if (!/^[a-z][a-z0-9_]*$/.test(functionName)) throw new Error("INVALID_RPC_NAME");
  const response = await fetch(new URL("/rest/v1/rpc/" + functionName, config.url), {
    method: "POST", cache: "no-store", redirect: "manual",
    signal: AbortSignal.timeout(15_000),
    headers: {
      apikey: config.key,
      Authorization: "Bearer " + token,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  if (!response.ok) {
    let code: string | null = null;
    try {
      const payload: unknown = await response.json();
      if (isRecord(payload) && typeof payload.code === "string") code = payload.code;
    } catch { /* Do not expose upstream error bodies. */ }
    throw new SupabaseQueryError(functionName, response.status, code);
  }
  const raw = await response.text();
  return raw ? JSON.parse(raw) as unknown : null;
}

function expenseError(error: unknown): Response {
  if (error instanceof SupabaseQueryError) {
    const status = error.code === "42501" ? 403
      : error.code === "P0002" || error.code === "23503" ? 404
      : error.code === "23505" || error.code === "55000" ? 409
      : error.code === "22023" || error.code === "23514" ? 400
      : error.status === 401 ? 401 : 503;
    return json({
      error: "BUSINESS_EXPENSE_OPERATION_FAILED",
      upstreamCode: error.code,
      message: error.code === "42501" ? "Vous ne disposez pas des autorisations nécessaires."
        : error.code === "P0002" || error.code === "23503" ? "Espace, activité, dépense ou compte introuvable."
        : error.code === "23505" ? "Cette clé d’idempotence est déjà utilisée pour une autre opération."
        : error.code === "55000" ? "Cette dépense ne peut pas changer d’état actuellement."
        : error.code === "22023" || error.code === "23514" ? "Les données sont invalides ou le solde disponible est insuffisant."
        : "Supabase n’a pas pu traiter cette dépense.",
    }, status);
  }
  return json({
    error: "BUSINESS_EXPENSE_OPERATION_UNAVAILABLE",
    message: "Le service des dépenses professionnelles est temporairement indisponible.",
  }, 503);
}

function readExpenseAuth(request: Request): { token: string } | Response {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get("Authorization") ?? "");
  if (!match || match[1].length > 16_384) {
    return json({ error: "UNAUTHORIZED", message: "Authentification requise." }, 401);
  }
  return { token: match[1] };
}

function validUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value.trim());
}

function validMoney(value: unknown, currency: string): number | null {
  const amount = typeof value === "number" ? value
    : typeof value === "string" && value.trim() ? Number(value.trim()) : NaN;
  if (!Number.isFinite(amount) || amount <= 0 || amount > 9_999_999_999_999_999.99
    || Math.abs(amount - Number(amount.toFixed(2))) > 1e-9
    || (currency === "XOF" && !Number.isInteger(amount))) return null;
  return amount;
}

async function listBusinessExpenses(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  const workspaceId = new URL(request.url).searchParams.get("workspaceId")?.trim() ?? "";
  if (workspaceId && !UUID_PATTERN.test(workspaceId)) return json({ error: "INVALID_WORKSPACE" }, 400);
  try {
    const expenseQuery: Record<string, string> = {
      select: "id,workspace_id,activity_id,label,supplier_name,supplier_id,project_budget_id,project_budget_line_id,category,channel,amount,currency,status,reservation_account_id,due_date,created_at,updated_at",
      order: "created_at.desc",
      limit: "500",
    };
    if (workspaceId) expenseQuery.workspace_id = "eq." + workspaceId;
    const expenses = await supabaseRequest<JsonRecord[]>(config, auth.token, "business_expenses", expenseQuery);
    const ids = expenses.map((row) => row.id).filter((id): id is string => typeof id === "string" && UUID_PATTERN.test(id));
    let payments: JsonRecord[] = [];
    if (ids.length) {
      payments = await supabaseRequest<JsonRecord[]>(config, auth.token, "business_expense_payments", {
        select: "expense_id,amount",
        expense_id: "in.(" + ids.join(",") + ")",
        order: "paid_at.asc",
      });
    }
    const grouped = new Map<string, JsonRecord[]>();
    for (const payment of payments) {
      if (typeof payment.expense_id !== "string") continue;
      const current = grouped.get(payment.expense_id) ?? [];
      current.push(payment);
      grouped.set(payment.expense_id, current);
    }
    return json(expenses.map((expense) => ({
      ...expense,
      payments: typeof expense.id === "string" ? grouped.get(expense.id) ?? [] : [],
    })));
  } catch (error) {
    return expenseError(error);
  }
}

async function createBusinessExpense(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  let body: unknown;
  try { body = await request.json(); } catch {
    return json({ error: "INVALID_REQUEST", message: "Corps JSON invalide." }, 400);
  }
  if (!isRecord(body)) return json({ error: "INVALID_REQUEST" }, 400);
  const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
  const activityId = typeof body.activityId === "string" ? body.activityId.trim() : "";
  const label = typeof body.label === "string" ? body.label.trim() : "";
  const supplierName = typeof body.supplierName === "string" ? body.supplierName.trim() : "";
  const category = typeof body.category === "string" ? body.category.trim() : "";
  const currency = typeof body.currency === "string" ? body.currency.trim().toUpperCase() : "";
  const stageMap: Record<string, string> = { "Engagée": "committed", "Dette fournisseur": "payable", "Payée": "paid" };
  const status = typeof body.stage === "string" ? stageMap[body.stage] : undefined;
  const amount = validMoney(body.amount, currency);
  const reservationAccountId = body.reservationAccountId === null || body.reservationAccountId === undefined
    ? null : body.reservationAccountId;
  const paymentAccountId = body.paymentAccountId === null || body.paymentAccountId === undefined
    ? null : body.paymentAccountId;
  const dueDate = body.dueDate === null || body.dueDate === undefined || body.dueDate === ""
    ? null : body.dueDate;
  const idempotencyKey = body.idempotencyKey;
  if (!UUID_PATTERN.test(workspaceId) || !UUID_PATTERN.test(activityId)) return json({ error: "INVALID_EXPENSE_SCOPE" }, 400);
  if (!label || label.length > 180 || !supplierName || supplierName.length > 180
    || !category || category.length > 100) return json({ error: "INVALID_EXPENSE_TEXT" }, 400);
  if (!["XOF", "EUR", "USD"].includes(currency) || amount === null) return json({ error: "INVALID_EXPENSE_AMOUNT_OR_CURRENCY" }, 400);
  if (body.channel !== undefined && !["CASH", "BANK_TRANSFER", "MOBILE_MONEY_MANUAL", "CARD", "MANUAL"].includes(String(body.channel))) return json({ error: "INVALID_EXPENSE_CHANNEL" }, 400);
  if (!status || !validUuid(idempotencyKey)) return json({ error: "INVALID_EXPENSE_STAGE_OR_KEY" }, 400);
  if (status === "committed" && !validUuid(reservationAccountId)) return json({ error: "RESERVATION_ACCOUNT_REQUIRED" }, 400);
  if (status !== "committed" && reservationAccountId !== null) return json({ error: "UNEXPECTED_RESERVATION_ACCOUNT" }, 400);
  if (status === "paid" && !validUuid(paymentAccountId)) return json({ error: "PAYMENT_ACCOUNT_REQUIRED" }, 400);
  if (status !== "paid" && paymentAccountId !== null) return json({ error: "UNEXPECTED_PAYMENT_ACCOUNT" }, 400);
  if (dueDate !== null && (typeof dueDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)
    || Number.isNaN(Date.parse(dueDate + "T00:00:00Z")))) return json({ error: "INVALID_DUE_DATE" }, 400);
  try {
    const result = await supabaseRpc(config, auth.token, "create_business_expense", {
      target_workspace_id: workspaceId,
      target_activity_id: activityId,
      target_label: label,
      target_supplier_name: supplierName,
      target_category: category,
      target_channel: typeof body.channel === "string" ? body.channel : "MANUAL",
      target_amount: String(amount),
      target_currency: currency,
      target_status: status,
      target_reservation_account_id: reservationAccountId,
      target_due_date: dueDate,
      target_idempotency_key: idempotencyKey,
      target_payment_account_id: paymentAccountId,
    });
    if (!isRecord(result) || typeof result.expense_id !== "string") return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    return json(result, 201);
  } catch (error) {
    return expenseError(error);
  }
}

async function payBusinessExpense(request: Request, env: Env, expenseId: string): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  if (!UUID_PATTERN.test(expenseId)) return json({ error: "INVALID_EXPENSE_ID" }, 400);
  let body: unknown;
  try { body = await request.json(); } catch {
    return json({ error: "INVALID_REQUEST", message: "Corps JSON invalide." }, 400);
  }
  if (!isRecord(body) || !validUuid(body.accountId) || !validUuid(body.idempotencyKey)) return json({ error: "INVALID_PAYMENT_REQUEST" }, 400);
  const amount = body.amount === undefined || body.amount === null || body.amount === "" ? null : Number(body.amount);
  if (amount !== null && (!Number.isFinite(amount) || amount <= 0 || amount > 9_999_999_999_999_999.99
    || Math.abs(amount - Number(amount.toFixed(2))) > 1e-9)) return json({ error: "INVALID_PAYMENT_AMOUNT" }, 400);
  try {
    const result = await supabaseRpc(config, auth.token, "pay_business_expense", {
      target_expense_id: expenseId,
      target_financial_account_id: body.accountId,
      target_amount: amount === null ? null : String(amount),
      target_idempotency_key: body.idempotencyKey,
    });
    if (!isRecord(result) || typeof result.transaction_id !== "string") return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    return json(result, result.idempotent_replay === true ? 200 : 201);
  } catch (error) {
    return expenseError(error);
  }
}

async function cancelBusinessExpense(request: Request, env: Env, expenseId: string): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  if (!UUID_PATTERN.test(expenseId)) return json({ error: "INVALID_EXPENSE_ID" }, 400);
  try {
    const result = await supabaseRpc(config, auth.token, "cancel_business_expense", {
      target_expense_id: expenseId,
    });
    return json(result);
  } catch (error) {
    return expenseError(error);
  }
}



function supplierError(error: unknown): Response {
  if (error instanceof SupabaseQueryError) {
    const status = error.code === "42501" ? 403
      : error.code === "P0002" || error.code === "23503" ? 404
      : error.code === "23505" ? 409
      : error.code === "22023" || error.code === "23514" ? 400
      : error.status === 401 ? 401 : 503;
    return json({
      error: "BUSINESS_SUPPLIER_OPERATION_FAILED",
      upstreamCode: error.code,
      message: error.code === "42501" ? "Vous ne disposez pas des autorisations nécessaires pour cet espace professionnel."
        : error.code === "P0002" || error.code === "23503" ? "Fournisseur ou espace professionnel introuvable."
        : error.code === "23505" ? "Un fournisseur portant ce nom existe déjà dans cet espace."
        : error.code === "22023" || error.code === "23514" ? "Les informations du fournisseur sont invalides."
        : "Supabase n’a pas pu traiter la fiche fournisseur.",
    }, status);
  }
  return json({ error: "BUSINESS_SUPPLIER_OPERATION_UNAVAILABLE", message: "Le service fournisseurs est temporairement indisponible." }, 503);
}

function supplierText(value: unknown, max: number): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") return null;
  const clean = value.trim();
  return clean.length <= max ? clean : null;
}

async function listBusinessSuppliers(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  const workspaceId = new URL(request.url).searchParams.get("workspaceId")?.trim() ?? "";
  if (!validUuid(workspaceId)) return json({ error: "INVALID_WORKSPACE" }, 400);
  try {
    const rows = await supabaseRpc(config, auth.token, "list_business_suppliers", {
      target_workspace_id: workspaceId,
    });
    if (!Array.isArray(rows)) return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    return json(rows);
  } catch (error) { return supplierError(error); }
}

async function upsertBusinessSupplier(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  let body: unknown;
  try { body = await request.json(); } catch { return json({ error: "INVALID_REQUEST" }, 400); }
  if (!isRecord(body)) return json({ error: "INVALID_REQUEST" }, 400);
  const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
  const supplierId = body.supplierId === null || body.supplierId === undefined || body.supplierId === ""
    ? null : body.supplierId;
  const name = supplierText(body.name, 180);
  const category = supplierText(body.category, 100);
  const phone = supplierText(body.phone, 40);
  const email = supplierText(body.email, 254);
  const city = supplierText(body.city, 120);
  const notes = supplierText(body.notes, 2000);
  if (!validUuid(workspaceId) || (supplierId !== null && !validUuid(supplierId))) return json({ error: "INVALID_SUPPLIER_SCOPE" }, 400);
  if (!name || !name.length || (body.category != null && body.category !== "" && category === null)
    || (body.phone != null && body.phone !== "" && phone === null)
    || (body.email != null && body.email !== "" && email === null)
    || (body.city != null && body.city !== "" && city === null)
    || (body.notes != null && body.notes !== "" && notes === null)) return json({ error: "INVALID_SUPPLIER_FIELDS" }, 400);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "INVALID_SUPPLIER_EMAIL" }, 400);
  try {
    const result = await supabaseRpc(config, auth.token, "upsert_business_supplier", {
      target_workspace_id: workspaceId,
      target_supplier_id: supplierId,
      target_name: name,
      target_category: category,
      target_phone: phone,
      target_email: email,
      target_city: city,
      target_notes: notes,
    });
    if (!isRecord(result) || typeof result.id !== "string") return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    return json(result, supplierId ? 200 : 201);
  } catch (error) { return supplierError(error); }
}

async function archiveBusinessSupplier(request: Request, env: Env, supplierId: string): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  if (!validUuid(supplierId)) return json({ error: "INVALID_SUPPLIER_ID" }, 400);
  let body: unknown;
  try { body = await request.json(); } catch { return json({ error: "INVALID_REQUEST" }, 400); }
  if (!isRecord(body) || !validUuid(body.workspaceId)) return json({ error: "INVALID_WORKSPACE" }, 400);
  try {
    const result = await supabaseRpc(config, auth.token, "archive_business_supplier", {
      target_workspace_id: body.workspaceId,
      target_supplier_id: supplierId,
    });
    if (!isRecord(result) || result.id !== supplierId || result.archived !== true) return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    return json(result);
  } catch (error) { return supplierError(error); }
}

async function personalRestMutation(
  config: { url: string; key: string },
  token: string,
  resource: string,
  method: "POST" | "PATCH",
  body: JsonRecord,
  query: Record<string, string> = {}
): Promise<JsonRecord[]> {
  const url = new URL("/rest/v1/" + resource, config.url);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const response = await fetch(url, {
    method, cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(12_000),
    headers: {
      apikey: config.key, Authorization: "Bearer " + token,
      Accept: "application/json", "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    let code: string | null = null;
    try { const payload: unknown = await response.json(); if (isRecord(payload) && typeof payload.code === "string") code = payload.code; } catch {}
    throw new SupabaseQueryError(resource, response.status, code);
  }
  const raw = await response.text();
  return raw ? JSON.parse(raw) as JsonRecord[] : [];
}

function personalOperationError(error: unknown): Response {
  if (error instanceof SupabaseQueryError) {
    const status = error.code === "42501" ? 403
      : error.code === "P0002" || error.code === "23503" ? 404
      : error.code === "23505" ? 409
      : error.code === "22023" || error.code === "23514" ? 400
      : error.status === 401 ? 401 : 503;
    return json({
      error: "PERSONAL_OPERATION_FAILED",
      upstreamCode: error.code,
      message: error.code === "42501" ? "Accès refusé à cet espace personnel."
        : error.code === "P0002" || error.code === "23503" ? "Objectif, compte ou espace introuvable."
        : error.code === "22023" || error.code === "23514" ? "Les données fournies ne sont pas valides."
        : "Supabase n’a pas pu enregistrer cette opération personnelle.",
    }, status);
  }
  return json({ error: "PERSONAL_OPERATION_UNAVAILABLE", message: "Le service personnel est temporairement indisponible." }, 503);
}

async function getPersonalOperations(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  const workspaceId = new URL(request.url).searchParams.get("workspaceId")?.trim() ?? "";
  if (!validUuid(workspaceId)) return json({ error: "INVALID_WORKSPACE" }, 400);
  try {
    const [budgets, goals] = await Promise.all([
      supabaseRequest<JsonRecord[]>(config, auth.token, "personal_budgets", {
        select: "id,workspace_id,name,category,allocated,currency,period,period_start,period_kind,rollover,alert_threshold,alert_thresholds,created_at",
        workspace_id: "eq." + workspaceId, order: "created_at.desc", limit: "500",
      }),
      supabaseRequest<JsonRecord[]>(config, auth.token, "personal_savings_goals", {
        select: "id,workspace_id,title,mode,linked_account_id,linked_account_name,target_amount,current_amount,currency,target_date,created_at",
        workspace_id: "eq." + workspaceId, order: "created_at.desc", limit: "500",
      }),
    ]);
    const goalIds = goals.map((goal) => goal.id).filter((id): id is string => typeof id === "string" && UUID_PATTERN.test(id));
    const contributions = goalIds.length ? await supabaseRequest<JsonRecord[]>(config, auth.token, "personal_savings_contributions", {
      select: "id,goal_id,amount,currency,contribution_date,note",
      goal_id: "in.(" + goalIds.join(",") + ")", order: "contribution_date.desc,created_at.desc", limit: "2000",
    }) : [];
    const now = new Date();
    const earliestBudgetStart = budgets
      .map((budget) => String(budget.period_start ?? ""))
      .filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value))
      .sort()[0];
    const transactions = earliestBudgetStart ? await supabaseRequest<JsonRecord[]>(config, auth.token, "transactions", {
      select: "category,amount,currency,transaction_type,transaction_date",
      workspace_id: "eq." + workspaceId, workspace_type: "eq.personal",
      transaction_type: "eq.expense", status: "eq.validated",
      transaction_date: "gte." + earliestBudgetStart, order: "transaction_date.asc", limit: "5000",
    }) : [];
    const spendForBudget = (budget: JsonRecord): number => {
      const kind = String(budget.period_kind ?? "Mois");
      const start = String(budget.period_start ?? now.toISOString().slice(0, 10));
      const startDate = new Date(start + "T00:00:00.000Z");
      const endDate = new Date(startDate);
      if (kind === "Semaine") endDate.setUTCDate(endDate.getUTCDate() + 7);
      else if (kind === "Année") endDate.setUTCFullYear(endDate.getUTCFullYear() + 1);
      else endDate.setUTCMonth(endDate.getUTCMonth() + 1);
      const end = endDate.toISOString().slice(0, 10);
      return transactions.reduce((total, tx) => {
        const date = String(tx.transaction_date ?? "").slice(0, 10);
        return String(tx.category ?? "") === String(budget.category)
          && String(tx.currency ?? "") === String(budget.currency ?? "")
          && date >= start && date < end
          ? total + Number(tx.amount ?? 0) : total;
      }, 0);
    };
    const linkedIds = goals.filter((goal) => goal.mode === "LINKED_ACCOUNT")
      .map((goal) => goal.linked_account_id).filter((id): id is string => typeof id === "string" && UUID_PATTERN.test(id));
    let linkedBalances: JsonRecord[] = [];
    if (linkedIds.length) {
      linkedBalances = await supabaseRequest<JsonRecord[]>(config, auth.token, "account_balances", {
        select: "financial_account_id,balance",
        financial_account_id: "in.(" + [...new Set(linkedIds)].join(",") + ")",
      });
    }
    const balanceByAccount = new Map(linkedBalances.map((row) => [String(row.financial_account_id), Number(row.balance ?? 0)]));
    return json({
      budgets: budgets.map((budget) => ({ ...budget, spent: spendForBudget(budget) })),
      savingsGoals: goals.map((goal) => goal.mode === "LINKED_ACCOUNT"
        ? { ...goal, current_amount: balanceByAccount.get(String(goal.linked_account_id)) ?? 0 }
        : goal),
      contributions,
    });
  } catch (error) {
    return personalOperationError(error);
  }
}

async function createPersonalBudget(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  let body: unknown;
  try { body = await request.json(); } catch { return json({ error: "INVALID_REQUEST" }, 400); }
  if (!isRecord(body) || !validUuid(body.workspaceId)) return json({ error: "INVALID_BUDGET_REQUEST" }, 400);
  const category = typeof body.category === "string" ? body.category.trim() : "";
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const currency = typeof body.currency === "string" ? body.currency.toUpperCase() : "XOF";
  const period = typeof body.period === "string" ? body.period.trim() : "";
  const periodKind = body.periodKind;
  const now = new Date();
  const periodStartDate = new Date(now);
  if (periodKind === "Semaine") {
    const day = (periodStartDate.getUTCDay() + 6) % 7;
    periodStartDate.setUTCDate(periodStartDate.getUTCDate() - day);
  } else if (periodKind === "Année") {
    periodStartDate.setUTCMonth(0, 1);
  } else {
    periodStartDate.setUTCDate(1);
  }
  const periodStart = periodStartDate.toISOString().slice(0, 10);
  const amount = validMoney(body.allocated, currency);
  const threshold = body.alertThreshold;
  const thresholds = Array.isArray(body.alertThresholds) ? body.alertThresholds.map(String) : [String(threshold)];
  if (!category || category.length > 80 || name.length > 120 || !period || period.length > 60
    || !amount || !["XOF","EUR","USD"].includes(currency)
    || !["Semaine","Mois","Année"].includes(String(periodKind))
    || ![50,80,100].includes(Number(threshold)) || thresholds.length < 1 || thresholds.length > 4
    || thresholds.some((value) => !["50","80","100","OVER"].includes(value))
    || new Set(thresholds).size !== thresholds.length) return json({ error: "INVALID_BUDGET_FIELDS" }, 400);
  try {
    const rows = await personalRestMutation(config, auth.token, "personal_budgets", "POST", {
      workspace_id: body.workspaceId, name: name || null, category, allocated: String(amount),
      currency, period, period_start: periodStart, period_kind: periodKind, rollover: Boolean(body.rollover),
      alert_threshold: Number(threshold), alert_thresholds: thresholds,
    });
    if (!rows[0]) return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    return json({ ...rows[0], spent: 0 }, 201);
  } catch (error) { return personalOperationError(error); }
}

async function createPersonalSavingsGoal(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  let body: unknown;
  try { body = await request.json(); } catch { return json({ error: "INVALID_REQUEST" }, 400); }
  if (!isRecord(body) || !validUuid(body.workspaceId)) return json({ error: "INVALID_SAVINGS_REQUEST" }, 400);
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const currency = typeof body.currency === "string" ? body.currency.toUpperCase() : "XOF";
  const mode = body.mode === "LINKED_ACCOUNT" ? "LINKED_ACCOUNT" : body.mode === "VIRTUAL_ENVELOPE" ? "VIRTUAL_ENVELOPE" : "";
  const target = validMoney(body.targetAmount, currency);
  const targetDate = typeof body.targetDate === "string" ? body.targetDate : "";
  const linkedAccountId = body.linkedAccountId === null ? null : body.linkedAccountId;
  if (!title || title.length > 120 || !mode || !target || !["XOF","EUR","USD"].includes(currency)
    || !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)
    || (mode === "LINKED_ACCOUNT" && !validUuid(linkedAccountId))
    || (mode === "VIRTUAL_ENVELOPE" && linkedAccountId !== null)) return json({ error: "INVALID_SAVINGS_FIELDS" }, 400);
  try {
    let currentAmount = 0;
    let linkedAccountName: string | null = null;
    if (mode === "LINKED_ACCOUNT") {
      const accounts = await supabaseRequest<JsonRecord[]>(config, auth.token, "financial_accounts", {
        select: "id,name,currency", id: "eq." + linkedAccountId, workspace_id: "eq." + body.workspaceId,
        workspace_type: "eq.personal", limit: "1",
      });
      if (!accounts.length) return json({ error: "LINKED_ACCOUNT_NOT_FOUND" }, 404);
      if (accounts[0].currency !== currency) return json({ error: "LINKED_ACCOUNT_CURRENCY_MISMATCH" }, 400);
      linkedAccountName = String(accounts[0].name ?? "");
      const balances = await supabaseRequest<JsonRecord[]>(config, auth.token, "account_balances", {
        select: "balance", financial_account_id: "eq." + linkedAccountId, limit: "1",
      });
      currentAmount = Math.max(0, Number(balances[0]?.balance ?? 0));
    }
    const rows = await personalRestMutation(config, auth.token, "personal_savings_goals", "POST", {
      workspace_id: body.workspaceId, title, mode, linked_account_id: linkedAccountId,
      linked_account_name: linkedAccountName, target_amount: String(target),
      current_amount: String(currentAmount), currency, target_date: targetDate,
    });
    if (!rows[0]) return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    return json(rows[0], 201);
  } catch (error) { return personalOperationError(error); }
}
async function addPersonalSavingsContribution(request: Request, env: Env, goalId: string): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  if (!validUuid(goalId)) return json({ error: "INVALID_GOAL_ID" }, 400);
  let body: unknown;
  try { body = await request.json(); } catch { return json({ error: "INVALID_REQUEST" }, 400); }
  if (!isRecord(body)) return json({ error: "INVALID_REQUEST" }, 400);
  const amount = Number(body.amount);
  const note = typeof body.note === "string" ? body.note.trim() : "Versement d’épargne";
  const requestId = validUuid(body.requestId) ? body.requestId : null;
  if (!requestId) return json({ error: "INVALID_REQUEST_ID" }, 400);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 9_999_999_999_999_999.99 || note.length > 240) return json({ error: "INVALID_CONTRIBUTION_FIELDS" }, 400);
  try {
    const result = await supabaseRpc(config, auth.token, "add_personal_savings_contribution", {
      target_goal_id: goalId, target_amount: String(amount), target_note: note || "Versement d’épargne", target_request_id: requestId,
    });
    if (!isRecord(result) || typeof result.id !== "string") return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    return json(result, 201);
  } catch (error) { return personalOperationError(error); }
}

async function updatePersonalSavingsMode(request: Request, env: Env, goalId: string): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  if (!validUuid(goalId)) return json({ error: "INVALID_GOAL_ID" }, 400);
  let body: unknown;
  try { body = await request.json(); } catch { return json({ error: "INVALID_REQUEST" }, 400); }
  if (!isRecord(body) || !["VIRTUAL_ENVELOPE","LINKED_ACCOUNT"].includes(String(body.mode))) return json({ error: "INVALID_MODE" }, 400);
  const mode = body.mode as "VIRTUAL_ENVELOPE" | "LINKED_ACCOUNT";
  const linkedAccountId = mode === "LINKED_ACCOUNT" ? body.linkedAccountId : null;
  if (mode === "LINKED_ACCOUNT" && !validUuid(linkedAccountId)) return json({ error: "INVALID_LINKED_ACCOUNT" }, 400);
  try {
    const goals = await supabaseRequest<JsonRecord[]>(config, auth.token, "personal_savings_goals", {
      select: "id,workspace_id,currency", id: "eq." + goalId, limit: "1",
    });
    const goal = goals[0];
    if (!goal || typeof goal.workspace_id !== "string") return json({ error: "SAVINGS_GOAL_NOT_FOUND" }, 404);
    let currentAmount = 0;
    let linkedAccountName: string | null = null;
    if (mode === "VIRTUAL_ENVELOPE") {
      const contributions = await supabaseRequest<JsonRecord[]>(config, auth.token, "personal_savings_contributions", {
        select: "amount", goal_id: "eq." + goalId, limit: "2000",
      });
      currentAmount = contributions.reduce((total, item) => total + Number(item.amount ?? 0), 0);
    } else {
      const accounts = await supabaseRequest<JsonRecord[]>(config, auth.token, "financial_accounts", {
        select: "id,name,currency", id: "eq." + linkedAccountId, workspace_id: "eq." + goal.workspace_id,
        workspace_type: "eq.personal", limit: "1",
      });
      if (!accounts.length) return json({ error: "LINKED_ACCOUNT_NOT_FOUND" }, 404);
      if (accounts[0].currency !== goal.currency) return json({ error: "LINKED_ACCOUNT_CURRENCY_MISMATCH" }, 400);
      linkedAccountName = String(accounts[0].name ?? "");
      const balances = await supabaseRequest<JsonRecord[]>(config, auth.token, "account_balances", {
        select: "balance", financial_account_id: "eq." + linkedAccountId, limit: "1",
      });
      currentAmount = Number(balances[0]?.balance ?? 0);
    }
    const rows = await personalRestMutation(config, auth.token, "personal_savings_goals", "PATCH", {
      mode, linked_account_id: linkedAccountId, linked_account_name: linkedAccountName,
      current_amount: String(currentAmount), updated_at: new Date().toISOString(),
    }, { id: "eq." + goalId });
    if (!rows[0]) return json({ error: "SAVINGS_GOAL_NOT_FOUND" }, 404);
    return json(rows[0]);
  } catch (error) { return personalOperationError(error); }
}
async function listBusinessProjectBudgets(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  const workspaceId = new URL(request.url).searchParams.get("workspaceId")?.trim() ?? "";
  if (!validUuid(workspaceId)) return json({ error: "INVALID_WORKSPACE" }, 400);
  try {
    const result = await supabaseRpc(config, auth.token, "list_business_project_budgets", {
      target_workspace_id: workspaceId,
    });
    if (!Array.isArray(result)) return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    return json(result);
  } catch (error) { return expenseError(error); }
}

async function upsertBusinessProjectBudget(request: Request, env: Env, budgetId: string | null): Promise<Response> {
  if (budgetId !== null && !validUuid(budgetId)) return json({ error: "INVALID_PROJECT_BUDGET_ID" }, 400);
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  let body: unknown;
  try { body = await request.json(); } catch {
    return json({ error: "INVALID_REQUEST", message: "Corps JSON invalide." }, 400);
  }
  if (!isRecord(body) || !validUuid(body.workspaceId) || !validUuid(body.activityId)
    || !validUuid(body.idempotencyKey) || typeof body.title !== "string"
    || typeof body.currency !== "string" || !["XOF", "EUR", "USD"].includes(body.currency)
    || !["active", "archived"].includes(String(body.status ?? "active"))
    || !Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 100) {
    return json({ error: "INVALID_PROJECT_BUDGET", message: "Les informations du budget projet sont invalides." }, 400);
  }
  const title = body.title.trim();
  const clientName = typeof body.clientName === "string" ? body.clientName.trim() : "";
  if (!title || title.length > 180 || clientName.length > 180) return json({ error: "INVALID_PROJECT_BUDGET_TITLE_OR_CLIENT" }, 400);
  const lines: JsonRecord[] = [];
  for (let index = 0; index < body.lines.length; index++) {
    const raw = body.lines[index];
    if (!isRecord(raw) || typeof raw.label !== "string" || !raw.label.trim()
      || raw.label.trim().length > 160) return json({ error: "INVALID_PROJECT_BUDGET_LINE" }, 400);
    const amount = typeof raw.allocatedAmount === "number" ? raw.allocatedAmount : Number(raw.allocatedAmount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 9_999_999_999_999_999.99
      || (body.currency === "XOF" && !Number.isInteger(amount))
      || (body.currency !== "XOF" && Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001)
      || (raw.id !== undefined && raw.id !== null && !validUuid(raw.id))) {
      return json({ error: "INVALID_PROJECT_BUDGET_LINE_AMOUNT" }, 400);
    }
    lines.push({
      ...(typeof raw.id === "string" ? { id: raw.id } : {}),
      label: raw.label.trim(),
      allocated_amount: String(amount),
      sort_order: index,
    });
  }
  try {
    const result = await supabaseRpc(config, auth.token, "upsert_business_project_budget", {
      target_workspace_id: body.workspaceId,
      target_activity_id: body.activityId,
      target_budget_id: budgetId,
      target_title: title,
      target_client_name: clientName || null,
      target_currency: body.currency,
      target_status: body.status ?? "active",
      target_lines: lines,
      target_idempotency_key: body.idempotencyKey,
    });
    if (!isRecord(result) || typeof result.id !== "string") return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    return json(result, budgetId !== null || result.idempotent_replay === true ? 200 : 201);
  } catch (error) { return expenseError(error); }
}

async function setBusinessExpenseProjectBudget(request: Request, env: Env, expenseId: string): Promise<Response> {
  if (!validUuid(expenseId)) return json({ error: "INVALID_EXPENSE_ID" }, 400);
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  let body: unknown;
  try { body = await request.json(); } catch {
    return json({ error: "INVALID_REQUEST", message: "Corps JSON invalide." }, 400);
  }
  if (!isRecord(body) || !validUuid(body.idempotencyKey)
    || (body.budgetId !== null && body.budgetId !== undefined && !validUuid(body.budgetId))
    || (body.lineId !== null && body.lineId !== undefined && !validUuid(body.lineId))
    || Boolean(body.budgetId) !== Boolean(body.lineId)) {
    return json({ error: "INVALID_PROJECT_BUDGET_ASSIGNMENT" }, 400);
  }
  try {
    const result = await supabaseRpc(config, auth.token, "set_business_expense_project_budget", {
      target_expense_id: expenseId,
      target_budget_id: body.budgetId ?? null,
      target_line_id: body.lineId ?? null,
      target_idempotency_key: body.idempotencyKey,
    });
    if (!isRecord(result) || String(result.expense_id).toLowerCase() !== expenseId.toLowerCase()) return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    return json(result);
  } catch (error) { return expenseError(error); }
}

async function listBusinessRecurringExpenses(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  const workspaceId = new URL(request.url).searchParams.get("workspaceId")?.trim() ?? "";
  if (!validUuid(workspaceId)) return json({ error: "INVALID_WORKSPACE" }, 400);
  try {
    const result = await supabaseRpc(config, auth.token, "list_business_recurring_expenses", {
      target_workspace_id: workspaceId,
    });
    if (!Array.isArray(result)) return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    return json(result);
  } catch (error) { return expenseError(error); }
}

async function upsertBusinessRecurringExpense(request: Request, env: Env, templateId: string | null): Promise<Response> {
  if (templateId !== null && !validUuid(templateId)) return json({ error: "INVALID_RECURRING_EXPENSE_ID" }, 400);
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  let body: unknown;
  try { body = await request.json(); } catch {
    return json({ error: "INVALID_REQUEST", message: "Corps JSON invalide." }, 400);
  }
  if (!isRecord(body)) return json({ error: "INVALID_RECURRING_EXPENSE" }, 400);
  const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
  const activityId = typeof body.activityId === "string" ? body.activityId.trim() : "";
  const label = typeof body.label === "string" ? body.label.trim() : "";
  const supplierName = typeof body.supplierName === "string" ? body.supplierName.trim() : "";
  const category = typeof body.category === "string" ? body.category.trim() : "";
  const currency = typeof body.currency === "string" ? body.currency.trim().toUpperCase() : "";
  const cadence = typeof body.cadence === "string" ? body.cadence : "";
  const status = typeof body.status === "string" ? body.status : "active";
  const nextDueDate = body.nextDueDate;
  const amount = validMoney(body.amount, currency);
  if (!validUuid(workspaceId) || !validUuid(activityId)
    || (templateId !== null && body.templateId !== templateId)
    || (templateId === null && body.templateId !== null && body.templateId !== undefined)
    || !validUuid(body.idempotencyKey)) {
    return json({ error: "INVALID_RECURRING_EXPENSE_SCOPE_OR_KEY" }, 400);
  }
  if (!label || label.length > 180 || !supplierName || supplierName.length > 180
    || !category || category.length > 100) return json({ error: "INVALID_RECURRING_EXPENSE_TEXT" }, 400);
  if (!["XOF", "EUR", "USD"].includes(currency) || amount === null
    || !["Mensuel", "Trimestriel", "Annuel"].includes(cadence)
    || !["active", "paused", "archived"].includes(status)) {
    return json({ error: "INVALID_RECURRING_EXPENSE_AMOUNT_OR_SCHEDULE" }, 400);
  }
  if (typeof nextDueDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(nextDueDate)
    || Number.isNaN(Date.parse(nextDueDate + "T00:00:00Z"))
    || new Date(nextDueDate + "T00:00:00Z").toISOString().slice(0, 10) !== nextDueDate) {
    return json({ error: "INVALID_RECURRING_EXPENSE_DUE_DATE" }, 400);
  }
  try {
    const result = await supabaseRpc(config, auth.token, "upsert_business_recurring_expense", {
      target_workspace_id: workspaceId,
      target_activity_id: activityId,
      target_template_id: templateId,
      target_label: label,
      target_supplier_name: supplierName,
      target_category: category,
      target_amount: String(amount),
      target_currency: currency,
      target_cadence: cadence,
      target_next_due_date: nextDueDate,
      target_status: status,
      target_idempotency_key: body.idempotencyKey,
    });
    if (!isRecord(result) || typeof result.id !== "string" || !validUuid(result.id)) {
      return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    }
    return json(result, templateId === null && result.idempotent_replay !== true ? 201 : 200);
  } catch (error) { return expenseError(error); }
}

async function recordBusinessRecurringExpense(request: Request, env: Env, templateId: string): Promise<Response> {
  if (!validUuid(templateId)) return json({ error: "INVALID_RECURRING_EXPENSE_ID" }, 400);
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  let body: unknown;
  try { body = await request.json(); } catch {
    return json({ error: "INVALID_REQUEST", message: "Corps JSON invalide." }, 400);
  }
  if (!isRecord(body) || !validUuid(body.idempotencyKey)
    || typeof body.dueDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.dueDate)
    || Number.isNaN(Date.parse(body.dueDate + "T00:00:00Z"))
    || new Date(body.dueDate + "T00:00:00Z").toISOString().slice(0, 10) !== body.dueDate) {
    return json({ error: "INVALID_RECURRING_EXPENSE_RECORD" }, 400);
  }
  try {
    const result = await supabaseRpc(config, auth.token, "record_business_recurring_expense", {
      target_template_id: templateId,
      target_expected_due_date: body.dueDate,
      target_idempotency_key: body.idempotencyKey,
    });
    if (!isRecord(result) || String(result.template_id).toLowerCase() !== templateId.toLowerCase()
      || !validUuid(result.expense_id) || typeof result.due_date !== "string"
      || typeof result.next_due_date !== "string") {
      return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    }
    return json(result);
  } catch (error) { return expenseError(error); }
}


function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((value) => value.toString(16).padStart(2, "0")).join("");
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const value of bytes) binary += String.fromCharCode(value);
  return btoa(binary).replace(/=/g, "").split("+").join("-").split("/").join("_");
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return bytesToHex(new Uint8Array(digest));
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

async function sendWorkspaceInvitationEmail(
  env: Env,
  recipient: string,
  invitationUrl: string,
  role: string
): Promise<boolean> {
  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.RESEND_FROM_EMAIL?.trim();
  if (!apiKey || !from) return false;
  const safeUrl = escapeHtml(invitationUrl);
  const roleLabel = role === "admin" ? "administrateur" : role === "accountant" ? "comptable" : "membre";
  const safeRole = escapeHtml(roleLabel);
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [recipient],
      subject: "Invitation à rejoindre un espace professionnel Nka Wari",
      text: "Vous êtes invité à rejoindre un espace professionnel Nka Wari comme " + roleLabel
        + ". Acceptez l'invitation en ouvrant ce lien : " + invitationUrl
        + ". Ce lien expire dans 7 jours.",
      html: "<p>Vous êtes invité à rejoindre un espace professionnel Nka Wari comme <strong>" + safeRole
        + "</strong>.</p><p><a href=\"" + safeUrl + "\">Accepter l'invitation</a></p>"
        + "<p>Ce lien expire dans 7 jours. Si vous n'attendiez pas cette invitation, ignorez ce message.</p>",
    }),
  });
  return response.ok;
}

async function listBusinessWorkspaceTeam(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  const workspaceId = new URL(request.url).searchParams.get("workspaceId")?.trim() ?? "";
  if (!validUuid(workspaceId)) return json({ error: "INVALID_WORKSPACE" }, 400);
  try {
    const result = await supabaseRpc(config, auth.token, "list_business_workspace_team", {
      target_workspace_id: workspaceId,
    });
    if (!isRecord(result) || !Array.isArray(result.members) || !Array.isArray(result.invitations)) {
      return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    }
    return json(result);
  } catch (error) { return expenseError(error); }
}

async function createBusinessWorkspaceInvitation(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  let body: unknown;
  try { body = await request.json(); } catch {
    return json({ error: "INVALID_REQUEST", message: "Corps JSON invalide." }, 400);
  }
  if (!isRecord(body)) return json({ error: "INVALID_INVITATION" }, 400);
  const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const role = typeof body.role === "string" ? body.role : "";
  const assignments = body.activityAssignments;
  const emailParts = email.split("@");
  const validEmail = emailParts.length === 2 && emailParts[0].length > 0
    && emailParts[1].includes(".") && !Array.from(email).some((character) => character.charCodeAt(0) <= 32);
  if (!validUuid(workspaceId) || !validEmail || email.length > 254
    || !["admin", "accountant", "member"].includes(role) || !Array.isArray(assignments)
    || assignments.length > 50) return json({ error: "INVALID_INVITATION" }, 400);
  const activityAssignments: Array<{ activityId: string; role: string }> = [];
  const seen = new Set<string>();
  for (const entry of assignments) {
    if (!isRecord(entry) || !validUuid(entry.activityId)
      || !["manager", "accountant", "member"].includes(String(entry.role))) {
      return json({ error: "INVALID_ACTIVITY_ASSIGNMENT" }, 400);
    }
    const activityId = String(entry.activityId).toLowerCase();
    if (seen.has(activityId)) return json({ error: "DUPLICATE_ACTIVITY_ASSIGNMENT" }, 400);
    seen.add(activityId);
    activityAssignments.push({ activityId, role: String(entry.role) });
  }
  if ((role === "admin" && activityAssignments.length !== 0)
    || (role !== "admin" && activityAssignments.length === 0)) {
    return json({ error: "INVALID_ACTIVITY_SCOPE" }, 400);
  }

  const randomBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = bytesToBase64Url(randomBytes);
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  try {
    const result = await supabaseRpc(config, auth.token, "create_business_workspace_invitation", {
      target_workspace_id: workspaceId,
      target_email: email,
      target_role: role,
      target_activity_assignments: activityAssignments.map((assignment) => ({
        activityId: assignment.activityId,
        role: assignment.role,
      })),
      target_token_hash: tokenHash,
      target_expires_at: expiresAt,
    });
    if (!isRecord(result) || !validUuid(result.invitation_id)) {
      return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    }
    let baseUrl = request.url;
    if (env.APP_BASE_URL?.trim()) {
      try {
        const configured = new URL(env.APP_BASE_URL.trim());
        if (configured.protocol === "https:") baseUrl = configured.origin;
      } catch { /* Use the current request origin when the optional app URL is invalid. */ }
    }
    const invitationUrl = new URL("/invite/accept", baseUrl);
    invitationUrl.searchParams.set("token", token);
    let emailSent = false;
    try { emailSent = await sendWorkspaceInvitationEmail(env, email, invitationUrl.toString(), role); }
    catch { emailSent = false; }
    return json({
      invitationId: result.invitation_id,
      invitationUrl: invitationUrl.toString(),
      emailSent,
      expiresAt,
    }, 201);
  } catch (error) { return expenseError(error); }
}

async function acceptBusinessWorkspaceInvitation(request: Request, env: Env): Promise<Response> {
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  let body: unknown;
  try { body = await request.json(); } catch {
    return json({ error: "INVALID_REQUEST", message: "Corps JSON invalide." }, 400);
  }
  if (!isRecord(body) || typeof body.token !== "string" || !/^[A-Za-z0-9_-]{40,64}$/.test(body.token)) {
    return json({ error: "INVALID_INVITATION_TOKEN" }, 400);
  }
  try {
    const result = await supabaseRpc(config, auth.token, "accept_business_workspace_invitation", {
      target_token_hash: await sha256Hex(body.token),
    });
    if (!isRecord(result) || !validUuid(result.workspace_id)
      || !["admin", "accountant", "member"].includes(String(result.role))) {
      return json({ error: "INVALID_SUPABASE_RESPONSE" }, 502);
    }
    return json(result);
  } catch (error) { return expenseError(error); }
}

async function revokeBusinessWorkspaceInvitation(request: Request, env: Env, invitationId: string): Promise<Response> {
  if (!validUuid(invitationId)) return json({ error: "INVALID_INVITATION_ID" }, 400);
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  let body: unknown;
  try { body = await request.json(); } catch {
    return json({ error: "INVALID_REQUEST", message: "Corps JSON invalide." }, 400);
  }
  if (!isRecord(body) || !validUuid(body.workspaceId)) return json({ error: "INVALID_WORKSPACE" }, 400);
  try {
    const result = await supabaseRpc(config, auth.token, "revoke_business_workspace_invitation", {
      target_workspace_id: body.workspaceId,
      target_invitation_id: invitationId,
    });
    return json(result);
  } catch (error) { return expenseError(error); }
}

async function updateBusinessWorkspaceMember(request: Request, env: Env, userId: string, operation: "status" | "role"): Promise<Response> {
  if (!validUuid(userId)) return json({ error: "INVALID_MEMBER_ID" }, 400);
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  let body: unknown;
  try { body = await request.json(); } catch {
    return json({ error: "INVALID_REQUEST", message: "Corps JSON invalide." }, 400);
  }
  if (!isRecord(body) || !validUuid(body.workspaceId)) return json({ error: "INVALID_WORKSPACE" }, 400);
  const rpcName = operation === "status" ? "set_business_workspace_member_status" : "set_business_workspace_member_role";
  const field = operation === "status" ? body.status : body.role;
  const allowed = operation === "status" ? ["active", "suspended"] : ["admin", "accountant", "member"];
  if (typeof field !== "string" || !allowed.includes(field)) return json({ error: "INVALID_MEMBER_UPDATE" }, 400);
  try {
    const result = await supabaseRpc(config, auth.token, rpcName, {
      target_workspace_id: body.workspaceId,
      target_user_id: userId,
      [operation === "status" ? "target_status" : "target_role"]: field,
    });
    return json(result);
  } catch (error) { return expenseError(error); }
}

async function updateBusinessActivityMemberRole(request: Request, env: Env, userId: string, activityId: string, remove: boolean): Promise<Response> {
  if (!validUuid(userId) || !validUuid(activityId)) return json({ error: "INVALID_MEMBER_ACTIVITY" }, 400);
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  let body: unknown;
  try { body = await request.json(); } catch {
    return json({ error: "INVALID_REQUEST", message: "Corps JSON invalide." }, 400);
  }
  if (!isRecord(body) || !validUuid(body.workspaceId)) return json({ error: "INVALID_WORKSPACE" }, 400);
  const role = remove ? null : body.role;
  if (!remove && (typeof role !== "string" || !["manager", "accountant", "member"].includes(role))) {
    return json({ error: "INVALID_ACTIVITY_ROLE" }, 400);
  }
  try {
    const result = await supabaseRpc(config, auth.token, "set_business_activity_member_role", {
      target_workspace_id: body.workspaceId,
      target_user_id: userId,
      target_activity_id: activityId,
      target_role: role,
    });
    return json(result);
  } catch (error) { return expenseError(error); }
}

async function updateBusinessMemberPermissions(request: Request, env: Env, userId: string): Promise<Response> {
  if (!validUuid(userId)) return json({ error: "INVALID_MEMBER_ID" }, 400);
  const config = readConfig(env);
  if (!config) return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  const auth = readExpenseAuth(request);
  if (auth instanceof Response) return auth;
  let body: unknown;
  try { body = await request.json(); } catch {
    return json({ error: "INVALID_REQUEST", message: "Corps JSON invalide." }, 400);
  }
  if (!isRecord(body) || !validUuid(body.workspaceId)
    || (body.activityId !== null && body.activityId !== undefined && !validUuid(body.activityId))
    || !isRecord(body.overrides)) return json({ error: "INVALID_PERMISSION_OVERRIDES" }, 400);
  const overrides: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(body.overrides)) {
    if (typeof value !== "boolean" || key.length > 100) return json({ error: "INVALID_PERMISSION_OVERRIDES" }, 400);
    overrides[key] = value;
  }
  try {
    await supabaseRpc(config, auth.token, "set_member_permission_overrides", {
      target_workspace_id: body.workspaceId,
      target_user_id: userId,
      target_overrides: overrides,
      target_activity_id: body.activityId ?? null,
    });
    return json({ success: true });
  } catch (error) { return expenseError(error); }
}

function getPublicConfig(env: Env): Response {
  const config = readConfig(env);
  if (!config) {
    return json({ error: "SUPABASE_NOT_CONFIGURED" }, 503);
  }
  // Publishable/anon keys are designed for browser use; RLS and user JWTs
  // remain the authorization boundary. Never return a service-role key here.
  return json({
    supabaseUrl: config.url,
    publishableKey: config.key,
  });
}

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/api/public-config" && request.method === "GET") {
      return getPublicConfig(env);
    }

    if (pathname === "/api/spaces/overview" && request.method === "GET") {
      return getSpacesOverview(request, env);
    }

    if (pathname === "/api/business/suppliers" && request.method === "GET") {
      return listBusinessSuppliers(request, env);
    }

    if (pathname === "/api/business/suppliers" && request.method === "POST") {
      return upsertBusinessSupplier(request, env);
    }

    const supplierArchivePrefix = "/api/business/suppliers/";
    const supplierArchiveId = pathname.startsWith(supplierArchivePrefix) && pathname.endsWith("/archive")
      ? pathname.slice(supplierArchivePrefix.length, -"/archive".length) : "";
    if (validUuid(supplierArchiveId) && request.method === "POST") {
      return archiveBusinessSupplier(request, env, supplierArchiveId);
    }


    if (pathname === "/api/business/team" && request.method === "GET") {
      return listBusinessWorkspaceTeam(request, env);
    }
    if (pathname === "/api/business/invitations" && request.method === "POST") {
      return createBusinessWorkspaceInvitation(request, env);
    }
    if (pathname === "/api/business/invitations/accept" && request.method === "POST") {
      return acceptBusinessWorkspaceInvitation(request, env);
    }
    const revokeInvitationMatch = /^\/api\/business\/invitations\/([0-9a-f-]{36})\/revoke$/i.exec(pathname);
    if (revokeInvitationMatch && request.method === "POST") {
      return revokeBusinessWorkspaceInvitation(request, env, revokeInvitationMatch[1]);
    }
    const memberPermissionsMatch = /^\/api\/business\/team\/([0-9a-f-]{36})\/permissions$/i.exec(pathname);
    if (memberPermissionsMatch && request.method === "PUT") {
      return updateBusinessMemberPermissions(request, env, memberPermissionsMatch[1]);
    }
    const memberActivityMatch = /^\/api\/business\/team\/([0-9a-f-]{36})\/activities\/([0-9a-f-]{36})$/i.exec(pathname);
    if (memberActivityMatch && (request.method === "PUT" || request.method === "DELETE")) {
      return updateBusinessActivityMemberRole(request, env, memberActivityMatch[1], memberActivityMatch[2], request.method === "DELETE");
    }
    const memberUpdateMatch = /^\/api\/business\/team\/([0-9a-f-]{36})\/(status|role)$/i.exec(pathname);
    if (memberUpdateMatch && request.method === "PATCH") {
      return updateBusinessWorkspaceMember(request, env, memberUpdateMatch[1], memberUpdateMatch[2] as "status" | "role");
    }

    if (pathname === "/api/business/recurring-expenses" && request.method === "GET") {
      return listBusinessRecurringExpenses(request, env);
    }
    if (pathname === "/api/business/recurring-expenses" && request.method === "POST") {
      return upsertBusinessRecurringExpense(request, env, null);
    }
    const recurringRecordMatch = /^\/api\/business\/recurring-expenses\/([0-9a-f-]{36})\/record$/i.exec(pathname);
    if (recurringRecordMatch && request.method === "POST") {
      return recordBusinessRecurringExpense(request, env, recurringRecordMatch[1]);
    }
    const recurringTemplateMatch = /^\/api\/business\/recurring-expenses\/([0-9a-f-]{36})$/i.exec(pathname);
    if (recurringTemplateMatch && request.method === "PATCH") {
      return upsertBusinessRecurringExpense(request, env, recurringTemplateMatch[1]);
    }

    if (pathname === "/api/business/project-budgets" && request.method === "GET") {
      return listBusinessProjectBudgets(request, env);
    }
    if (pathname === "/api/business/project-budgets" && request.method === "POST") {
      return upsertBusinessProjectBudget(request, env, null);
    }
    const projectBudgetMatch = /^\/api\/business\/project-budgets\/([0-9a-f-]{36})$/i.exec(pathname);
    if (projectBudgetMatch && request.method === "PATCH") {
      return upsertBusinessProjectBudget(request, env, projectBudgetMatch[1]);
    }
    const expenseBudgetMatch = /^\/api\/business\/expenses\/([0-9a-f-]{36})\/project-budget$/i.exec(pathname);
    if (expenseBudgetMatch && request.method === "POST") {
      return setBusinessExpenseProjectBudget(request, env, expenseBudgetMatch[1]);
    }

    if (pathname === "/api/business/expenses" && request.method === "GET") {
      return listBusinessExpenses(request, env);
    }

    if (pathname === "/api/business/expenses" && request.method === "POST") {
      return createBusinessExpense(request, env);
    }

    const expensePayMatch = /^\/api\/business\/expenses\/([0-9a-f-]{36})\/pay$/i.exec(pathname);
    if (expensePayMatch && request.method === "POST") {
      return payBusinessExpense(request, env, expensePayMatch[1]);
    }

    const expenseCancelMatch = /^\/api\/business\/expenses\/([0-9a-f-]{36})\/cancel$/i.exec(pathname);
    if (expenseCancelMatch && request.method === "POST") {
      return cancelBusinessExpense(request, env, expenseCancelMatch[1]);
    }

    if (pathname === "/api/personal/operations" && request.method === "GET") {
      return getPersonalOperations(request, env);
    }
    if (pathname === "/api/personal/budgets" && request.method === "POST") {
      return createPersonalBudget(request, env);
    }
    if (pathname === "/api/personal/savings-goals" && request.method === "POST") {
      return createPersonalSavingsGoal(request, env);
    }
    const personalContributionMatch = /^\/api\/personal\/savings-goals\/([0-9a-f-]{36})\/contributions$/i.exec(pathname);
    if (personalContributionMatch && request.method === "POST") {
      return addPersonalSavingsContribution(request, env, personalContributionMatch[1]);
    }
    const personalSavingsModeMatch = /^\/api\/personal\/savings-goals\/([0-9a-f-]{36})\/mode$/i.exec(pathname);
    if (personalSavingsModeMatch && request.method === "PATCH") {
      return updatePersonalSavingsMode(request, env, personalSavingsModeMatch[1]);
    }

    if (pathname === "/api/ledger/transactions" && request.method === "GET") {
      return getLedgerTransactions(request, env);
    }

    if (pathname === "/api/ledger/transactions" && request.method === "POST") {
      return createLedgerTransaction(request, env);
    }

    if (pathname === "/api/ledger/transfers" && request.method === "POST") {
      return createLedgerTransfer(request, env);
    }

    if (pathname === "/api/ledger/accounts" && request.method === "POST") {
      return createLedgerAccount(request, env);
    }

    if (pathname === "/api/spaces/personal" && request.method === "POST") {
      return createPersonalSpace(request, env);
    }

    if (pathname === "/api/spaces/business" && request.method === "POST") {
      return createBusinessWorkspace(request, env);
    }

    if (pathname === "/api" || pathname.startsWith("/api/")) {
      return json({
        error: "API_ENDPOINT_NOT_IMPLEMENTED",
        method: request.method,
        path: pathname,
        message: "Cette opération n’est pas encore disponible dans le backend de production.",
      }, 501);
    }

    return env.ASSETS.fetch(request);
  },
};

export default worker;
