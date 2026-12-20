/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createSupabaseReadOnlyWorkspaceRepositoryForRequest,
  SupabaseReadOnlyWorkspaceRepository,
  type SupabaseReadClient,
} from './supabase-readonly-workspace.repository.ts';

const userId = '123e4567-e89b-42d3-a456-426614174000';
const workspaceId = '223e4567-e89b-42d3-a456-426614174000';
const accountId = '323e4567-e89b-42d3-a456-426614174000';

function makeClient(responses: unknown[]) {
  const calls: Array<{ resource: string; request: unknown }> = [];
  const client: SupabaseReadClient = {
    async request<T>(resource: string, request?: unknown): Promise<T> {
      calls.push({ resource, request });
      return responses.shift() as T;
    },
  };
  return { client, calls };
}

describe('Supabase read-only workspace repository', () => {
  it('loads only the authenticated user profile by verified UUID', async () => {
    const profile = {
      id: userId,
      display_name: 'Utilisateur',
      avatar_path: null,
      locale: 'fr',
      timezone: 'Africa/Ouagadougou',
      created_at: '2026-12-20T00:00:00Z',
      updated_at: '2026-12-20T00:00:00Z',
    };
    const { client, calls } = makeClient([[profile]]);
    const repository = new SupabaseReadOnlyWorkspaceRepository(client);

    assert.deepEqual(await repository.getProfile(userId), profile);
    assert.equal(calls[0].resource, 'user_profiles');
    assert.deepEqual(calls[0].request, {
      query: {
        select: 'id,display_name,avatar_path,locale,timezone,created_at,updated_at',
        id: `eq.${userId}`,
        limit: 1,
      },
    });
  });

  it('resolves workspaces from active memberships, not caller-supplied roles', async () => {
    const memberships = [
      {
        workspace_id: workspaceId,
        user_id: userId,
        role: 'owner',
        status: 'active',
        permission_overrides: {},
        joined_at: '2026-12-20T00:00:00Z',
        created_at: '2026-12-20T00:00:00Z',
        updated_at: '2026-12-20T00:00:00Z',
      },
      {
        workspace_id: workspaceId,
        user_id: userId,
        role: 'owner',
        status: 'active',
        permission_overrides: {},
        joined_at: '2026-12-20T00:00:00Z',
        created_at: '2026-12-20T00:00:00Z',
        updated_at: '2026-12-20T00:00:00Z',
      },
    ];
    const workspaces = [{
      id: workspaceId,
      type: 'personal',
      owner_user_id: userId,
      name: 'Espace personnel',
      status: 'active',
      created_at: '2026-12-20T00:00:00Z',
      updated_at: '2026-12-20T00:00:00Z',
    }];
    const { client, calls } = makeClient([memberships, workspaces]);
    const repository = new SupabaseReadOnlyWorkspaceRepository(client);

    assert.deepEqual(await repository.getActiveWorkspaces(userId), workspaces);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].resource, 'workspace_members');
    assert.equal(calls[1].resource, 'workspaces');
    assert.equal(
      (calls[1].request as { query: Record<string, string> }).query.id,
      `in.(${workspaceId})`
    );
  });

  it('does not query workspaces when no active memberships are returned', async () => {
    const { client, calls } = makeClient([[]]);
    const repository = new SupabaseReadOnlyWorkspaceRepository(client);

    assert.deepEqual(await repository.getActiveWorkspaces(userId), []);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].resource, 'workspace_members');
  });

  it('uses the hosted workspace/activity/account model with RLS-scoped reads', async () => {
    const { client, calls } = makeClient([[], [], []]);
    const repository = new SupabaseReadOnlyWorkspaceRepository(client);

    await repository.getActiveBusinessActivities(workspaceId);
    await repository.getFinancialAccounts(workspaceId);
    await repository.getAccountBalances([accountId]);

    assert.deepEqual(calls.map((call) => call.resource), [
      'business_activities',
      'financial_accounts',
      'account_balances',
    ]);
    assert.equal(
      (calls[0].request as { query: Record<string, string> }).query.workspace_type,
      'eq.business'
    );
    assert.equal(
      (calls[2].request as { query: Record<string, string> }).query.financial_account_id,
      `in.(${accountId})`
    );
  });

  it('rejects malformed identifiers before making a Data API request', async () => {
    const { client, calls } = makeClient([]);
    const repository = new SupabaseReadOnlyWorkspaceRepository(client);

    await assert.rejects(() => repository.getProfile('not-a-uuid'), TypeError);
    await assert.rejects(
      () => repository.getActiveBusinessActivities('../workspaces'),
      TypeError
    );
    assert.equal(calls.length, 0);
  });

  it('short-circuits an empty balance request', async () => {
    const { client, calls } = makeClient([]);
    const repository = new SupabaseReadOnlyWorkspaceRepository(client);

    assert.deepEqual(await repository.getAccountBalances([]), []);
    assert.equal(calls.length, 0);
  });

  it('composes the repository from the verified request token for RLS-aware reads', async () => {
    let authorization = '';
    const repository = createSupabaseReadOnlyWorkspaceRepositoryForRequest(
      { supabaseAccessToken: 'verified-request-jwt' },
      {
        getConfig: () => ({
          url: 'https://project.supabase.co',
          publicKey: 'sb_publishable_test_key',
        }),
        fetchImpl: async (_input, init) => {
          authorization = new Headers(init?.headers).get('Authorization') ?? '';
          return new Response('[]', { status: 200 });
        },
      }
    );

    assert.equal(await repository.getProfile(userId), null);
    assert.equal(authorization, 'Bearer verified-request-jwt');
    assert.throws(
      () =>
        createSupabaseReadOnlyWorkspaceRepositoryForRequest(
          {},
          { getConfig: () => null }
        ),
      /session Supabase vérifiée/
    );
  });

});
