export type PostgresErrorCategory =
  | 'USER_INPUT'
  | 'CONFLICT'
  | 'AUTHORIZATION'
  | 'INTERNAL_ANOMALY';

export type SupportedHttpStatus = 400 | 401 | 403 | 404 | 409 | 500;

export interface PgErrorDetails {
  code: string;
  constraint: string | null;
  table: string | null;
  column: string | null;
  schema: string | null;
  detail: string | null;
  message: string | null;
}

export interface MappedPostgresError {
  statusCode: SupportedHttpStatus;
  category: PostgresErrorCategory;
  clientMessage: string;
  sqlState: string | null;
  constraintName: string | null;
  tableName: string | null;
  columnName: string | null;
}

export interface MapPostgresErrorOptions {
  fallbackMessage?: string;
}

const DEFAULT_FALLBACK_MESSAGE = 'Erreur interne du serveur.';

const USER_INPUT_NOT_NULL_COLUMNS = new Set([
  'name',
  'label',
  'amount',
  'category',
  'sector',
  'code',
  'account_kind',
  'provider_name',
  'direction',
  'channel',
  'email',
  'occurred_at',
]);

const INTERNAL_NULL_VALUE_PATTERN =
  /\b(nkawari\.auth_user_id|auth_user_id|scope_id|source_scope_id|user_id|space_type|source_space_type|personal_space_id|business_space_id|source_personal_space_id|source_business_space_id|transfer_group_id|transfer_id|reference_code|document_counters|currency|set_config|into strict|table\s+name|column\s+name|constraint\s+name)\b/i;

const USER_INPUT_NULL_PARAM_PATTERN =
  /\bp_(?:name|label|amount|category|sector|code|account_kind|provider_name|direction|channel|email|occurred_at)\b/i;

const INTERNAL_INVARIANT_CHECK_CONSTRAINTS = new Set([
  'chk_financial_accounts_space_scope',
  'chk_transactions_space_scope',
  'chk_transactions_status',
  'chk_transactions_space_type',
  'chk_transactions_reference_strict',
  'chk_transactions_reference_format_nullable',
  'chk_transfers_source_space',
  'chk_transfers_reference_strict',
  'chk_document_counters_space',
  'chk_document_counters_domain',
]);

const CONFLICT_CHECK_CONSTRAINTS = new Set([
  'chk_document_counters_last_value',
]);

const USER_INPUT_CHECK_CONSTRAINTS = new Set([
  'chk_activities_code_normalized_format',
  'chk_transfers_distinct_accounts',
  'chk_transfers_amount_positive',
  'chk_transactions_amount_positive',
  'chk_transactions_direction',
  'chk_accounts_space_type',
]);

/**
 * Contraintes FOREIGN KEY internes, composites ou de rattachement utilisateur
 * (migrations 001 & 002 et schéma Drizzle). Toute violation relève d'une anomalie
 * interne (HTTP 500), jamais d'une erreur de saisie utilisateur (400).
 */
