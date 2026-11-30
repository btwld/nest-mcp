import { AuthenticationError, AuthorizationError, McpError } from '@nest-mcp/common';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CALLER_POOL_IDLE_TIMEOUT_MS,
  DEFAULT_CALLER_POOL_MAX_SIZE,
  UpstreamCredentialsError,
  assertUpstreamAuthConfig,
  callerKey,
  callerTokenPassthrough,
  defaultCallerPrincipal,
  resolveCallerCredentials,
  resolveCallerPoolLimits,
} from './upstream-credentials';
import type { ResolvedUpstreamCaller } from './upstream-credentials';
import type { UpstreamCaller, UpstreamConfig } from './upstream.interface';

const http = (extra: Partial<UpstreamConfig> = {}): UpstreamConfig => ({
  name: 'crm',
  transport: 'streamable-http',
  url: 'http://localhost:4001/mcp',
  ...extra,
});

const alice: UpstreamCaller = {
  user: { id: 'alice' },
  authInfo: { token: 'downstream-alice', clientId: 'app', scopes: [], extra: { sub: 'alice' } },
  sessionId: 'session-1',
  request: { headers: {} },
};

describe('assertUpstreamAuthConfig', () => {
  it('accepts an upstream without authentication options', () => {
    expect(() => assertUpstreamAuthConfig(http())).not.toThrow();
    expect(() =>
      assertUpstreamAuthConfig({ name: 'local', transport: 'stdio', command: 'node' }),
    ).not.toThrow();
  });

  it('accepts every authentication option on an HTTP upstream', () => {
    const config = http({
      headers: { Authorization: 'Bearer service' },
      authProvider: {} as never,
      fetch: vi.fn(),
      callerCredentials: () => 'shared',
      callerPool: { maxSize: 5, idleTimeoutMs: 0 },
    });

    expect(() => assertUpstreamAuthConfig(config)).not.toThrow();
    expect(() => assertUpstreamAuthConfig({ ...config, transport: 'sse' })).not.toThrow();
  });

  it.each([
    ['headers', { headers: { Authorization: 'Bearer x' } }],
    ['authProvider', { authProvider: {} as never }],
    ['fetch', { fetch: vi.fn() }],
    ['callerCredentials', { callerCredentials: () => 'shared' as const }],
  ])('rejects "%s" on a stdio upstream', (option, extra) => {
    const config: UpstreamConfig = { name: 'local', transport: 'stdio', command: 'node', ...extra };

    expect(() => assertUpstreamAuthConfig(config)).toThrow(
      `Upstream "local" uses stdio transport, which does not support "${option}"`,
    );
  });

  it('names every unsupported option of a stdio upstream', () => {
    const config: UpstreamConfig = {
      name: 'local',
      transport: 'stdio',
      command: 'node',
      headers: { a: 'b' },
      callerCredentials: () => 'shared',
    };

    expect(() => assertUpstreamAuthConfig(config)).toThrow('"headers", "callerCredentials"');
  });

  it('rejects a callerCredentials value that is not a function', () => {
    expect(() => assertUpstreamAuthConfig(http({ callerCredentials: 'shared' as never }))).toThrow(
      '"callerCredentials" must be a function',
    );
  });

  it.each([0, -1, 1.5, Number.NaN])('rejects callerPool.maxSize %s', (maxSize) => {
    expect(() => assertUpstreamAuthConfig(http({ callerPool: { maxSize } }))).toThrow(
      '"callerPool.maxSize" must be a positive integer',
    );
  });

  it.each([-1, Number.NaN, '10' as never])(
    'rejects callerPool.idleTimeoutMs %s',
    (idleTimeoutMs) => {
      expect(() => assertUpstreamAuthConfig(http({ callerPool: { idleTimeoutMs } }))).toThrow(
        '"callerPool.idleTimeoutMs" must be zero or a positive number',
      );
    },
  );

  it('accepts an infinite idle timeout', () => {
    expect(() =>
      assertUpstreamAuthConfig(http({ callerPool: { idleTimeoutMs: Number.POSITIVE_INFINITY } })),
    ).not.toThrow();
  });
});

