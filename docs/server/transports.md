# Transports

The server supports three MCP transport types: **Streamable HTTP**, **SSE** (Server-Sent Events), and **STDIO**. You can enable one or multiple transports simultaneously.

## Streamable HTTP

The recommended transport for HTTP-based MCP servers. Uses a single endpoint for POST (JSON-RPC requests), GET (SSE streaming), and DELETE (session termination).

```typescript
import { McpModule } from '@nest-mcp/server';
import { McpTransportType } from '@nest-mcp/common';

McpModule.forRoot({
  name: 'my-server',
  version: '1.0.0',
  transport: McpTransportType.STREAMABLE_HTTP,
  transportOptions: {
    streamableHttp: {
      endpoint: '/mcp',   // default: '/mcp'
      stateless: false,     // default: false
    },
  },
});
```

### Configuration

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `endpoint` | `string` | `'/mcp'` | HTTP path for the MCP endpoint |
| `stateless` | `boolean` | `false` | Stateless mode (no session tracking) |
| `sessionIdGenerator` | `() => string` | `randomUUID` | Custom session-ID generator (ignored when `stateless`) |
| `enableJsonResponse` | `boolean` | `false` | Respond with plain JSON instead of SSE streams |
| `eventStore` | `McpEventStore` | — | Event store enabling resumability (reconnect + replay via `Last-Event-ID`) |
| `onsessioninitialized` | `(sessionId) => void \| Promise<void>` | — | Callback when a new session is initialized |
| `onsessionclosed` | `(sessionId) => void \| Promise<void>` | — | Callback when a session is closed |
| `retryInterval` | `number` | — | `retry:` interval (ms) advertised on SSE streams |
| `allowedHosts` | `string[]` | — | Hostnames accepted by DNS-rebinding protection |
| `allowedOrigins` | `string[]` | — | Origins accepted by DNS-rebinding protection |
| `enableDnsRebindingProtection` | `boolean` | `false` | Enable the SDK transport's DNS-rebinding protection |
| `oauth` | `object` | — | Bearer-token gate for the endpoint (see below) |
| `controllerGuards` | `unknown[]` | — | NestJS guards applied to the generated controller |
| `controllerDecorators` | `ClassDecorator[]` | — | Class decorators applied to the generated controller |

### OAuth Bearer Gate

Setting `oauth.enabled: true` applies `McpBearerGuard` to the generated
controller — a bearer-token check performed before any JSON-RPC processing.
The gate is **inactive unless `enabled` is true**, so existing deployments are
unaffected. The same gate is available for the SSE transport via
`transportOptions.sse.oauth.enabled`.

```typescript
transportOptions: {
  streamableHttp: {
    oauth: {
      enabled: true,
      bindSessionToUser: true,        // default true
      scopeChallenge: true,           // default: on unless global `guards` are configured
    },
  },
},
```

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | `boolean` | — | Activates the gate |
| `bindSessionToUser` | `boolean` | `true` | Bind each session to the principal that initialized it |
| `scopeChallenge` | `boolean` | on, unless global `guards` are set | Answer a `tools/call` that lacks the tool's `@Scopes` with `403` and an `insufficient_scope` challenge (see below) |

Everything else — the verifier, the advertised metadata, optional-auth mode
(`required: false`), and required scopes — is configured on
`McpAuthModule.forRoot(...)`; see [auth.md](./auth.md).

**401 discovery flow.** When a request has no valid token, the server
responds `401` with an SDK-compatible `WWW-Authenticate` challenge:

```
WWW-Authenticate: Bearer error="invalid_token", error_description="Missing Authorization header", resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"
```

MCP clients follow `resource_metadata` to the RFC 9728 protected-resource
document, discover the authorization server from `authorization_servers`,
fetch its RFC 8414 metadata, run the OAuth flow, and retry with a Bearer
token. The `resource_metadata` URL is derived from the `resource` configured
on `McpAuthModule` (path-insertion form), so scheme and host never depend on
request headers.

**Session binding.** With `bindSessionToUser` (default when oauth is
enabled), the principal (`clientId` + `sub`) that initializes a stateful
session is recorded, and every subsequent request for that `mcp-session-id`
must present a token for the same principal — otherwise the server responds
`403`. Binding only applies when `oauth.enabled` is true, so existing
stateful servers never start rejecting requests; set
`bindSessionToUser: false` to opt out. The verified identity is surfaced to
handlers and guards as `ctx.authInfo`.

**Scope step-up.** When a `tools/call` targets a tool whose `@Scopes` the
token does not carry, the server answers at the HTTP level so the client can
re-authorize with the missing scopes and retry:

```
HTTP/1.1 403 Forbidden
WWW-Authenticate: Bearer error="insufficient_scope", error_description="Tool 'write-note' requires scopes: notes:write", scope="notes:write", resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"
```

