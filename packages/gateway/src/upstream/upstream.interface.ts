import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { McpAuthInfo, McpAuthenticatedUser } from '@nest-mcp/common';

export type UpstreamTransportType = 'streamable-http' | 'sse' | 'stdio';

/**
 * Credentials of one upstream connection. HTTP transports only.
 *
 * When a `callerCredentials` resolver returns them, `headers` are compared by
 * value and `authProvider` and `fetch` by identity to decide whether a pooled
 * connection can be reused: return the same objects for the same caller.
 */
export interface UpstreamCredentials {
  /** HTTP headers sent with every request of the connection, for example `Authorization`. */
  headers?: Record<string, string>;
  /** SDK OAuth client provider. The SDK obtains and refreshes the access token through it. */
  authProvider?: OAuthClientProvider;
  /** Custom `fetch` the transport uses for its HTTP requests. */
  fetch?: FetchLike;
}

/** The downstream caller a proxied call is made for. */
export interface UpstreamCaller {
  /** The authenticated user of the downstream request, when there is one. */
  user?: McpAuthenticatedUser;
  /** Verified bearer-token identity of the downstream request, when HTTP edge auth is enabled. */
  authInfo?: McpAuthInfo;
  /** Downstream MCP session the call arrived on. */
  sessionId?: string;
  /** The downstream request as the transport exposes it (for example its headers). */
  request?: unknown;
}

/** Argument of {@link UpstreamCallerCredentialsResolver}. */
export interface UpstreamCallerContext extends UpstreamCaller {
  /** Name of the upstream the call is routed to. */
  upstreamName: string;
}

/** Credentials a {@link UpstreamCallerCredentialsResolver} returns for one caller. */
export interface UpstreamCallerCredentials extends UpstreamCredentials {
  /**
   * Who the caller is on the upstream. Together with the credentials it
   * identifies the caller's pooled connection and cached results. Defaults to
   * `user.id`, then `authInfo.extra.sub`, then `authInfo.clientId`. Required
   * when the caller has none of them.
   */
  principal?: string;
}

/**
 * Resolves the credentials the gateway uses on an upstream on behalf of one
 * downstream caller. It runs for every proxied call, so cache whatever is
 * expensive to produce (an exchanged token, for example) until it expires.
 *
 * - Return credentials to use the caller's own pooled connection.
 * - Return `'shared'` to use the gateway's shared connection for this caller.
 * - Throw to refuse the call. Returning nothing refuses it too.
 */
export type UpstreamCallerCredentialsResolver = (
  caller: UpstreamCallerContext,
) => UpstreamCallerCredentials | 'shared' | Promise<UpstreamCallerCredentials | 'shared'>;

/** Limits of the per-caller connection pool of one upstream. */
export interface UpstreamCallerPoolOptions {
  /**
   * Maximum number of per-caller connections open to this upstream (default
   * 100), counting the ones that are still closing. At the limit the least
   * recently used idle connection is closed and the call waits until it is
   * gone; when every connection is in use the call is refused.
   */
  maxSize?: number;
  /**
   * Time in milliseconds an unused per-caller connection stays open (default
   * 300000). `0` closes a connection as soon as its last call finishes;
   * `Number.POSITIVE_INFINITY` keeps idle connections until `maxSize` evicts
   * them.
   */
  idleTimeoutMs?: number;
}

export interface UpstreamConfig {
  name: string;
  transport: UpstreamTransportType;
  url?: string; // required for 'sse' | 'streamable-http'
  command?: string; // required for 'stdio'
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  toolPrefix?: string;
  timeout?: number;
  enabled?: boolean;
  healthCheck?: {
    enabled?: boolean;
    intervalMs?: number;
    timeoutMs?: number;
  };
  /**
   * Automatic reconnection when the upstream connection closes, the initial
   * connection fails, or a health check fails. Disabled unless `enabled` is
   * `true`.
   */
  reconnect?: {
    enabled?: boolean;
    /** Attempts per reconnect cycle (default 5). */
    maxRetries?: number;
    /** Delay before the first attempt; doubles per attempt, capped at 30 s (default 1000). */
    delayMs?: number;
  };
  /**
   * HTTP headers the gateway sends with every request of its shared
   * connection to this upstream: the gateway's own credentials, for example
   * `{ Authorization: 'Bearer <service token>' }`. HTTP transports only.
   */
  headers?: Record<string, string>;
  /**
   * SDK OAuth client provider for the gateway's shared connection to this
   * upstream. HTTP transports only. Do not combine it with an `Authorization`
   * entry in `headers`: the header overrides the provider's access token.
   */
  authProvider?: OAuthClientProvider;
  /** Custom `fetch` for the gateway's shared connection to this upstream. HTTP transports only. */
  fetch?: FetchLike;
  /**
   * Per-caller credentials. When set, tool calls, resource reads, prompt gets
   * and completions run on a connection that carries only the credentials
   * this resolver returns for the caller; `headers`, `authProvider` and
   * `fetch` above are not applied to it. List aggregation and health checks
   * keep using the shared connection. HTTP transports only.
   */
  callerCredentials?: UpstreamCallerCredentialsResolver;
  /** Limits of the per-caller connection pool. Only used with `callerCredentials`. */
  callerPool?: UpstreamCallerPoolOptions;
}

/** Upstream list that can change at runtime. `resources` covers resource templates too. */
export type UpstreamListKind = 'tools' | 'resources' | 'prompts';

/** Emitted by `UpstreamManagerService.onUpstreamChange`. */
export interface UpstreamChangeEvent {
  upstreamName: string;
  /** Lists that may have changed (all of them after a reconnect). */
  kinds: UpstreamListKind[];
  /** `list_changed`: the upstream sent `notifications/<kind>/list_changed`; `reconnected`: the connection was re-established. */
  reason: 'list_changed' | 'reconnected';
}

export type UpstreamChangeListener = (event: UpstreamChangeEvent) => void;

export interface UpstreamStatus {
  name: string;
  connected: boolean;
  healthy: boolean;
  lastHealthCheck?: Date;
  toolCount: number;
  error?: string;
}