describe('resolveCallerPoolLimits', () => {
  it('defaults to 100 connections and a five minute idle timeout', () => {
    expect(DEFAULT_CALLER_POOL_MAX_SIZE).toBe(100);
    expect(DEFAULT_CALLER_POOL_IDLE_TIMEOUT_MS).toBe(300_000);
    expect(resolveCallerPoolLimits(http())).toEqual({ maxSize: 100, idleTimeoutMs: 300_000 });
    expect(resolveCallerPoolLimits(undefined)).toEqual({ maxSize: 100, idleTimeoutMs: 300_000 });
  });

  it('uses the configured limits, each on its own', () => {
    expect(resolveCallerPoolLimits(http({ callerPool: { maxSize: 3 } }))).toEqual({
      maxSize: 3,
      idleTimeoutMs: 300_000,
    });
    expect(resolveCallerPoolLimits(http({ callerPool: { idleTimeoutMs: 0 } }))).toEqual({
      maxSize: 100,
      idleTimeoutMs: 0,
    });
  });
});

describe('defaultCallerPrincipal', () => {
  it('prefers the user id, then the token subject, then the client id', () => {
    const authInfo = { token: 't', clientId: 'app', scopes: [], extra: { sub: 'subject' } };

    expect(defaultCallerPrincipal({ user: { id: 'user' }, authInfo })).toBe('user');
    expect(defaultCallerPrincipal({ authInfo })).toBe('subject');
    expect(defaultCallerPrincipal({ authInfo: { ...authInfo, extra: {} } })).toBe('app');
  });

  it('skips empty and non-string candidates', () => {
    const authInfo = { token: 't', clientId: 'app', scopes: [], extra: { sub: 42 } };

    expect(defaultCallerPrincipal({ user: { id: '' }, authInfo })).toBe('app');
  });

  it('returns undefined for an anonymous caller', () => {
    expect(defaultCallerPrincipal({})).toBeUndefined();
  });
});

