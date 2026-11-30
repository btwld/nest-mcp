import { createHash } from 'node:crypto';
import { AuthenticationError, JSON_RPC_INTERNAL_ERROR, McpError } from '@nest-mcp/common';
import type {
  UpstreamCaller,
  UpstreamCallerCredentialsResolver,
  UpstreamConfig,
  UpstreamCredentials,
} from './upstream.interface';

/** Default `callerPool.maxSize`: per-caller connections kept per upstream. */
export const DEFAULT_CALLER_POOL_MAX_SIZE = 100;
/** Default `callerPool.idleTimeoutMs`: how long an unused per-caller connection stays open. */
export const DEFAULT_CALLER_POOL_IDLE_TIMEOUT_MS = 300_000;

const HTTP_ONLY_OPTIONS = ['headers', 'authProvider', 'fetch', 'callerCredentials'] as const;

/** Effective limits of the per-caller connection pool of one upstream. */
export interface UpstreamCallerPoolLimits {
  maxSize: number;
  idleTimeoutMs: number;
}

/** The credentials resolved for one downstream caller on one upstream. */
export interface ResolvedUpstreamCaller {
  upstreamName: string;
  /** Identifies the caller's pooled connection, and the caller's entries in the response cache. */
  principal: string;
  /** Everything the caller's connection is authenticated with. */
  credentials: UpstreamCredentials;
  /** Digest of the credential headers; a different value means the credentials changed. */
  fingerprint: string;
}

/**
 * The credentials of a downstream caller could not be established for an
 * upstream. The message never carries details of the underlying failure, so
 * it is safe to return to the caller; the failure itself is in `cause`.
 */
export class UpstreamCredentialsError extends McpError {
  readonly upstreamName: string;

  constructor(upstreamName: string, message: string, cause?: unknown) {
    super(message, JSON_RPC_INTERNAL_ERROR, { upstream: upstreamName });
    this.name = 'UpstreamCredentialsError';
    this.upstreamName = upstreamName;
    if (cause !== undefined) this.cause = cause;
  }
}

/**
 * Reject authentication options that cannot work for the upstream's
 * transport or that hold invalid values. Called before the gateway connects.
 */
export function assertUpstreamAuthConfig(config: UpstreamConfig): void {
  if (config.transport === 'stdio') {
    const unsupported = HTTP_ONLY_OPTIONS.filter((option) => config[option] !== undefined);
    if (unsupported.length > 0) {
      const names = unsupported.map((option) => `"${option}"`).join(', ');
      throw new Error(
        `Upstream "${config.name}" uses stdio transport, which does not support ${names}; pass credentials to the process through "env"`,
      );
    }
  }

  if (config.callerCredentials !== undefined && typeof config.callerCredentials !== 'function') {
    throw new Error(`Upstream "${config.name}": "callerCredentials" must be a function`);
  }

  const { maxSize, idleTimeoutMs } = config.callerPool ?? {};
  if (maxSize !== undefined && !(Number.isInteger(maxSize) && maxSize >= 1)) {
    throw new Error(`Upstream "${config.name}": "callerPool.maxSize" must be a positive integer`);
  }
  if (idleTimeoutMs !== undefined && !(typeof idleTimeoutMs === 'number' && idleTimeoutMs >= 0)) {
    throw new Error(
      `Upstream "${config.name}": "callerPool.idleTimeoutMs" must be zero or a positive number`,
    );
  }
}

/** The pool limits of an upstream, with the defaults applied. */
export function resolveCallerPoolLimits(config?: UpstreamConfig): UpstreamCallerPoolLimits {
  return {
    maxSize: config?.callerPool?.maxSize ?? DEFAULT_CALLER_POOL_MAX_SIZE,
    idleTimeoutMs: config?.callerPool?.idleTimeoutMs ?? DEFAULT_CALLER_POOL_IDLE_TIMEOUT_MS,
  };
}

