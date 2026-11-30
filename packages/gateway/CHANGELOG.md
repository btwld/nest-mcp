# @nest-mcp/gateway

## 1.1.1

### Patch Changes

- 07c5476: Install commands in the README pin a `1` version range (`@nest-mcp/server@1`). The `latest` dist-tag on npm now resolves to the 2.x line; 1.x releases are published under the `latest-1` dist-tag.
- Updated dependencies [07c5476]
  - @nest-mcp/server@1.1.2
  - @nest-mcp/client@1.0.3
  - @nest-mcp/common@1.1.2

## 1.1.0

### Minor Changes

- 3118b4c: Authentication for gateway upstream connections.

  **Static credentials.** `UpstreamConfig` accepts `headers`, `authProvider` (an MCP SDK
  `OAuthClientProvider`) and `fetch` for the `streamable-http` and `sse` transports. They
  authenticate the gateway's shared connection to the upstream, which aggregates the lists and
  answers health checks.

  **Per-caller credentials.** `callerCredentials` is a resolver called with the downstream caller
  (`user`, `authInfo`, `sessionId`, `request`) and the upstream name. It returns the credentials for
  that caller, for example headers carrying a token obtained with a token exchange. Tool calls,
  resource reads, prompt gets and completions then run on a connection that carries only those
  credentials, so the upstream sees the real caller.

  - Per-caller connections live in a pool keyed by upstream, principal and credentials. It is filled
    on demand, evicts idle connections after `callerPool.idleTimeoutMs` (default 5 minutes), holds at
    most `callerPool.maxSize` connections per upstream (default 100) and is closed on shutdown.
  - The resolver fails closed: a caller is refused when it throws or returns nothing. Returning
    `'shared'` uses the gateway's shared connection for that caller.
  - The response cache keeps results obtained with a caller's credentials apart per principal and
    credentials, and sampling and elicitation requests on a caller's connection are forwarded to
    that caller only.

  The access token a caller presents to the gateway is never forwarded to an upstream implicitly;
  the MCP authorization specification forbids token passthrough. `callerTokenPassthrough()` is an
  explicit opt-in for the one case where it is acceptable, a gateway and an upstream that share the
  same audience.

  Upstreams that set none of these options behave exactly as before. See the "Authentication"
  section of the gateway upstreams guide.

## 1.0.2

### Patch Changes

- 12c9b78: Point the README documentation and license links at the `v1` branch, where the 1.x line is now
  maintained.
- Updated dependencies [12c9b78]
  - @nest-mcp/server@1.1.1
  - @nest-mcp/client@1.0.2
  - @nest-mcp/common@1.1.1

## 1.0.1

### Patch Changes

- Updated dependencies [d3e5b59]
  - @nest-mcp/server@1.1.0
  - @nest-mcp/common@1.1.0
  - @nest-mcp/client@1.0.1

## 1.0.0

### Major Changes