describe('resolveCallerCredentials', () => {
  it('returns undefined without calling anything when the upstream has no resolver', async () => {
    await expect(resolveCallerCredentials(http(), alice)).resolves.toBeUndefined();
  });

  it('calls the resolver with the caller and the upstream name', async () => {
    const callerCredentials = vi.fn().mockResolvedValue({ headers: { Authorization: 'Bearer a' } });

    await resolveCallerCredentials(http({ callerCredentials }), alice);

    expect(callerCredentials).toHaveBeenCalledTimes(1);
    expect(callerCredentials).toHaveBeenCalledWith({
      upstreamName: 'crm',
      user: alice.user,
      authInfo: alice.authInfo,
      sessionId: 'session-1',
      request: alice.request,
    });
  });

  it('resolves the credentials under the default principal', async () => {
    const authProvider = {} as never;
    const fetch = vi.fn();
    const callerCredentials = () => ({
      headers: { Authorization: 'Bearer upstream-alice' },
      authProvider,
      fetch,
    });

    const resolved = await resolveCallerCredentials(http({ callerCredentials }), alice);

    expect(resolved).toEqual({
      upstreamName: 'crm',
      principal: 'alice',
      credentials: { headers: { Authorization: 'Bearer upstream-alice' }, authProvider, fetch },
      fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  it('uses the principal the resolver returns', async () => {
    const callerCredentials = () => ({ principal: 'tenant-7:alice', headers: { 'x-user': 'a' } });

    const resolved = await resolveCallerCredentials(http({ callerCredentials }), alice);

    expect(resolved?.principal).toBe('tenant-7:alice');
  });

  it('identifies an anonymous caller by the returned principal', async () => {
    const callerCredentials = () => ({ principal: 'guest', headers: { 'x-api-key': 'k' } });

    const resolved = await resolveCallerCredentials(http({ callerCredentials }), {});

    expect(resolved?.principal).toBe('guest');
  });

  it('resolves for an omitted caller as for an anonymous one', async () => {
    const callerCredentials = vi.fn().mockReturnValue({ principal: 'guest' });

    const resolved = await resolveCallerCredentials(http({ callerCredentials }));

    expect(callerCredentials).toHaveBeenCalledWith({
      upstreamName: 'crm',
      user: undefined,
      authInfo: undefined,
      sessionId: undefined,
      request: undefined,
    });
    expect(resolved?.credentials).toEqual({});
  });

  it('copies the returned headers', async () => {
    const headers = { Authorization: 'Bearer one' };

    const resolved = await resolveCallerCredentials(
      http({ callerCredentials: () => ({ headers }) }),
      alice,
    );
    headers.Authorization = 'Bearer two';

    expect(resolved?.credentials.headers).toEqual({ Authorization: 'Bearer one' });
  });

  it('returns undefined when the resolver chooses the shared connection', async () => {
    await expect(
      resolveCallerCredentials(http({ callerCredentials: async () => 'shared' }), alice),
    ).resolves.toBeUndefined();
  });

  it.each([undefined, null, 'other', 42])('refuses a resolver result of %s', async (result) => {
    const callerCredentials = vi.fn().mockResolvedValue(result);

    const failure = await resolveCallerCredentials(http({ callerCredentials }), alice).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(UpstreamCredentialsError);
    expect((failure as Error).message).toBe(
      'No credentials are available for this caller on upstream "crm"',
    );
  });

  it('refuses a caller that cannot be identified', async () => {
    const callerCredentials = () => ({ headers: { Authorization: 'Bearer x' } });

    await expect(resolveCallerCredentials(http({ callerCredentials }), {})).rejects.toThrow(
      'The caller of upstream "crm" cannot be identified; return "principal" from "callerCredentials"',
    );
  });

  it('hides the failure of a resolver that throws and keeps it as the cause', async () => {
    const cause = new Error('token endpoint https://idp.internal answered 500: secret-detail');
    const callerCredentials = vi.fn().mockRejectedValue(cause);

    const failure = (await resolveCallerCredentials(http({ callerCredentials }), alice).catch(
      (error: unknown) => error,
    )) as UpstreamCredentialsError;

    expect(failure).toBeInstanceOf(UpstreamCredentialsError);
    expect(failure).toBeInstanceOf(McpError);
    expect(failure.message).toBe('Could not resolve credentials for upstream "crm"');
    expect(failure.message).not.toContain('secret-detail');
    expect(failure.upstreamName).toBe('crm');
    expect(failure.data).toEqual({ upstream: 'crm' });
    expect(failure.cause).toBe(cause);
  });

  it('hides the failure of a resolver that throws synchronously', async () => {
    const callerCredentials = () => {
      throw new Error('boom');
    };

    await expect(resolveCallerCredentials(http({ callerCredentials }), alice)).rejects.toThrow(
      'Could not resolve credentials for upstream "crm"',
    );
  });

  it('rethrows an McpError from the resolver unchanged', async () => {
    const denied = new AuthorizationError('No CRM access for this account');
    const callerCredentials = vi.fn().mockRejectedValue(denied);

    await expect(resolveCallerCredentials(http({ callerCredentials }), alice)).rejects.toBe(denied);
  });
});

describe('credential fingerprint and caller key', () => {
  const resolve = async (
    credentials: object,
    caller: UpstreamCaller = alice,
  ): Promise<ResolvedUpstreamCaller> => {
    const resolved = await resolveCallerCredentials(
      http({ callerCredentials: () => credentials }),
      caller,
    );
    if (!resolved) throw new Error('expected credentials');
    return resolved;
  };
  const fingerprint = async (credentials: object) => (await resolve(credentials)).fingerprint;

  it('treats header order and header name case as irrelevant', async () => {
    const a = await fingerprint({ headers: { Authorization: 'Bearer t', 'X-Tenant': '7' } });
    const b = await fingerprint({ headers: { 'x-tenant': '7', authorization: 'Bearer t' } });

    expect(a).toBe(b);
  });

  it('changes with a header value', async () => {
    const a = await fingerprint({ headers: { Authorization: 'Bearer old' } });
    const b = await fingerprint({ headers: { Authorization: 'Bearer new' } });

    expect(a).not.toBe(b);
  });

  it('changes with an added header', async () => {
    const a = await fingerprint({ headers: { Authorization: 'Bearer t' } });
    const b = await fingerprint({ headers: { Authorization: 'Bearer t', 'X-Tenant': '7' } });

    expect(a).not.toBe(b);
  });

  it('tells auth providers and fetch implementations apart by identity', async () => {
    const authProvider = {};
    const fetch = vi.fn();

    expect(await fingerprint({ authProvider })).toBe(await fingerprint({ authProvider }));
    expect(await fingerprint({ authProvider })).not.toBe(await fingerprint({ authProvider: {} }));
    expect(await fingerprint({ fetch })).toBe(await fingerprint({ fetch }));
    expect(await fingerprint({ fetch })).not.toBe(await fingerprint({ fetch: vi.fn() }));
    expect(await fingerprint({ authProvider })).not.toBe(await fingerprint({ fetch }));
    expect(await fingerprint({})).not.toBe(await fingerprint({ authProvider }));
  });

  it('does not contain the credentials', async () => {
    const value = await fingerprint({ headers: { Authorization: 'Bearer secret-token' } });

    expect(value).toMatch(/^[0-9a-f]{64}$/);
    expect(value).not.toContain('secret-token');
  });

  it('gives the same caller key to the same principal with the same credentials', async () => {
    const headers = { Authorization: 'Bearer t' };

    expect(callerKey(await resolve({ headers }))).toBe(callerKey(await resolve({ headers })));
  });

  it('keeps callers that share a principal but not their credentials apart', async () => {
    // Two users of one OAuth client whose tokens carry no subject.
    const sharedClient = (token: string): UpstreamCaller => ({
      authInfo: { token, clientId: 'desktop-app', scopes: [] },
    });
    const first = await resolve({ headers: { Authorization: 'Bearer one' } }, sharedClient('one'));
    const second = await resolve({ headers: { Authorization: 'Bearer two' } }, sharedClient('two'));

    expect(first.principal).toBe('desktop-app');
    expect(second.principal).toBe('desktop-app');
    expect(callerKey(first)).not.toBe(callerKey(second));
  });

  it('keeps principals with the same credentials apart', async () => {
    const headers = { Authorization: 'Bearer shared' };
    const first = await resolve({ headers, principal: 'alice' });
    const second = await resolve({ headers, principal: 'bob' });

    expect(callerKey(first)).not.toBe(callerKey(second));
  });

  it('cannot be forged through the principal', async () => {
    const headers = { Authorization: 'Bearer t' };
    const honest = await resolve({ headers, principal: 'alice' });
    const forged = await resolve({ headers, principal: `alice","${honest.fingerprint}` });

    expect(callerKey(forged)).not.toBe(callerKey(honest));
  });
});

describe('callerTokenPassthrough', () => {
  it('forwards the access token the caller presented to the gateway', async () => {
    const resolved = await resolveCallerCredentials(
      http({ callerCredentials: callerTokenPassthrough() }),
      alice,
    );

    expect(resolved?.principal).toBe('alice');
    expect(resolved?.credentials).toEqual({
      headers: { Authorization: 'Bearer downstream-alice' },
    });
  });

  it('refuses a caller without a verified access token', async () => {
    const config = http({ callerCredentials: callerTokenPassthrough() });

    const failure = await resolveCallerCredentials(config, { user: { id: 'alice' } }).catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(AuthenticationError);
    expect((failure as Error).message).toBe(
      'Upstream "crm" requires an authenticated caller, and this request carries no access token',
    );
  });
});