const INTERNAL_FOREIGN_KEY_CONSTRAINTS = new Set([
  // Rattachements user_id -> users(id) (Phase 1 & Phase 2, Drizzle + PG)
  'personal_spaces_user_id_users_id_fk',
  'personal_spaces_user_id_fkey',
  'business_spaces_user_id_users_id_fk',
  'business_spaces_user_id_fkey',
  'financial_accounts_user_id_users_id_fk',
  'financial_accounts_user_id_fkey',
  'transactions_user_id_users_id_fk',
  'transactions_user_id_fkey',
  'fk_dc_user',
  'document_counters_user_id_users_id_fk',
  'document_counters_user_id_fkey',
  'fk_transfers_user',
  'transfers_user_id_users_id_fk',
  'transfers_user_id_fkey',
  // Rattachements internes document_counters (001)
  'fk_dc_personal',
  'document_counters_personal_space_id_personal_spaces_id_fk',
  'document_counters_personal_space_id_fkey',
  'fk_dc_business',
  'document_counters_business_space_id_business_spaces_id_fk',
  'document_counters_business_space_id_fkey',
  // Rattachements internes et composites transfers (002)
  'fk_transfers_src_personal',
  'transfers_source_personal_space_id_personal_spaces_id_fk',
  'transfers_source_personal_space_id_fkey',
  'fk_transfers_src_business',
  'transfers_source_business_space_id_business_spaces_id_fk',
  'transfers_source_business_space_id_fkey',
  'fk_transfers_src_account',
  'transfers_source_account_id_financial_accounts_id_fk',
  'transfers_source_account_id_fkey',
  'fk_transfers_dst_account',
  'transfers_target_account_id_financial_accounts_id_fk',
  'transfers_target_account_id_fkey',
  // Rattachements internes et composites transactions (001 & 002)
  'fk_tx_account_composite',
  'transactions_account_id_financial_accounts_id_fk',
  'transactions_account_id_fkey',
  'fk_tx_transfer_composite',
  'transactions_transfer_id_transfers_id_fk',
  'transactions_transfer_id_fkey',
  'fk_tx_personal_restrict',
  'transactions_personal_space_id_personal_spaces_id_fk',
  'transactions_personal_space_id_fkey',
  'fk_tx_business_restrict',
  'transactions_business_space_id_business_spaces_id_fk',
  'transactions_business_space_id_fkey',
  // Rattachements internes et composites financial_accounts (001 & 002)
  'fk_fa_personal_restrict',
  'financial_accounts_personal_space_id_personal_spaces_id_fk',
  'financial_accounts_personal_space_id_fkey',
  'fk_fa_business_restrict',
  'financial_accounts_business_space_id_business_spaces_id_fk',
  'financial_accounts_business_space_id_fkey',
]);

/**
 * Contraintes FOREIGN KEY explicitement liées à des références fournies par l'utilisateur
 * (espace professionnel sur activité, activité sur compte ou transaction).
 * En contexte de suppression bloquée (ON DELETE RESTRICT), elles peuvent produire un 409 CONFLICT.
 */
const USER_INPUT_FOREIGN_KEY_CONSTRAINTS = new Set([
  'activities_business_space_id_business_spaces_id_fk',
  'activities_business_space_id_fkey',
  'financial_accounts_activity_id_activities_id_fk',
  'financial_accounts_activity_id_fkey',
  'transactions_activity_id_activities_id_fk',
  'transactions_activity_id_fkey',
]);

/**
 * Contraintes FOREIGN KEY pouvant représenter un conflit métier documenté (409)
 * lorsqu'une suppression est bloquée par des enregistrements liés.
 */
const DELETE_CONFLICT_FOREIGN_KEY_CONSTRAINTS = new Set([
  'transactions_activity_id_activities_id_fk',
  'transactions_activity_id_fkey',
]);

export interface RaiseExceptionRule {
  pattern: RegExp;
  statusCode: SupportedHttpStatus;
  category: PostgresErrorCategory;
  clientMessage: string;
}

