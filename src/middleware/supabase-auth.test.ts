/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { NextFunction, Response } from 'express';
import type { AuthRequest } from './auth.ts';
import { createRequireSupabaseAuth } from './supabase-auth.ts';

function makeRequest(authorization?: string): AuthRequest {
  return {
    headers: authorization ? { authorization } : {},
  } as AuthRequest;
}

function makeResponse() {
  const state: { statusCode: number; body: unknown } = {
    statusCode: 200,
    body: null,
  };
  const response = {
    status(code: number) {
      state.statusCode = code;
      return response;
    },
    json(body: unknown) {
      state.body = body;
      return response;
    },
  } as unknown as Response;
  return { response, state };
}

const validUser = {
  id: '123e4567-e89b-42d3-a456-426614174000',
  email: 'test@example.com',
  user_metadata: { full_name: 'Test User', role: 'owner' },
};

const config = {
  url: 'https://project.supabase.co',
  publicKey: 'public-project-key',
};

describe('Supabase Auth Express adapter', () => {
  it('rejects a missing bearer token before contacting Supabase', async () => {
    let fetchCalls = 0;
    const middleware = createRequireSupabaseAuth({
      getConfig: () => config,
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error('must not be called');
      },
    });
    const { response, state } = makeResponse();
    let nextCalls = 0;

    await middleware(makeRequest(), response, (() => { nextCalls += 1; }) as NextFunction);

    assert.equal(state.statusCode, 401);
    assert.equal(fetchCalls, 0);
    assert.equal(nextCalls, 0);
  });

  it('fails closed when Supabase server configuration is missing', async () => {
    const middleware = createRequireSupabaseAuth({ getConfig: () => null });
    const { response, state } = makeResponse();

    await middleware(makeRequest('Bearer valid-token'), response, (() => {}) as NextFunction);

    assert.equal(state.statusCode, 503);
  });

  it('verifies the access token with Supabase Auth and normalizes the identity', async () => {
    let requestUrl = '';
    let requestHeaders: HeadersInit | undefined;
    let requestCache: RequestCache | undefined;
    const middleware = createRequireSupabaseAuth({
      getConfig: () => ({ ...config, url: `${config.url}/` }),
      fetchImpl: async (input, init) => {
        requestUrl = String(input);
        requestHeaders = init?.headers;
        requestCache = init?.cache;
        return new Response(JSON.stringify(validUser), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const req = makeRequest('Bearer verified-access-token');
    const { response, state } = makeResponse();
    let nextCalls = 0;

    await middleware(req, response, (() => { nextCalls += 1; }) as NextFunction);

    assert.equal(state.statusCode, 200);
    assert.equal(nextCalls, 1);
    assert.equal(requestUrl, 'https://project.supabase.co/auth/v1/user');
    assert.deepEqual(requestHeaders, {
      apikey: config.publicKey,
      Authorization: 'Bearer verified-access-token',
      Accept: 'application/json',
    });
    assert.equal(requestCache, 'no-store');
    assert.deepEqual(req.user, {
      id: validUser.id,
      uid: validUser.id,
      email: validUser.email,
      name: 'Test User',
    });
    assert.equal('role' in (req.user as unknown as Record<string, unknown>), false);
    assert.equal(req.supabaseAccessToken, 'verified-access-token');
  });

  it('rejects invalid or expired tokens', async () => {
    const middleware = createRequireSupabaseAuth({
      getConfig: () => config,
      fetchImpl: async () => new Response('{}', { status: 401 }),
    });
    const { response, state } = makeResponse();

    await middleware(makeRequest('Bearer expired-token'), response, (() => {}) as NextFunction);

    assert.equal(state.statusCode, 401);
  });

  it('rejects a successful upstream response without a valid UUID identity', async () => {
    const middleware = createRequireSupabaseAuth({
      getConfig: () => config,
      fetchImpl: async () =>
        new Response(JSON.stringify({ id: 'not-a-uuid', email: 'a@example.com' }), {
          status: 200,
        }),
    });
    const req = makeRequest('Bearer token');
    const { response, state } = makeResponse();

    await middleware(req, response, (() => {}) as NextFunction);

    assert.equal(state.statusCode, 401);
    assert.equal(req.user, undefined);
  });

  it('does not invent an email when the verified identity has none', async () => {
    const middleware = createRequireSupabaseAuth({
      getConfig: () => config,
      fetchImpl: async () =>
        new Response(JSON.stringify({ id: validUser.id, user_metadata: {} }), {
          status: 200,
        }),
    });
    const req = makeRequest('Bearer token');
    const { response } = makeResponse();

    await middleware(req, response, (() => {}) as NextFunction);

    assert.equal(req.user?.id, validUser.id);
    assert.equal(req.user?.email, null);
  });

  it('does not trust role or workspace claims from user metadata', async () => {
    const middleware = createRequireSupabaseAuth({
      getConfig: () => config,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            ...validUser,
            user_metadata: {
              role: 'owner',
              workspace_id: 'attacker-selected-workspace',
              full_name: 'Display Name',
            },
          }),
          { status: 200 }
        ),
    });
    const req = makeRequest('Bearer token');
    const { response } = makeResponse();

    await middleware(req, response, (() => {}) as NextFunction);

    assert.deepEqual(req.user, {
      id: validUser.id,
      uid: validUser.id,
      email: validUser.email,
      name: 'Display Name',
    });
  });

  it('returns a service error on upstream/network failures', async () => {
    const middleware = createRequireSupabaseAuth({
      getConfig: () => config,
      fetchImpl: async () => {
        throw new Error('network failure');
      },
    });
    const { response, state } = makeResponse();

    await middleware(makeRequest('Bearer token'), response, (() => {}) as NextFunction);

    assert.equal(state.statusCode, 503);
  });

  it('rejects oversized bearer tokens before making an upstream request', async () => {
    let fetchCalls = 0;
    const middleware = createRequireSupabaseAuth({
      getConfig: () => config,
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response('{}', { status: 200 });
      },
    });
    const { response, state } = makeResponse();

    await middleware(
      makeRequest(`Bearer ${'x'.repeat(16_385)}`),
      response,
      (() => {}) as NextFunction
    );

    assert.equal(state.statusCode, 401);
    assert.equal(fetchCalls, 0);
  });

  it('returns 503 for non-auth upstream failures', async () => {
    const middleware = createRequireSupabaseAuth({
      getConfig: () => config,
      fetchImpl: async () => new Response('{}', { status: 500 }),
    });
    const { response, state } = makeResponse();

    await middleware(makeRequest('Bearer token'), response, (() => {}) as NextFunction);

    assert.equal(state.statusCode, 503);
  });
});