`scope` lists the endpoint-wide `requiredScopes` plus the tool's scopes. The
check uses the scopes of the verified token, so it is on by default only when
no global `guards` are configured — a guard may assign the caller scopes that
differ from the token's. Set `scopeChallenge` explicitly to override. When it
is off (and for calls it does not cover, such as roles or custom guards) a
missing permission is reported in-band as a tool error. To inspect the
request before the response starts, a body that no upstream parser has parsed
is read by the transport (up to 4 MiB) when at least one tool declares scopes.

### DNS-Rebinding Protection

`allowedHosts`, `allowedOrigins`, and `enableDnsRebindingProtection` validate
the `Host`/`Origin` headers of every request when protection is enabled, and
answer `403` otherwise:

```typescript
transportOptions: {
  streamableHttp: {
    enableDnsRebindingProtection: true,
    allowedHosts: ['api.example.com'],
    allowedOrigins: ['https://app.example.com'],
  },
},
```

Protection is **off by default**, because browser-based clients served from
another origin (including local inspector tools) would otherwise be rejected.
Turn it on for any server a browser can reach:

- `allowedHosts` is compared with the exact `Host` header, port included
  (`localhost:3000`, not `localhost`).
- A request without an `Origin` header (non-browser clients) is accepted;
  one with an `Origin` must match `allowedOrigins`.
- Servers meant for local use should also listen on the loopback interface
  only: `app.listen(3000, '127.0.0.1')`.

The same three options exist on the SSE transport, where they cover both the
event stream and the message endpoint.

### Controller Guards and Decorators

`controllerGuards` and `controllerDecorators` are applied to the generated
NestJS controller — useful to plug in existing HTTP guards (e.g. an
organization-wide `AuthGuard`) or decorators like Swagger's `@ApiTags`:

```typescript
transportOptions: {
  streamableHttp: {
    controllerGuards: [MyHttpAuthGuard],
    controllerDecorators: [ApiTags('mcp')],
  },
},
```

> **`forRootAsync` note:** the controller class is created when the module is
> *defined*, before the async factory runs. Controller-shape configuration —
> `endpoint`, `oauth.enabled`, `controllerGuards`, `controllerDecorators` —
> must therefore be provided statically on the `forRootAsync` options object
> (`transportOptions`), while all runtime options resolved by `useFactory`
> flow through `MCP_OPTIONS`. A mismatch between the static and resolved
> `oauth.enabled` values fails the bootstrap with an error — the gate cannot
> be toggled from the factory result.

### Resumability

Provide an `eventStore` to let clients resume an interrupted SSE stream: the
SDK assigns event IDs, and on reconnect (with `Last-Event-ID`) replays missed
messages through `replayEventsAfter`. Any object matching the `McpEventStore`
interface (structural mirror of the SDK `EventStore`) works.

### Endpoints

The controller created by `createStreamableHttpController` registers three routes at the configured endpoint:

- **POST** `{endpoint}` -- Handle JSON-RPC requests. New sessions are created automatically.
- **GET** `{endpoint}` -- Open an SSE stream for server-initiated messages (stateful mode only).
- **DELETE** `{endpoint}` -- Close and clean up a session. Requires `mcp-session-id` header.

### Stateful vs Stateless

In **stateful** mode (default), each client gets a session identified by a `mcp-session-id` header. Sessions track state across requests.

In **stateless** mode, each POST request creates a temporary transport that is discarded after the response. GET and DELETE requests return `405 Method Not Allowed` with an `Allow: POST` header.

### Session Errors and Termination

In stateful mode the endpoint answers session problems with the status codes clients rely on, each with a JSON-RPC error body:

| Situation | Status |
|-----------|--------|
| Request for an unknown, expired or terminated `Mcp-Session-Id` | `404` — the client should start a new session with `initialize` |
| `GET` or `DELETE` without an `Mcp-Session-Id` header | `400` |
| Session owned by another principal (OAuth session binding) | `403` |
| New session while `session.maxConcurrent` is reached | `503` with `Retry-After` |

A client ends its session with `DELETE`. The request is handled by the SDK transport, which invokes `onsessionclosed` and then closes the session.

### Session Limits

Stateful sessions stay open until the client sends `DELETE` or the server shuts down. To bound them, set the `session` module options:

```typescript
McpModule.forRoot({
  name: 'my-server',
  version: '1.0.0',
  transport: McpTransportType.STREAMABLE_HTTP,
  session: {
    timeout: 30 * 60 * 1000,    // close sessions with no client request for 30 minutes
    maxConcurrent: 500,          // refuse new sessions beyond this many (503)
    cleanupInterval: 60 * 1000,  // how often idle sessions are swept (default: min(timeout, 60 s))
  },
});
```

Both limits are off unless configured. A client whose session expired gets `404` on its next request and re-initializes. Idle time is measured from the last request the client sent, so an open notification stream alone does not keep a session alive.

## SSE (Server-Sent Events)

Legacy transport using separate endpoints for the SSE connection and JSON-RPC messages.

> The MCP specification has deprecated the HTTP+SSE transport in favor of Streamable HTTP. Use Streamable HTTP for new servers; SSE remains available throughout 1.x for existing clients.

