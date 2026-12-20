import type { AuthRequest } from '../../middleware/auth.ts';
import {
  createSupabaseRestClientForRequest,
  type SupabaseRestClientOptions,
  type SupabaseRestRequestOptions,
} from '../../services/supabase-rest.ts';
import type { Tables } from '../../types/supabase-database.ts';

export interface SupabaseReadClient {
  request<T>(
    resource: string,
    request?: SupabaseRestRequestOptions
  ): Promise<T>;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requireUuid(value: string, field: string): string {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!UUID_PATTERN.test(normalized)) {
    throw new TypeError(`${field} doit être un UUID valide.`);
  }
  return normalized;
}

/**
 * Read-only repository for the hosted Supabase identity/workspace schema.
 *
 * The client must be created from the access token attached by verified
 * Supabase middleware. These methods never accept caller-provided roles or
 * permission claims; PostgreSQL RLS remains the authorization boundary.
 */
export class SupabaseReadOnlyWorkspaceRepository {
  private readonly client: SupabaseReadClient;

  constructor(client: SupabaseReadClient) {
    this.client = client;
  }

  async getProfile(
    authenticatedUserId: string
  ): Promise<Tables<'user_profiles'> | null> {
    const userId = requireUuid(authenticatedUserId, 'authenticatedUserId');
    const rows = await this.client.request<Tables<'user_profiles'>[]>(
      'user_profiles',
      {
        query: {
          select: 'id,display_name,avatar_path,locale,timezone,created_at,updated_at',
          id: `eq.${userId}`,
          limit: 1,
        },
      }
    );
    return rows[0] ?? null;
  }

  async getActiveMemberships(
    authenticatedUserId: string
  ): Promise<Tables<'workspace_members'>[]> {
    const userId = requireUuid(authenticatedUserId, 'authenticatedUserId');
    return this.client.request<Tables<'workspace_members'>[]>(
      'workspace_members',
      {
        query: {
          select: 'workspace_id,user_id,role,status,permission_overrides,joined_at,created_at,updated_at',
          user_id: `eq.${userId}`,
          status: 'eq.active',
          order: 'joined_at.asc',
        },
      }
    );
  }

  async getActiveWorkspaces(
    authenticatedUserId: string
  ): Promise<Tables<'workspaces'>[]> {
    const memberships = await this.getActiveMemberships(authenticatedUserId);
    const workspaceIds = [...new Set(memberships.map((item) => item.workspace_id))];
    if (workspaceIds.length === 0) return [];

    return this.client.request<Tables<'workspaces'>[]>('workspaces', {
      query: {
        select: 'id,type,owner_user_id,name,status,created_at,updated_at',
        id: `in.(${workspaceIds.map((id) => requireUuid(id, 'workspace_id')).join(',')})`,
        status: 'eq.active',
        order: 'created_at.asc',
      },
    });
  }

  async getActiveBusinessActivities(
    workspaceId: string
  ): Promise<Tables<'business_activities'>[]> {
    const id = requireUuid(workspaceId, 'workspaceId');
    return this.client.request<Tables<'business_activities'>[]>(
      'business_activities',
      {
        query: {
          select: 'id,workspace_id,workspace_type,name,description,status,created_by,created_at,updated_at',
          workspace_id: `eq.${id}`,
          workspace_type: 'eq.business',
          status: 'eq.active',
          order: 'created_at.asc',
        },
      }
    );
  }

  async getFinancialAccounts(
    workspaceId: string
  ): Promise<Tables<'financial_accounts'>[]> {
    const id = requireUuid(workspaceId, 'workspaceId');
    return this.client.request<Tables<'financial_accounts'>[]>(
      'financial_accounts',
      {
        query: {
          select: 'id,workspace_id,workspace_type,activity_id,limit_owner_user_id,name,account_type,provider_code,currency,account_identifier,description,status,closed_at,closed_by,closure_reason,created_by,created_at,updated_at',
          workspace_id: `eq.${id}`,
          order: 'created_at.asc',
        },
      }
    );
  }

  async getAccountBalances(
    accountIds: string[]
  ): Promise<Tables<'account_balances'>[]> {
    const uniqueIds = [...new Set(accountIds.map((id) => requireUuid(id, 'accountId')))];
    if (uniqueIds.length === 0) return [];

    return this.client.request<Tables<'account_balances'>[]>(
      'account_balances',
      {
        query: {
          select: 'financial_account_id,workspace_id,activity_id,currency,balance',
          financial_account_id: `in.(${uniqueIds.join(',')})`,
        },
      }
    );
  }
}

/**
 * Safe composition helper for Express handlers protected by requireSupabaseAuth.
 * It fails closed when the request has no verified Supabase token.
 */
export function createSupabaseReadOnlyWorkspaceRepositoryForRequest(
  req: Pick<AuthRequest, 'supabaseAccessToken'>,
  options: SupabaseRestClientOptions = {}
): SupabaseReadOnlyWorkspaceRepository {
  return new SupabaseReadOnlyWorkspaceRepository(
    createSupabaseRestClientForRequest(req, options)
  );
}