/** The principal of a caller when the resolver does not name one. */
export function defaultCallerPrincipal(caller: UpstreamCaller): string | undefined {
  const subject = caller.authInfo?.extra?.sub;
  const candidates = [caller.user?.id, subject, caller.authInfo?.clientId];
  return candidates.find(
    (candidate): candidate is string => typeof candidate === 'string' && candidate !== '',
  );
}

/**
 * Run the upstream's `callerCredentials` resolver for one caller.
 *
 * Returns `undefined` when the call belongs on the shared connection: the
 * upstream has no resolver, or the resolver returned `'shared'`. Throws when
 * the call must be refused: the resolver threw, returned nothing, or the
 * caller cannot be identified. An `McpError` thrown by the resolver is
 * rethrown unchanged; any other failure becomes an
 * {@link UpstreamCredentialsError} with a generic message.
 */
export async function resolveCallerCredentials(
  config: UpstreamConfig,
  caller: UpstreamCaller = {},
): Promise<ResolvedUpstreamCaller | undefined> {
  const resolver = config.callerCredentials;
  if (!resolver) return undefined;

  let result: Awaited<ReturnType<UpstreamCallerCredentialsResolver>>;
  try {
    result = await resolver({
      upstreamName: config.name,
      user: caller.user,
      authInfo: caller.authInfo,
      sessionId: caller.sessionId,
      request: caller.request,
    });
  } catch (error) {
    if (error instanceof McpError) throw error;
    throw new UpstreamCredentialsError(
      config.name,
      `Could not resolve credentials for upstream "${config.name}"`,
      error,
    );
  }

  if (result === 'shared') return undefined;
  if (result === null || typeof result !== 'object') {
    throw new UpstreamCredentialsError(
      config.name,
      `No credentials are available for this caller on upstream "${config.name}"`,
    );
  }

  const principal = result.principal ?? defaultCallerPrincipal(caller);
  if (typeof principal !== 'string' || principal === '') {
    throw new UpstreamCredentialsError(
      config.name,
      `The caller of upstream "${config.name}" cannot be identified; return "principal" from "callerCredentials"`,
    );
  }

  const headers = { ...(result.headers ?? {}) };
  return {
    upstreamName: config.name,
    principal,
    credentials: {
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(result.authProvider ? { authProvider: result.authProvider } : {}),
      ...(result.fetch ? { fetch: result.fetch } : {}),
    },
    fingerprint: fingerprintHeaders(headers),
  };
}

/** Whether two resolutions for the same principal authenticate with the same credentials. */
export function sameCredentials(a: ResolvedUpstreamCaller, b: ResolvedUpstreamCaller): boolean {
  return (
    a.fingerprint === b.fingerprint &&
    a.credentials.authProvider === b.credentials.authProvider &&
    a.credentials.fetch === b.credentials.fetch
  );
}

/** Stable digest of a header set (names are case-insensitive, order does not matter). */
function fingerprintHeaders(headers: Record<string, string>): string {
  const entries = Object.entries(headers)
    .map(([name, value]) => [name.toLowerCase(), value])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}

/**
 * A `callerCredentials` resolver that forwards the access token the caller
 * presented to the gateway as the bearer token of the caller's upstream
 * connection. Callers without a verified token are refused.
 *
 * This is token passthrough, which the MCP authorization specification
 * forbids: a server must not send the token it received from its client to
 * an upstream, because that token was issued for the gateway and the
 * upstream cannot tell who is really calling it. Use it only when the
 * gateway and the upstream are the same audience, so the token is as valid
 * for the upstream as for the gateway: both validate tokens from the same
 * issuer for the same resource. In every other setup obtain a token for the
 * upstream instead (for example with an OAuth token exchange) and return it
 * from your own resolver.
 */
export function callerTokenPassthrough(): UpstreamCallerCredentialsResolver {
  return ({ authInfo, upstreamName }) => {
    if (!authInfo?.token) {
      throw new AuthenticationError(
        `Upstream "${upstreamName}" requires an authenticated caller, and this request carries no access token`,
      );
    }
    return { headers: { Authorization: `Bearer ${authInfo.token}` } };
  };
}
