/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createSupabaseRestClient,
  createSupabaseRestClientForRequest,
  SupabaseRestConfigurationError,
  SupabaseRestError,
} from './supabase-rest.ts';

const config = {
  url: 'https://project.supabase.co',
  publicKey: 'sb_publishable_test_key',
};
const accessToken = 'verified-user-access-token';

describe('request-scoped Supabase REST client', () => {
  it('requires a verified user token before creating a client', () => {
    assert.throws(
      () => createSupabaseRestClient(''),
      SupabaseRestConfigurationError
    );
    assert.throws(
      () => createSupabaseRestClientForRequest({}),
      SupabaseRestConfigurationError
    );
  });

  it('fails closed when public Supabase configuration is missing', () => {
    assert.throws(
      () =>
        createSupabaseRestClient(accessToken, {
          getConfig: () => null,
        }),
      SupabaseRestConfigurationError
    );
  });

  it('sends the verified end-user JWT and public key to the Data API', async () => {
    let requestUrl = '';
    let requestInit: RequestInit | undefined;
    const client = createSupabaseRestClient(accessToken, {
      getConfig: () => config,
      fetchImpl: async (input, init) => {
        requestUrl = String(input);
        requestInit = init;
        return new Response(JSON.stringify([{ id: 'account-1' }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });

    const rows = await client.request<Array<{ id: string }>>(
      'financial_accounts',
      {
        query: {
          select: 'id,name,currency',
          workspace_id: 'eq.workspace-1',
          limit: 10,
        },
      }
    );

    assert.deepEqual(rows, [{ id: 'account-1' }]);
    assert.equal(
      requestUrl,
      'https://project.supabase.co/rest/v1/financial_accounts?select=id%2Cname%2Ccurrency&workspace_id=eq.workspace-1&limit=10'
    );
    const headers = new Headers(requestInit?.headers);
    assert.equal(headers.get('apikey'), config.publicKey);
    assert.equal(headers.get('Authorization'), `Bearer ${accessToken}`);
    assert.equal(headers.get('Accept-Profile'), 'public');
    assert.equal(headers.get('Content-Profile'), 'public');
    assert.equal(headers.get('Cache-Control'), 'no-store');
    assert.equal(requestInit?.cache, 'no-store');
    assert.equal(requestInit?.redirect, 'error');
  });

  it('prevents caller headers from replacing the verified identity', async () => {
    const captured: { headers: Headers | null } = { headers: null };
    const client = createSupabaseRestClient(accessToken, {
      getConfig: () => config,
      fetchImpl: async (_input, init) => {
        captured.headers = new Headers(init?.headers);
        return new Response('[]', { status: 200 });
      },
    });

    await client.request('workspaces', {
      headers: {
        Authorization: 'Bearer attacker-token',
        apikey: 'service_role_or_attacker_key',
      },
    });

    assert.equal(captured.headers?.get('Authorization'), `Bearer ${accessToken}`);
    assert.equal(captured.headers?.get('apikey'), config.publicKey);
  });

  it('supports RPC resources while rejecting arbitrary URLs and path traversal', async () => {
    let calls = 0;
    const client = createSupabaseRestClient(accessToken, {
      getConfig: () => config,
      fetchImpl: async () => {
        calls += 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });

    assert.deepEqual(await client.request('rpc/validate_transaction', {
      method: 'POST',
      body: { target_transaction_id: 'tx-1' },
    }), { ok: true });

    await assert.rejects(
      () => client.request('../auth/v1/user'),
      SupabaseRestConfigurationError
    );
    await assert.rejects(
      () => client.request('https://attacker.example'),
      SupabaseRestConfigurationError
    );
    assert.equal(calls, 1);
  });

  it('returns undefined for a successful no-content response', async () => {
    const client = createSupabaseRestClient(accessToken, {
      getConfig: () => config,
      fetchImpl: async () => new Response(null, { status: 204 }),
    });
    assert.equal(await client.request<void>('user_profiles', { method: 'PATCH', body: {} }), undefined);
  });

  it('surfaces only the upstream status and structured PostgREST code on failure', async () => {
    const client = createSupabaseRestClient(accessToken, {
      getConfig: () => config,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            code: '42501',
            message: 'sensitive internal detail must not be exposed',
          }),
          { status: 403 }
        ),
    });

    await assert.rejects(
      () => client.request('financial_accounts'),
      (error: unknown) => {
        assert.ok(error instanceof SupabaseRestError);
        assert.equal(error.status, 403);
        assert.equal(error.code, '42501');
        assert.equal(error.message.includes('sensitive internal detail'), false);
        return true;
      }
    );
  });
});
