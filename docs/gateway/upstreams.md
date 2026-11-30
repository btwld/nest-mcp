# Upstreams

An upstream is a remote MCP server that the gateway connects to, aggregates, and proxies. Each upstream is defined by an `UpstreamConfig` object in the `upstreams` array.

## UpstreamConfig

```typescript
import type { UpstreamConfig } from '@nest-mcp/gateway';

const upstream: UpstreamConfig = {
  name: 'weather',
  transport: 'streamable-http',
  url: 'http://localhost:4001/mcp',
  toolPrefix: 'weather',
  timeout: 30000,
  enabled: true,
  healthCheck: {
    enabled: true,
    intervalMs: 30000,
    timeoutMs: 5000,
  },
  reconnect: {
    enabled: true,
    maxRetries: 3,
    delayMs: 1000,
  },
};
```

### Properties

| Property | Type | Required | Default | Description |
|----------|------|----------|---------|-------------|
| `name` | `string` | Yes | -- | Unique identifier for this upstream. Used as the default tool prefix if `toolPrefix` is not set. |
| `transport` | `'streamable-http' \| 'sse' \| 'stdio'` | Yes | -- | Transport protocol to use when connecting to this upstream. |
| `url` | `string` | For HTTP/SSE | -- | URL of the upstream server. Required when transport is `streamable-http` or `sse`. |
| `command` | `string` | For STDIO | -- | Command to spawn. Required when transport is `stdio`. |
| `args` | `string[]` | No | -- | Arguments passed to the spawned command (STDIO only). |
| `env` | `Record<string, string>` | No | -- | Environment variables for the spawned process (STDIO only). |
| `cwd` | `string` | No | -- | Working directory for the spawned process (STDIO only). |
| `toolPrefix` | `string` | No | `name` | Prefix added to tool and prompt names from this upstream. Falls back to `name` if not set. |
| `timeout` | `number` | No | `60000` (SDK default) | Timeout in milliseconds for upstream requests (tool calls, resource reads, prompt gets, completions). See [Timeouts, cancellation and progress](#timeouts-cancellation-and-progress). |
| `enabled` | `boolean` | No | `true` | Set to `false` to skip this upstream during connection and health checks. |
| `healthCheck` | object | No | See below | Health check configuration. |
| `reconnect` | object | No | See below | Reconnection configuration. See [Reconnection](#reconnection). |
| `headers` | `Record<string, string>` | No | -- | HTTP headers the gateway sends on its shared connection to this upstream. See [Static credentials](#static-credentials). HTTP transports only. |
| `authProvider` | `OAuthClientProvider` | No | -- | MCP SDK OAuth client provider for the shared connection. HTTP transports only. |
| `fetch` | `FetchLike` | No | -- | Custom `fetch` for the shared connection. HTTP transports only. |
| `callerCredentials` | function | No | -- | Resolves the credentials to use on this upstream for each downstream caller. See [Per-caller credentials](#per-caller-credentials). HTTP transports only. |
| `callerPool` | object | No | See below | Limits of the per-caller connection pool. See [Connection pool](#connection-pool). |

### Health check options

| Property | Type | Default | Description |
|----------|------|---------|-------------|
| `enabled` | `boolean` | `true` | Enable periodic health checks for this upstream. Disabled upstreams skip health checks regardless. |
| `intervalMs` | `number` | `30000` | Interval in milliseconds between health check pings. |
| `timeoutMs` | `number` | `5000` | Timeout in milliseconds for each health check ping. |

### Reconnect options

| Property | Type | Default | Description |
|----------|------|---------|-------------|
| `enabled` | `boolean` | `false` | Enable automatic reconnection. |
| `maxRetries` | `number` | `5` | Maximum number of attempts per reconnect cycle. |
| `delayMs` | `number` | `1000` | Delay in milliseconds before the first attempt. The delay doubles with each attempt, capped at 30 seconds. |

## Authentication

The gateway authenticates to an upstream at two levels:

- **Static credentials** are the gateway's own identity. They authenticate the one shared connection the gateway opens to each upstream at startup.
- **Per-caller credentials** are resolved for each downstream caller. Calls made on behalf of a caller run on a connection that carries that caller's credentials, so the upstream sees who is really calling.

Both levels apply to the `streamable-http` and `sse` transports. A `stdio` upstream is a child process with no HTTP layer: pass its credentials through `env`. Setting `headers`, `authProvider`, `fetch` or `callerCredentials` on a `stdio` upstream is a configuration error, and the upstream stays disconnected with that error in its status.

Without any of these options the gateway connects to upstreams exactly as before.

### Static credentials

```typescript
import { McpGatewayModule } from '@nest-mcp/gateway';

McpGatewayModule.forRoot({
  server: { name: 'my-gateway', version: '1.0.0' },
  upstreams: [
    {
      name: 'crm',
      transport: 'streamable-http',
      url: 'https://crm.internal/mcp',
      headers: { Authorization: `Bearer ${process.env.CRM_SERVICE_TOKEN}` },
    },
  ],
});
```

| Option | Description |
|--------|-------------|
| `headers` | Sent with every HTTP request of the shared connection: a service token, an API key, a tenant header. |
| `authProvider` | An `OAuthClientProvider` from `@modelcontextprotocol/sdk/client/auth.js`. The SDK obtains, attaches and refreshes the access token through it. Do not combine it with an `Authorization` entry in `headers`: the header overrides the provider's token. |
| `fetch` | The `fetch` implementation the transport uses, for example to add mutual TLS or to sign requests. |

The shared connection aggregates the tool, resource and prompt lists, answers health checks and proxies tasks. It is also the connection every call uses when the upstream has no `callerCredentials`. In that case all downstream callers reach the upstream with the gateway's identity.

### Per-caller credentials

Set `callerCredentials` to give each downstream caller their own identity on the upstream. The resolver receives the caller and returns the credentials for that caller's connection:

```typescript
import { AuthorizationError, McpGatewayModule } from '@nest-mcp/gateway';

McpGatewayModule.forRootAsync({
  imports: [TokenExchangeModule],
  server: { transport: 'streamable-http' },
  inject: [TokenExchangeService],
  useFactory: (tokens: TokenExchangeService) => ({
    server: { name: 'my-gateway', version: '1.0.0' },
    upstreams: [
      {
        name: 'crm',
        transport: 'streamable-http',
        url: 'https://crm.internal/mcp',
        // The gateway's own identity: lists and health checks.
        headers: { Authorization: `Bearer ${process.env.CRM_SERVICE_TOKEN}` },
        // The caller's identity: everything done on their behalf.
        callerCredentials: async ({ authInfo, upstreamName }) => {
          if (!authInfo) throw new AuthorizationError(`Sign in to use ${upstreamName}`);
          // Returns a token issued for the CRM, cached until it expires.
          const token = await tokens.exchange(authInfo.token, 'https://crm.internal/mcp');
          return { headers: { Authorization: `Bearer ${token}` } };
        },
      },
    ],
  }),
});
```

The resolver is called with:

| Property | Description |
|----------|-------------|
| `upstreamName` | Name of the upstream the call is routed to. |
| `user` | The authenticated user of the downstream request (`McpExecutionContext.user`), when there is one. |
| `authInfo` | The verified bearer-token identity of the downstream request (`McpExecutionContext.authInfo`), when HTTP edge auth is enabled on the gateway. |
| `sessionId` | The downstream MCP session the call arrived on. |
| `request` | The downstream request as the transport exposes it, for example its headers. |

and returns one of:

| Result | Effect |
|--------|--------|
| `{ headers?, authProvider?, fetch?, principal? }` | The call runs on the caller's own connection, opened with exactly these credentials. |
| `'shared'` | The call runs on the gateway's shared connection, with the gateway's identity. Return it only for callers that are meant to act as the gateway. |
| a thrown error | The call is refused and nothing is sent to the upstream. |

Rules worth knowing:

- **The resolver decides, and it fails closed.** Returning nothing (`undefined`, `null`) refuses the call just like throwing. A caller never falls back to the gateway's identity unless the resolver returns `'shared'`.
- **A caller's connection carries only what the resolver returned.** The upstream's static `headers`, `authProvider` and `fetch` are not applied to it. Return everything the connection needs, including non-credential headers.
- **The resolver runs for every proxied call**, so keep it fast. Cache whatever is expensive to produce, such as an exchanged token, until it expires.
- **`principal` identifies the caller.** It defaults to `user.id`, then `authInfo.extra.sub`, then `authInfo.clientId`. If the caller has none of them (an anonymous request you identify by a header, for example), return `principal` yourself, or the call is refused.
- **A caller is a principal with a set of credentials.** Connections and cached results are only ever reused for the same principal *and* the same credentials, so two callers that end up with the same principal (several users behind one OAuth client whose tokens carry no subject, for example) are still kept apart as long as their credentials differ.
- **Return stable `authProvider` and `fetch` objects.** Headers are compared by value, but `authProvider` and `fetch` are compared by identity. Keep one instance per caller and return it again: a new object on every call opens a new connection on every call.
- **Errors.** Throw an `McpError` (for example `AuthorizationError`) to send your own message to the caller. Any other error is logged by the gateway and reported to the caller as `Could not resolve credentials for upstream "<name>"`, without the original message.

A refused tool call returns an `isError` result with the message. A refused resource read or prompt get fails with the error. A refused completion returns no values.

#### Which connection a request uses

| Request | Connection |
|---------|------------|
| `tools/call`, `resources/read` (resources and templates), `prompts/get`, `completion/complete` | The caller's connection when the upstream has `callerCredentials`, the shared connection otherwise. |
| `tools/list`, `resources/list`, `resources/templates/list`, `prompts/list` aggregation | Shared connection. |
| Health checks, reconnection | Shared connection. |
| Task proxying (`tasks/list`, `tasks/get`, `tasks/cancel`, `tasks/result`) | Shared connection. |

Because the catalog comes from the shared connection, the gateway's own credentials must be allowed to connect and list. Every downstream caller sees the same catalog, whatever their upstream permissions are. A call the caller is not allowed to make is refused by the upstream when it is made.

Sampling and elicitation requests that an upstream sends during a tool call on a caller's connection are forwarded to that caller only. The response cache keeps results obtained with a caller's credentials apart per principal and credentials (see [Caching](./caching.md)).

#### Connection pool

The credentials of an MCP connection are fixed when it is opened, so the gateway keeps one connection per upstream, principal and set of credentials in a pool:

- Connections are opened on a caller's first call, never at startup, and reused by that principal's later calls and other sessions.
- When the resolver returns different credentials for a principal (a rotated token, for example), a new connection is opened for them. The connection with the previous credentials is no longer used and closes once it has been idle for `idleTimeoutMs`, or earlier if the pool needs the room.
- A connection that fails at the connection level (the upstream answers with an HTTP error such as `401`, the network fails, the connection closes) is closed, and the next call opens a new one with freshly resolved credentials.
- After the upstream [reconnects](#reconnection), the pooled connections for it are dropped and reopened on demand.
- All pooled connections are closed when the upstream is disconnected and when the application shuts down.
- Closing a pooled connection ends its session on the upstream (the Streamable HTTP `DELETE` request), so evicted connections do not leave sessions behind. This is best effort: the gateway waits up to two seconds for the upstream and closes the connection either way.

```typescript
{
  name: 'crm',
  transport: 'streamable-http',
  url: 'https://crm.internal/mcp',
  callerCredentials: resolveCrmCredentials,
  callerPool: { maxSize: 200, idleTimeoutMs: 60_000 },
}
```

| Property | Type | Default | Description |
|----------|------|---------|-------------|
| `maxSize` | `number` | `100` | Maximum number of per-caller connections open to this upstream at any time. At the limit, the least recently used connection with no call in flight is closed to make room, and the new caller's call waits until that connection is gone: a connection counts towards the limit until it has finished closing. If every connection has a call in flight, the new caller's call is refused with an error that names the limit. |
| `idleTimeoutMs` | `number` | `300000` | Time a connection may stay unused before it is closed. `0` closes a connection as soon as its last call finishes. `Number.POSITIVE_INFINITY` keeps idle connections until `maxSize` evicts them. |

The limits are per upstream. Each pooled connection is one MCP session on the upstream, so size `maxSize` for the number of callers you expect to be active within `idleTimeoutMs`. `UpstreamManagerService.getCallerConnectionCount(name)` reports the number currently open.

A connection's handshake is bounded by the upstream's `timeout` when it is set.

### Token passthrough

The gateway never forwards the access token it received from a downstream caller on its own. The [MCP authorization specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization) forbids it: a server must not pass the token it received from its client through to an upstream. That token was issued for the gateway. An upstream that accepts it cannot tell which service is calling, loses its own audit trail and rate limits, and can be reached by anyone holding a token meant for a different service.

The correct setup is a `callerCredentials` resolver that obtains a token **issued for the upstream**, typically with an OAuth token exchange ([RFC 8693](https://datatracker.ietf.org/doc/html/rfc8693)) at your authorization server, as in the example above.

Passthrough is acceptable in one case only: **the gateway and the upstream are the same audience**. Both validate tokens from the same issuer for the same resource, so the caller's token is as valid for the upstream as it is for the gateway (a gateway that fronts services of a single deployment under one audience, for example). For that case there is an explicit opt-in:

```typescript
import { callerTokenPassthrough } from '@nest-mcp/gateway';

{
  name: 'reports',
  transport: 'streamable-http',
  url: 'https://reports.internal/mcp',
  callerCredentials: callerTokenPassthrough(),
}
```

`callerTokenPassthrough()` sends `authInfo.token` as the bearer token of the caller's connection and refuses callers that have no verified token. It requires HTTP edge auth on the gateway. Do not use it to reach an upstream with a different audience, a third-party API, or anything that would accept the token without it having been issued for that service.

## Timeouts, cancellation and progress

- **Timeout.** `timeout` is passed to the MCP SDK as the request timeout of each upstream request. When it elapses, the SDK sends `notifications/cancelled` to the upstream and the call fails: a tool call returns an `isError` result (`request timed out after <timeout>ms`), and a resource read or prompt get fails with a `-32603` error. Without `timeout`, the SDK default of 60 seconds applies; set a larger value for long-running upstream tools.
- **Cancellation.** When the downstream client cancels a request, the gateway aborts the matching upstream request, and the upstream receives `notifications/cancelled`.
- **Progress.** The gateway asks upstreams for progress on proxied tool calls and relays every upstream `notifications/progress` to the downstream client, as long as the downstream request carried a progress token. Each progress notification resets the upstream timeout, so `timeout` bounds the time between progress updates, not the total duration of a tool call that keeps reporting progress.

## Reconnection

With `reconnect.enabled: true`, the gateway re-establishes the connection to an upstream when:

- the upstream connection closes (for example a STDIO upstream process exits),
- the initial connection at startup fails, or
- a health check fails (useful for HTTP upstreams, where a server restart does not close the client transport).

While reconnecting, the upstream is reported as disconnected and unhealthy, and calls routed to it fail fast with an "unhealthy" error. Each attempt uses a fresh MCP client and transport. Attempts are spaced by `delayMs`, doubling each time (capped at 30 seconds), up to `maxRetries` attempts. If every attempt fails, the upstream stays unhealthy; the next failed health check starts a new cycle.

After a successful reconnect the gateway re-aggregates all of the upstream's lists, because the restarted upstream may expose a different catalog (see below).

Without `reconnect.enabled`, a closed upstream stays disconnected and unhealthy until the application restarts.

## Runtime list changes

The gateway re-aggregates an upstream's tools, resources and resource templates, or prompts when that upstream sends `notifications/tools/list_changed`, `notifications/resources/list_changed` or `notifications/prompts/list_changed`, and re-aggregates all of them after a reconnect. It then reconciles its registry for that upstream only:

- items the upstream no longer lists are unregistered,
- new items are registered,
- items whose definition changed are re-registered with the new definition,

and sends the matching `notifications/<list>/list_changed` to downstream sessions so clients re-fetch the list. If the upstream cannot be listed at that moment, the gateway keeps its previous items.

Known limitations of the current server transports:

- Downstream sessions that connected before an item changed keep their original handler registration for that item. Calls still reach the current definition (the gateway resolves them by name), and `tools/list` / `prompts/list` / `resources/list` show the current definitions, but such a session keeps validating `prompts/get` arguments against the prompt's argument list as it was when the session connected.
- An item that is removed and later re-added under the same name may stay unavailable for calls in sessions that connected while it was registered the first time, until those sessions reconnect.
- The broadcast `list_changed` notifications reach Streamable HTTP and SSE sessions. STDIO sessions are notified when new items are added, but not when items are removed or changed.

## Transport types

### Streamable HTTP

Connects to an upstream MCP server over HTTP using the Streamable HTTP transport from the MCP SDK.

```typescript
{
  name: 'api-server',
  transport: 'streamable-http',
  url: 'http://localhost:4001/mcp',
}
```

### SSE (Server-Sent Events)

Connects using the legacy SSE transport.

```typescript
{
  name: 'legacy-server',
  transport: 'sse',
  url: 'http://localhost:4002/sse',
}
```

### STDIO

Spawns a child process and communicates over stdin/stdout.

```typescript
{
  name: 'local-tool',
  transport: 'stdio',
  command: 'node',
  args: ['./mcp-server.js'],
  env: { NODE_ENV: 'production' },
  cwd: '/opt/tools',
}
```

## UpstreamManagerService

The `UpstreamManagerService` manages the lifecycle of upstream connections. It is injected by the gateway module and can also be injected in your own services.

```typescript
import { Injectable } from '@nestjs/common';
import { UpstreamManagerService } from '@nest-mcp/gateway';

@Injectable()
export class MyService {
  constructor(private readonly upstreamManager: UpstreamManagerService) {}

  checkStatus() {
    const statuses = this.upstreamManager.getAllStatuses();
    for (const status of statuses) {
      console.log(`${status.name}: connected=${status.connected}, healthy=${status.healthy}`);
    }
  }
}
```

### Key methods

| Method | Description |
|--------|-------------|
| `connectAll(configs, roots?)` | Connect to all enabled upstreams. Optionally advertise `roots` during the handshake. |
| `connect(config, roots?)` | Connect to a single upstream. |
| `disconnect(name)` | Disconnect and remove an upstream. |
| `disconnectAll()` | Disconnect all upstreams. |
| `getClient(name)` | Get the raw MCP SDK `Client` of the shared connection to an upstream. |
| `isConnected(name)` | Check if an upstream is connected. |
| `isHealthy(name)` | Check if an upstream is healthy. |
| `setHealthy(name, healthy, error?)` | Manually override the health status of an upstream. |
| `getStatus(name)` | Get the `UpstreamStatus` for a specific upstream. |
| `getAllStatuses()` | Get statuses for all upstreams. |
| `getAllNames()` | Get the names of all connected upstreams. |
| `getConfig(name)` | Get the `UpstreamConfig` for an upstream. |
| `reconnect(name)` | Start (or join) a reconnect cycle. Resolves to `true` once the upstream is connected again. |
| `resolveCaller(name, caller?)` | Run the upstream's `callerCredentials` resolver for a caller. Resolves to `undefined` when the call belongs on the shared connection; rejects when the call must be refused. |
| `acquireCallerClient(resolved)` | Check out the pooled connection for resolved caller credentials. Returns a lease `{ client, release() }`; call `release()` when the call is done. |
| `getCallerConnectionCount(name)` | Number of per-caller connections currently open to an upstream. |
| `bindCallerForwarders(client, forwarders)` | Route sampling and elicitation requests arriving on a per-caller connection to the given callbacks. Returns the function that stops the forwarding. |
| `isReconnecting(name)` | Whether a reconnect cycle is in progress. |
| `onUpstreamChange(listener)` | Subscribe to `UpstreamChangeEvent`s (`{ upstreamName, kinds, reason: 'list_changed' \| 'reconnected' }`). Returns an unsubscribe function. |

### UpstreamStatus

```typescript
interface UpstreamStatus {
  name: string;
  connected: boolean;
  healthy: boolean;
  lastHealthCheck?: Date;
  toolCount: number;
  error?: string;
}
```

## See Also

- [Health](./health.md) -- health check details
- [Routing](./routing.md) -- how `toolPrefix` affects tool names
- [Module](./module.md) -- full module option reference