- 7f55462: First stable release. The 1.x line is built on the v1 MCP TypeScript SDK, speaks MCP protocol
  revisions `2024-11-05` through `2025-11-25`, and follows semantic versioning from here on: no
  breaking changes to the public API within 1.x.

  ### Supported ranges

  - **NestJS** `^10.0.0 || ^11.0.0 || ^12.0.0`. Stable NestJS 12 replaces the previous exact
    `12.0.0-alpha.5` pin, which rejected every stable 12 release. CI verifies the workspace and the
    packed CommonJS packages against NestJS 12 on Node.js 24 from a TypeScript 6 native ESM consumer.
  - **`@modelcontextprotocol/sdk`** `^1.32.0` (was `^1.26.0`). Earlier v1 SDK releases are affected by
    published security advisories — request body and batch limits, session-scoped tasks, bearer-token
    audience checks, cross-origin redirects, and issuer-bound OAuth client credentials. Upgrade the SDK
    together with this release.
  - **Node.js** `>=20`, now declared through `engines`.

  ### Server fixes

  - `logging/setLevel` is honored per session. Log messages were sent without the transport session
    id, so a client-set level was never applied.
  - Stateful Streamable HTTP sessions key their execution state by the real session id. Dynamic
    registration now reaches live sessions with `listChanged`, and sessions no longer leak a
    placeholder entry.

  ### Protocol conformance (MCP 2025-11-25)

  - A server with no tools (prompts or resources only) no longer fails every connection, and a
    prompt declared without `parameters` no longer fails `prompts/get`.
  - Cancellation relies on the SDK's per-request signal. The previous handler was shared across
    sessions, so a cancellation could reach a request with the same id in another session, and the
    response to a cancelled request was still sent.
  - Elicitation and sampling requests made from a tool call are tied to that call, so Streamable
    HTTP delivers them on the call's response stream instead of dropping them when the client has
    no standalone stream open.
  - Streamable HTTP answers an unknown or terminated `Mcp-Session-Id` with `404` (was `400` plus a
    discarded server instance), a missing session id on `GET`/`DELETE` with `400`, and `GET`/`DELETE`
    in stateless mode with `405`; error bodies are JSON-RPC errors. `DELETE` now goes through the
    SDK transport, so `onsessionclosed` fires.
  - `session.timeout`, `session.maxConcurrent` and `session.cleanupInterval` now take effect for
    stateful Streamable HTTP sessions (they were accepted but ignored). Both limits stay off unless
    configured.
  - Tool input schemas describe what the caller sends: parameters with a default are no longer
    listed as `required`.
  - An invalid pagination cursor, completion for an unknown prompt or resource template, and a
    missing task in the task proxy answer with `-32602` (Invalid params). An error with code
    `-32042` (URL elicitation required) thrown by a tool reaches the client as that protocol error.
  - Progress notifications stop once the request has completed and non-increasing values are
    dropped.
  - A custom token verifier that reports the resource a token is bound to is now checked against
    the configured resource. The `.well-known` discovery routes are version-neutral.
  - STDIO servers started with `bootstrapStdioApp` shut down when the client closes stdin.
  - Request-scoped providers registered under a custom injection token resolve correctly, and
    completion handlers on request-scoped providers receive the caller's request.

  ### Client

  - An expired Streamable HTTP session (`404`) now starts a new session through the reconnect path;
    without `reconnect` the client is marked disconnected. `disconnect()` ends the session with an
    HTTP `DELETE` first, stops a reconnection in progress, and a connection closed by the caller is
    never reopened automatically.
  - Resource subscriptions are replayed after a reconnect.
  - `onNotification` supports several handlers per method and no longer replaces the SDK's own
    progress and cancellation handling.
  - Capabilities declared by handlers are merged per key with the `capabilities` option, so nested
    flags survive handler registration and reconnects.
  - `connectTimeout` now takes effect (it was accepted but ignored).
  - New options: `clientInfo`, `elicitationModes` and `setElicitationHandler(handler, { modes })`
    for URL-mode elicitation, `fetch`, `reconnectionOptions`, `sessionId`, and `stderr` for stdio.
    Sampling, elicitation and roots handlers receive the SDK request `extra` as an optional last
    argument.
  - `drainAllPages` accepts `{ maxPages, onTruncated }`, and the `listAll*` methods log a warning
    when the page cap cuts a listing short.

  ### Gateway

  - Tool results keep `structuredContent` and `_meta` from the upstream (also when served from the
    cache). They were dropped while the tool's output schema was still advertised, so clients
    rejected every structured tool.
  - Proxied prompts keep their `arguments` in `prompts/list`, and `prompts/get` forwards the
    caller's arguments.
  - `readResource`, `readResourceTemplate` and `getPrompt` answer upstream failures with JSON-RPC
    errors instead of returning the error as content, and read results carry gateway URIs.
  - `UpstreamConfig.timeout` cancels the upstream request when it expires and is honored above
    60 seconds. Progress and completion context are forwarded to the upstream.
  - Tools are routed by the longest matching prefix, so prefixes may contain `_`. Duplicate
    prefixes now fail at startup instead of overwriting each other.
  - Upstream `title`, `icons`, `_meta` and tool `execution` reach the gateway's lists.
  - `UpstreamConfig.reconnect` now takes effect (it was documented but never read; off unless
    `enabled: true`), and an upstream's lists are re-synced after a reconnect or when the upstream
    sends `list_changed`.
  - Dynamic builders accept `title`, `icons` and `_meta` (plus `execution` for tools and raw
    `arguments` for prompts).

  ### Authorization and transport hardening

  - **Scope step-up**: a `tools/call` whose token lacks the tool's `@Scopes` is answered with
    HTTP `403` and a `WWW-Authenticate: Bearer error="insufficient_scope"` challenge naming the
    scopes to request, so clients can re-authorize and retry. On by default with
    `streamableHttp.oauth.enabled`, unless global `guards` are configured; `oauth.scopeChallenge`
    overrides. Previously the call failed in-band with no way for the client to step up.
  - **SSE session binding**: with `sse.oauth.enabled`, only the principal that opened an SSE
    session may post messages to it (`403` otherwise); `sse.oauth.bindSessionToUser: false` opts
    out.
  - **SSE DNS-rebinding protection**: `sse.enableDnsRebindingProtection`, `allowedHosts` and
    `allowedOrigins` validate `Host`/`Origin` on both the event stream and the message endpoint.

  ### Sampling, roots and resource metadata

  - `ctx.createMessage` accepts `tools` and `toolChoice`; the result may then carry `tool_use`
    blocks, and follow-up messages may carry `tool_result` blocks. `thisServer` / `allServers`
    context is only requested from clients that declare `sampling.context`.
  - New `ctx.listRoots()` returns the roots the client exposes.
  - `@Resource` accepts `size` and `annotations`, `@ResourceTemplate` accepts `annotations`, and
    both are advertised in the resource lists (also for dynamic and proxied resources). Prompt
    argument `title`s are advertised for dynamic and proxied prompts.
  - Resource handlers may return a `Buffer` / `Uint8Array`, sent as a base64 `blob`; the declared
    `mimeType` is attached to handler results that are not full `{ contents }` objects.
  - Resource templates using RFC 6570 forms beyond `{var}` and `{?a,b}` (for example `{+path}`)
    can now be read; they were listed but every read failed.
  - Content types gained the 2025-11-25 fields: `_meta` on content blocks and tool results,
    `annotations.lastModified`, resource-link `title` / `size` / `icons`, and `resource_link`
    prompt content.

  ### Server features

  - **Request-scoped providers**: tools, resources and prompts declared on request- or
    transient-scoped providers resolve a fresh instance per call, with `@Inject(REQUEST)` support.
    They were previously registered as never-constructed instances.
  - **`advertiseSecuritySchemes`** (opt-in): `tools/list` entries carry `_meta.securitySchemes`
    derived from `@Public` / `@Scopes`.
  - **`McpModule.forRootAsync`** accepts `useClass`, `useExisting` and `extraProviders` in addition to
    `useFactory`.
  - **SSE behind path prefixes**: the `endpoint` event derives the messages URL from the incoming
    request path, so `app.setGlobalPrefix()` and `RouterModule` prefixes work.

  ### Documentation

  - New guides for dependency injection, elicitation and tool exposure, a compatibility table in the
    README, and documented Express/Fastify platform support.
  - Quick-start snippets corrected to the real `@Tool({ parameters })` and
    `McpModule.forRoot({ transport })` options.