const KNOWN_RAISE_EXCEPTION_RULES: readonly RaiseExceptionRule[] = [
  // 1. Sécurité / Autorisation explicite (403)
  {
    pattern:
      /^(?:contexte d['’]identité(?:\s+applicatif)?\s+nkawari\.auth_user_id\b|refus d['’]autorisation\s*:|accès non autorisé\s+nkawari\.auth_user_id\b)/i,
    statusCode: 403,
    category: 'AUTHORIZATION',
    clientMessage: 'Accès ou opération non autorisée.',
  },
  // Triggers Phase 2 de blocage des mutations directes (fn_block_direct_transfer_mutation / fn_block_transfer_leg_mutation)
  {
    pattern:
      /^modification ou suppression directe d['’]un(?:e écriture de)? transfert\s+\([^)]+\)\s+interdite$/i,
    statusCode: 403,
    category: 'AUTHORIZATION',
    clientMessage:
      'Opération refusée par la politique d’intégrité et de sécurité des transferts.',
  },
  // 2. Conflits métier explicitement identifiés (409)
  {
    pattern: /^solde disponible insuffisant\b/i,
    statusCode: 409,
    category: 'CONFLICT',
    clientMessage:
      'Solde disponible insuffisant sur le compte source pour exécuter cette opération.',
  },
  {
    pattern:
      /^un compte archivé ne peut pas participer à (?:un transfert|cette opération)\.?$/i,
    statusCode: 409,
    category: 'CONFLICT',
    clientMessage:
      'Un compte archivé ne peut pas participer à un transfert.',
  },
  {
    pattern: /^plafond compteur 999999 atteint\b/i,
    statusCode: 409,
    category: 'CONFLICT',
    clientMessage:
      'Capacité maximale de numérotation atteinte pour cet espace.',
  },
  // 3. Erreurs de saisie / paramètres métier explicitement identifiées (400)
  {
    pattern:
      /^le compte source et le compte destination doivent être distincts\.?$/i,
    statusCode: 400,
    category: 'USER_INPUT',
    clientMessage:
      'Le compte source et le compte destination doivent être distincts.',
  },
  {
    pattern: /^le montant du transfert doit être strictement positif\.?$/i,
    statusCode: 400,
    category: 'USER_INPUT',
    clientMessage: 'Le montant du transfert doit être strictement positif.',
  },
  {
    pattern:
      /^devises différentes(?:\s+\([^)]+\))?\s+interdites\s+\(modèle a mono-devise\)\.?$/i,
    statusCode: 400,
    category: 'USER_INPUT',
    clientMessage:
      'Les devises différentes ne peuvent jamais être additionnées ou transférées sans opération de change dédiée.',
  },
  {
    pattern: /^horodatage de transfert hors plage autorisée\.?$/i,
    statusCode: 400,
    category: 'USER_INPUT',
    clientMessage:
      'La date d’opération doit correspondre à une année UTC comprise entre 2000 et 9999.',
  },
  {
    pattern:
      /^année utc(?:\s+\([^)]+\))?\s+hors plage(?:\s+autorisée)?\s+\[2000\.\.9999\]\.?$/i,
    statusCode: 400,
    category: 'USER_INPUT',
    clientMessage:
      'La date d’opération doit correspondre à une année UTC comprise entre 2000 et 9999.',
  },
  {
    pattern: /^paramètres de transfert manquants ou nuls\.?$/i,
    statusCode: 400,
    category: 'USER_INPUT',
    clientMessage: 'Les paramètres du transfert sont invalides ou incomplets.',
  },
  {
    pattern: /^identifiants de comptes(?:\s+de transfert)?\s+invalides\.?$/i,
    statusCode: 400,
    category: 'USER_INPUT',
    clientMessage: 'Les paramètres du transfert sont invalides ou incomplets.',
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readOptionalString(
  obj: Record<string, unknown>,
  key: string
): string | null {
  const val = obj[key];
  return typeof val === 'string' && val.length > 0 ? val : null;
}

function isSupportedHttpStatus(code: unknown): code is SupportedHttpStatus {
  return (
    code === 400 ||
    code === 401 ||
    code === 403 ||
    code === 404 ||
    code === 409 ||
    code === 500
  );
}

const MAX_CAUSE_DEPTH = 12;

/**
 * Extrait les métadonnées PostgreSQL depuis une erreur `pg` directe
 * ou encapsulée via `error.cause` sur plusieurs niveaux (comportement Drizzle / services).
 */
export function extractPostgresErrorDetails(
  error: unknown
): PgErrorDetails | null {
  let current: unknown = error;
  const visited = new Set<object>();

  for (
    let depth = 0;
    depth < MAX_CAUSE_DEPTH && isRecord(current) && !visited.has(current);
    depth += 1
  ) {
    visited.add(current);
    const code = readOptionalString(current, 'code');
    if (code && /^[0-9A-Z]{5}$/.test(code)) {
      return {
        code,
        constraint: readOptionalString(current, 'constraint'),
        table: readOptionalString(current, 'table'),
        column: readOptionalString(current, 'column'),
        schema: readOptionalString(current, 'schema'),
        detail: readOptionalString(current, 'detail'),
        message: readOptionalString(current, 'message'),
      };
    }
    current = current.cause;
  }

  return null;
}

function mapUniqueViolation(details: PgErrorDetails): MappedPostgresError {
  const constraint = details.constraint;
  let clientMessage = 'Conflit : cette ressource ou référence existe déjà.';

  if (constraint === 'uq_transactions_reversal_of_id') {
    clientMessage = 'Cette écriture a déjà fait l’objet d’une compensation.';
  } else if (constraint === 'uq_activities_business_space_code_norm') {
    clientMessage =
      'Ce code d’activité existe déjà dans cet espace professionnel.';
  } else if (
    constraint === 'personal_spaces_user_id_unique' ||
    constraint === 'personal_spaces_user_id_key'
  ) {
    clientMessage =
      'Un utilisateur ne peut posséder qu’un seul espace personnel.';
  } else if (
    constraint === 'uq_transactions_scope_reference_code' ||
    constraint === 'uq_transfers_scope_reference_code' ||
    constraint === 'uq_transfers_transfer_group_id' ||
    constraint === 'uq_transactions_transfer_group_direction' ||
    constraint === 'uq_document_counters_scope'
  ) {
    clientMessage =
      'Conflit de référence ou d’unicité détecté lors de l’enregistrement.';
  }

  return {
    statusCode: 409,
    category: 'CONFLICT',
    clientMessage,
    sqlState: details.code,
    constraintName: constraint,
    tableName: details.table,
    columnName: details.column,
  };
}

function mapCheckViolation(details: PgErrorDetails): MappedPostgresError {
  const constraint = details.constraint;

  const isCounterSaturation =
    (constraint !== null && CONFLICT_CHECK_CONSTRAINTS.has(constraint)) ||
    (constraint === null &&
      typeof details.message === 'string' &&
      /plafond compteur 999999 atteint/i.test(details.message));

  if (isCounterSaturation) {
    return {
      statusCode: 409,
      category: 'CONFLICT',
      clientMessage:
        'La capacité maximale annuelle de numérotation a été atteinte pour cet espace.',
      sqlState: details.code,
      constraintName: constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  if (constraint !== null && USER_INPUT_CHECK_CONSTRAINTS.has(constraint)) {
    let clientMessage =
      'Les données transmises ne respectent pas les règles de validation attendues.';

    if (constraint === 'chk_activities_code_normalized_format') {
      clientMessage =
        'Le code d’activité doit contenir 2 à 16 caractères alphanumériques majuscules valides.';
    } else if (constraint === 'chk_transfers_distinct_accounts') {
      clientMessage =
        'Le compte source et le compte destination doivent être distincts.';
    } else if (constraint === 'chk_transfers_amount_positive') {
      clientMessage = 'Le montant du transfert doit être strictement positif.';
    } else if (constraint === 'chk_transactions_amount_positive') {
      clientMessage = 'Le montant doit être strictement positif.';
    } else if (constraint === 'chk_transactions_direction') {
      clientMessage = 'Le sens de la transaction est invalide.';
    } else if (constraint === 'chk_accounts_space_type') {
      clientMessage = 'Le type d’espace financier est invalide.';
    }

    return {
      statusCode: 400,
      category: 'USER_INPUT',
      clientMessage,
      sqlState: details.code,
      constraintName: constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  const clientMessage =
    constraint !== null && INTERNAL_INVARIANT_CHECK_CONSTRAINTS.has(constraint)
      ? 'Anomalie interne de cohérence financière détectée.'
      : 'Anomalie interne détectée lors de la validation des données financières.';

  return {
    statusCode: 500,
    category: 'INTERNAL_ANOMALY',
    clientMessage,
    sqlState: details.code,
    constraintName: constraint,
    tableName: details.table,
    columnName: details.column,
  };
}

function mapNotNullViolation(details: PgErrorDetails): MappedPostgresError {
  if (details.column && USER_INPUT_NOT_NULL_COLUMNS.has(details.column)) {
    return {
      statusCode: 400,
      category: 'USER_INPUT',
      clientMessage: 'Un champ obligatoire est manquant.',
      sqlState: details.code,
      constraintName: details.constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  return {
    statusCode: 500,
    category: 'INTERNAL_ANOMALY',
    clientMessage:
      'Anomalie interne : une donnée structurelle requise est absente.',
    sqlState: details.code,
    constraintName: details.constraint,
    tableName: details.table,
    columnName: details.column,
  };
}

function mapNullValueNotAllowed(details: PgErrorDetails): MappedPostgresError {
  if (details.column) {
    if (USER_INPUT_NOT_NULL_COLUMNS.has(details.column)) {
      return {
        statusCode: 400,
        category: 'USER_INPUT',
        clientMessage:
          'Un paramètre ou champ obligatoire est manquant ou invalide.',
        sqlState: details.code,
        constraintName: details.constraint,
        tableName: details.table,
        columnName: details.column,
      };
    }

    return {
      statusCode: 500,
      category: 'INTERNAL_ANOMALY',
      clientMessage: 'Anomalie interne : valeur nulle non autorisée.',
      sqlState: details.code,
      constraintName: details.constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  const combinedContext = `${details.message ?? ''} ${details.detail ?? ''}`;
  if (
    !INTERNAL_NULL_VALUE_PATTERN.test(combinedContext) &&
    USER_INPUT_NULL_PARAM_PATTERN.test(combinedContext)
  ) {
    return {
      statusCode: 400,
      category: 'USER_INPUT',
      clientMessage:
        'Un paramètre ou champ obligatoire est manquant ou invalide.',
      sqlState: details.code,
      constraintName: details.constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  return {
    statusCode: 500,
    category: 'INTERNAL_ANOMALY',
    clientMessage: 'Anomalie interne : valeur nulle non autorisée.',
    sqlState: details.code,
    constraintName: details.constraint,
    tableName: details.table,
    columnName: details.column,
  };
}

function isForeignKeyDeleteConflict(details: PgErrorDetails): boolean {
  const combined = `${details.message ?? ''} ${details.detail ?? ''}`;
  return (
    /\bupdate or delete on table\b/i.test(combined) ||
    /\bis still referenced from table\b/i.test(combined)
  );
}

function mapForeignKeyViolation(details: PgErrorDetails): MappedPostgresError {
  const constraint = details.constraint;

  if (
    constraint !== null &&
    DELETE_CONFLICT_FOREIGN_KEY_CONSTRAINTS.has(constraint) &&
    isForeignKeyDeleteConflict(details)
  ) {
    return {
      statusCode: 409,
      category: 'CONFLICT',
      clientMessage:
        'Opération impossible : cette ressource est protégée par des écritures comptables liées.',
      sqlState: details.code,
      constraintName: constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  if (constraint !== null && USER_INPUT_FOREIGN_KEY_CONSTRAINTS.has(constraint)) {
    return {
      statusCode: 400,
      category: 'USER_INPUT',
      clientMessage:
        'La ressource associée référencée est introuvable ou invalide.',
      sqlState: details.code,
      constraintName: constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  const clientMessage =
    constraint !== null && INTERNAL_FOREIGN_KEY_CONSTRAINTS.has(constraint)
      ? 'Anomalie interne de cohérence référentielle détectée.'
      : 'Anomalie interne détectée lors de la vérification des liaisons comptables.';

  return {
    statusCode: 500,
    category: 'INTERNAL_ANOMALY',
    clientMessage,
    sqlState: details.code,
    constraintName: constraint,
    tableName: details.table,
    columnName: details.column,
  };
}

export function mapRaiseException(
  details: PgErrorDetails
): MappedPostgresError {
  const rawMessage = (details.message ?? '').trim();

  for (const rule of KNOWN_RAISE_EXCEPTION_RULES) {
    if (rule.pattern.test(rawMessage)) {
      return {
        statusCode: rule.statusCode,
        category: rule.category,
        clientMessage: rule.clientMessage,
        sqlState: details.code,
        constraintName: details.constraint,
        tableName: details.table,
        columnName: details.column,
      };
    }
  }

  return {
    statusCode: 500,
    category: 'INTERNAL_ANOMALY',
    clientMessage: 'Anomalie interne détectée lors de l’opération comptable.',
    sqlState: details.code,
    constraintName: details.constraint,
    tableName: details.table,
    columnName: details.column,
  };
}

function classifyAppStatusCategory(
  statusCode: SupportedHttpStatus
): PostgresErrorCategory {
  if (statusCode === 401 || statusCode === 403) return 'AUTHORIZATION';
  if (statusCode === 409) return 'CONFLICT';
  if (statusCode === 400 || statusCode === 404) return 'USER_INPUT';
  return 'INTERNAL_ANOMALY';
}

/**
 * Convertit une erreur PostgreSQL (ou une erreur HTTP applicative existante)
 * en réponse HTTP catégorisée sans jamais exposer de détails SQL sensibles au client.
 */
export function mapPostgresError(
  error: unknown,
  options?: MapPostgresErrorOptions
): MappedPostgresError {
  if (
    isRecord(error) &&
    isSupportedHttpStatus(error.statusCode) &&
    typeof error.message === 'string' &&
    error.message.trim().length > 0
  ) {
    const pgDetails = extractPostgresErrorDetails(error);
    const explicitSqlState = readOptionalString(error, 'sqlState');
    const explicitConstraintName = readOptionalString(error, 'constraintName');
    const explicitTableName = readOptionalString(error, 'tableName');
    const explicitColumnName = readOptionalString(error, 'columnName');

    return {
      statusCode: error.statusCode,
      category: classifyAppStatusCategory(error.statusCode),
      clientMessage: error.message,
      sqlState: explicitSqlState ?? pgDetails?.code ?? null,
      constraintName: explicitConstraintName ?? pgDetails?.constraint ?? null,
      tableName: explicitTableName ?? pgDetails?.table ?? null,
      columnName: explicitColumnName ?? pgDetails?.column ?? null,
    };
  }

  const pgDetails = extractPostgresErrorDetails(error);
  if (pgDetails) {
    switch (pgDetails.code) {
      case '23505':
        return mapUniqueViolation(pgDetails);
      case '23514':
        return mapCheckViolation(pgDetails);
      case '23502':
        return mapNotNullViolation(pgDetails);
      case '23503':
        return mapForeignKeyViolation(pgDetails);
      case '22003':
        return {
          statusCode: 400,
          category: 'USER_INPUT',
          clientMessage: 'Valeur numérique hors limites autorisées.',
          sqlState: pgDetails.code,
          constraintName: pgDetails.constraint,
          tableName: pgDetails.table,
          columnName: pgDetails.column,
        };
      case '22004':
        return mapNullValueNotAllowed(pgDetails);
      case '22007':
        return {
          statusCode: 400,
          category: 'USER_INPUT',
          clientMessage: 'Format de date ou d’heure invalide.',
          sqlState: pgDetails.code,
          constraintName: pgDetails.constraint,
          tableName: pgDetails.table,
          columnName: pgDetails.column,
        };
      case '40001':
      case '40P01':
        return {
          statusCode: 409,
          category: 'CONFLICT',
          clientMessage:
            'Conflit d’accès simultané détecté. Veuillez réessayer l’opération.',
          sqlState: pgDetails.code,
          constraintName: pgDetails.constraint,
          tableName: pgDetails.table,
          columnName: pgDetails.column,
        };
      case '42501':
        return {
          statusCode: 403,
          category: 'AUTHORIZATION',
          clientMessage:
            'Opération refusée par la politique de sécurité base de données.',
          sqlState: pgDetails.code,
          constraintName: pgDetails.constraint,
          tableName: pgDetails.table,
          columnName: pgDetails.column,
        };
      case '23001':
        return {
          statusCode: 409,
          category: 'CONFLICT',
          clientMessage:
            'Suppression impossible : cette ressource est protégée par des enregistrements comptables liés.',
          sqlState: pgDetails.code,
          constraintName: pgDetails.constraint,
          tableName: pgDetails.table,
          columnName: pgDetails.column,
        };
      case 'P0001':
        return mapRaiseException(pgDetails);
      default:
        return {
          statusCode: 500,
          category: 'INTERNAL_ANOMALY',
          clientMessage: options?.fallbackMessage ?? DEFAULT_FALLBACK_MESSAGE,
          sqlState: pgDetails.code,
          constraintName: pgDetails.constraint,
          tableName: pgDetails.table,
          columnName: pgDetails.column,
        };
    }
  }

  return {
    statusCode: 500,
    category: 'INTERNAL_ANOMALY',
    clientMessage: options?.fallbackMessage ?? DEFAULT_FALLBACK_MESSAGE,
    sqlState: null,
    constraintName: null,
    tableName: null,
    columnName: null,
  };
}

/**
 * Journalise côté serveur le SQLSTATE et le nom de contrainte sans les exposer au client.
 */
export function logPostgresError(
  context: string,
  mapped: MappedPostgresError,
  rawError: unknown
): void {
  console.error(`Erreur PostgreSQL [${context}]`, {
    statusCode: mapped.statusCode,
    category: mapped.category,
    sqlState: mapped.sqlState,
    constraintName: mapped.constraintName,
    tableName: mapped.tableName,
    columnName: mapped.columnName,
    error: rawError,
  });
}

export function toClientErrorPayload(mapped: MappedPostgresError): {
  error: string;
} {
  return { error: mapped.clientMessage };
}