```typescript
McpModule.forRoot({
  name: 'my-server',
  version: '1.0.0',
  transport: McpTransportType.SSE,
  transportOptions: {
    sse: {
      endpoint: '/sse',               // default: '/sse'
      messagesEndpoint: '/messages',   // default: '/messages'
      pingInterval: 30000,             // default: 30000 ms
    },
  },
});
```

### Configuration

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `endpoint` | `string` | `'/sse'` | SSE connection endpoint |
| `messagesEndpoint` | `string` | `'/messages'` | JSON-RPC message endpoint |
| `pingInterval` | `number` | `30000` | Ping interval in ms (0 to disable) |
| `enableDnsRebindingProtection` | `boolean` | `false` | Validate `Host`/`Origin` on the event stream and the message endpoint (see [DNS-Rebinding Protection](#dns-rebinding-protection)) |
| `allowedHosts` | `string[]` | — | `Host` header values accepted when protection is enabled |
| `allowedOrigins` | `string[]` | — | `Origin` header values accepted when protection is enabled |
| `oauth.enabled` | `boolean` | — | Apply `McpBearerGuard` to both SSE endpoints (see [auth.md](./auth.md)) |
| `oauth.bindSessionToUser` | `boolean` | `true` | Only the principal that opened an SSE session may post messages to it; others get `403` |

### Endpoints

Two controllers are created by `createSseController`:

- **GET** `{endpoint}` -- Opens an SSE connection. Returns a `sessionId` used for subsequent messages.
- **POST** `{messagesEndpoint}?sessionId=...` -- Send JSON-RPC messages for an existing session.

### Ping Keep-alive

The SSE transport sends `:ping\n\n` comments at the configured interval to keep the connection alive through proxies and load balancers. Set `pingInterval: 0` to disable.

## STDIO

For CLI-based MCP servers that communicate over standard input/output.

```typescript
McpModule.forRoot({
  name: 'my-server',
  version: '1.0.0',
  transport: McpTransportType.STDIO,
});
```

### Bootstrap

`StdioService` auto-starts via the `OnApplicationBootstrap` lifecycle hook. The simplest setup disables logging to keep stdout clean for JSON-RPC:

```typescript
import { McpModule } from '@nest-mcp/server';
import { McpTransportType } from '@nest-mcp/common';
import { NestFactory } from '@nestjs/core';
import { Module } from '@nestjs/common';
import { ToolsService } from './tools.service';

@Module({
  imports: [
    McpModule.forRoot({
      name: 'cli-server',
      version: '1.0.0',
      transport: McpTransportType.STDIO,
    }),
  ],
  providers: [ToolsService],
})
class AppModule {}

async function main() {
  await NestFactory.createApplicationContext(AppModule, { logger: false });
}
main().catch(console.error);
```

For stderr-redirected logging with optional level filtering, use the `bootstrapStdioApp` helper:

```typescript
import { bootstrapStdioApp } from '@nest-mcp/server';

const app = await bootstrapStdioApp(AppModule, {
  logLevels: ['error', 'warn'], // optional: filter log levels
});
```

`bootstrapStdioApp` uses `NestFactory.createApplicationContext` with a `StderrLogger` so that stdout is reserved exclusively for JSON-RPC messages.

### StdioBootstrapOptions

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `logLevels` | `LogLevel[]` | all levels | Which NestJS log levels to emit to stderr |

## HTTP Platforms

The HTTP transports (Streamable HTTP and SSE) work on both `@nestjs/platform-express` and `@nestjs/platform-fastify` without extra configuration — the transport unwraps the platform request/response before handing them to the MCP SDK.

Body parsing is handled either way:

- When the platform already parsed the body (a global `express.json()`, Fastify's built-in JSON parser), the parsed value is passed through to the SDK.
- When no parser ran (for example `NestFactory.create(AppModule, { bodyParser: false })`), the transport reads the raw request stream itself.

## Multiple Transports

You can enable multiple transports simultaneously:

```typescript
McpModule.forRoot({
  name: 'my-server',
  version: '1.0.0',
  transport: [McpTransportType.STREAMABLE_HTTP, McpTransportType.SSE],
  transportOptions: {
    streamableHttp: { endpoint: '/mcp' },
    sse: { endpoint: '/sse', messagesEndpoint: '/messages' },
  },
});
```

Each transport manages its own sessions independently. All transports share the same registry of tools, resources, and prompts.

## Session Lifecycle

All transport implementations follow the same session lifecycle:

1. **Connection** -- A new `McpServer` instance is created per session with handlers registered from the registry.
2. **Request handling** -- Incoming JSON-RPC requests are routed through the execution pipeline.
3. **Dynamic updates** -- When tools/resources/prompts are registered or unregistered at runtime, all active sessions are updated and `list_changed` notifications are sent.
4. **Cleanup** -- When a session closes, its subscriptions (via `ResourceSubscriptionManager`) and tasks (via `TaskManager`) are cleaned up.

## See Also

- [Module](./module.md) -- Transport configuration in `McpModule.forRoot`
- [Sessions](./sessions.md) -- Session management details
- [Getting Started](./getting-started.md) -- Quick start examples for each transport