### Patch Changes

- Updated dependencies [7f55462]
  - @nest-mcp/common@1.0.0
  - @nest-mcp/server@1.0.0
  - @nest-mcp/client@1.0.0

## 0.2.15

### Patch Changes

- f0657f8: Add compatibility with the exact tested NestJS `12.0.0-alpha.5` release while retaining NestJS 10
  and 11 support. CI now runs the full workspace against NestJS 12 on Node.js 24 and verifies packed
  CommonJS packages from a TypeScript 6 native ESM consumer, including registered client shutdown,
  async imported-verifier dependency injection, and gateway initialization.
- Updated dependencies [f0657f8]
  - @nest-mcp/common@0.6.1
  - @nest-mcp/client@0.3.2
  - @nest-mcp/server@0.8.1

## 0.2.14

### Patch Changes

- Updated dependencies [41c7474]
  - @nest-mcp/server@0.8.0
  - @nest-mcp/common@0.6.0
  - @nest-mcp/client@0.3.1

## 0.2.13

### Patch Changes

- Updated dependencies [1275606]
  - @nest-mcp/client@0.3.0

## 0.2.12

### Patch Changes

- Updated dependencies [975f4d8]
  - @nest-mcp/server@0.7.1
  - @nest-mcp/common@0.5.1
  - @nest-mcp/client@0.2.11

## 0.2.11

### Patch Changes

- f836e53: chore: require `@modelcontextprotocol/sdk` peer `^1.26.0`, aligning with `@nest-mcp/server` (which needs the per-request `authInfo`/`requestInfo` surface introduced there).
- Updated dependencies [f836e53]
- Updated dependencies [f836e53]
  - @nest-mcp/server@0.7.0
  - @nest-mcp/common@0.5.0
  - @nest-mcp/client@0.2.10

## 0.2.10

### Patch Changes

- Updated dependencies [2fde58b]
- Updated dependencies [2fde58b]
- Updated dependencies [2fde58b]
- Updated dependencies [2fde58b]
- Updated dependencies [2fde58b]
- Updated dependencies [2fde58b]
- Updated dependencies [2fde58b]
  - @nest-mcp/server@0.6.0
  - @nest-mcp/common@0.4.0
  - @nest-mcp/client@0.2.9

## 0.2.9

### Patch Changes

- Updated dependencies [7012df3]
  - @nest-mcp/client@0.2.8

## 0.2.8

### Patch Changes

- Updated dependencies [632d8f0]
  - @nest-mcp/common@0.3.0
  - @nest-mcp/server@0.5.0
  - @nest-mcp/client@0.2.7

## 0.2.7

### Patch Changes

- Updated dependencies [e4e8017]
  - @nest-mcp/client@0.2.6

## 0.2.6

### Patch Changes

- Updated dependencies [043aa34]
  - @nest-mcp/server@0.4.0

## 0.2.5

### Patch Changes

- Updated dependencies [5a6ef8e]
  - @nest-mcp/common@0.2.0
  - @nest-mcp/server@0.3.0
  - @nest-mcp/client@0.2.5

## 0.2.4

### Patch Changes

- Updated dependencies [f943fca]
  - @nest-mcp/common@0.1.8
  - @nest-mcp/server@0.2.4
  - @nest-mcp/client@0.2.4

## 0.2.3

### Patch Changes

- 0e1b932: Add npm keywords to all packages for improved discoverability
- Updated dependencies [0e1b932]
  - @nest-mcp/client@0.2.3
  - @nest-mcp/common@0.1.7
  - @nest-mcp/server@0.2.3

## 0.2.2

### Patch Changes

- 3fd3c19: Exclude .d.ts.map files from published packages — reduces file count by ~50%
- Updated dependencies [3fd3c19]
  - @nest-mcp/client@0.2.2
  - @nest-mcp/common@0.1.6
  - @nest-mcp/server@0.2.2

## 0.2.1

### Patch Changes

- ac72e05: Add homepage links and npm/CI badges to each package README
- Updated dependencies [ac72e05]
  - @nest-mcp/client@0.2.1
  - @nest-mcp/common@0.1.5
  - @nest-mcp/server@0.2.1

## 0.2.0

### Minor Changes

- 95170f0: Re-export all @nest-mcp/common types from each package — users no longer need to install or import from @nest-mcp/common directly

### Patch Changes

- Updated dependencies [95170f0]
  - @nest-mcp/client@0.2.0
  - @nest-mcp/server@0.2.0

## 0.1.4

### Patch Changes

- aaca8d0: Fix npm provenance via NPM_CONFIG_PROVENANCE environment variable
- Updated dependencies [aaca8d0]
  - @nest-mcp/client@0.1.4
  - @nest-mcp/common@0.1.4
  - @nest-mcp/server@0.1.4

## 0.1.3

### Patch Changes

- 378b3c3: Enable npm provenance on publish
- Updated dependencies [378b3c3]
  - @nest-mcp/client@0.1.3
  - @nest-mcp/common@0.1.3
  - @nest-mcp/server@0.1.3

## 0.1.2

### Patch Changes

- 3dc43bd: Change license from MIT to BSD-3-Clause
- Updated dependencies [3dc43bd]
  - @nest-mcp/client@0.1.2
  - @nest-mcp/common@0.1.2
  - @nest-mcp/server@0.1.2

## 0.1.1

### Patch Changes

- e6dd416: Add README to each package for npm display
- Updated dependencies [e6dd416]
  - @nest-mcp/client@0.1.1
  - @nest-mcp/common@0.1.1
  - @nest-mcp/server@0.1.1
