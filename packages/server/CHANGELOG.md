# @nest-mcp/server

## 2.6.1

### Patch Changes

- @nest-mcp/core@2.6.1

## 2.6.0

### Minor Changes

- 5d04818: Authorize resource subscriptions, and give the Events extension hooks for the caller check, argument validation and subscription matching.

  - `McpServerDefinition.resourceSubscriptionAuthorization` (a provider token on a Nest server definition) decides which resource URIs a `subscriptions/listen` request may subscribe to, before the stream opens. A denial, a thrown error or a malformed decision answers HTTP 403 with a JSON-RPC error and reports a `request:rejected` runtime event. Without the option nothing changes: every listen is served.
  - `createMcpEventsFeature({ authorize })` runs before the provider for `events/list`, `events/poll`, `events/subscribe` and `events/unsubscribe`, and before every read of an `events/stream`, so a caller whose access is withdrawn receives `terminated`.
  - `createMcpEventsFeature({ argumentsSchema })` validates a subscription's arguments with a Standard Schema; a failure is `InvalidParams` with the issues, and the provider, the webhook registry, `authorize` and `matches` receive the schema's output. Webhook subscription ids stay derived from the arguments as sent.
  - `createMcpEventsFeature({ matches })` leaves out of polls and streams the occurrences that do not belong to a subscription; `mcpEventMatchesArguments` compares arguments with the occurrence's `data`.

  New type exports: `McpResourceSubscriptionAuthorizationPolicy`, `McpResourceSubscriptionInput`, `McpEventsAuthorizationRequest`.

### Patch Changes

- @nest-mcp/core@2.6.0

## 2.5.0

### Patch Changes

- @nest-mcp/core@2.5.0

## 2.4.1

### Patch Changes

- 739dd2b: Return a Bearer discovery challenge with configured resource metadata and scopes when a request has no Bearer credentials. Reserve token errors for actual Bearer attempts, in line with RFC 6750 section 3.1.
- @nest-mcp/core@2.4.1

## 2.4.0

### Patch Changes

- @nest-mcp/core@2.4.0

## 2.3.1

### Patch Changes

- a8790b6: Events: every `notifications/events/active` of a stream now carries a cursor a client can resume from without losing or repeating events, including after a `maxAgeMs` lookback. Before, the first one repeated the requested cursor even when the lookback had moved the start, so a client that reconnected with it could receive events older than its lookback. When events follow, the cursor is the provider's new optional `McpEventsReadResult.startCursor`, the position just before the first of them, falling back to the requested cursor. After an empty read that moved the start, it is the provider's cursor, which is the lookback's cutoff. A truncated later read is advertised the same way, so a drop before its events no longer loses them. The webhook registry contract now says that the lookback applies once: queue the first read's occurrences and then persist its cursor. A refresh of a stored subscription keeps its position.
- @nest-mcp/core@2.3.1

## 2.3.0

### Minor Changes

- 6da2242: Add `@nest-mcp/server/events`: server support for the MCP Events extension (`io.modelcontextprotocol/events`). `createMcpEventsFeature` serves `events/list`, `events/poll`, `events/stream` (push over the request's SSE response, with heartbeats and wake-ups) and, with a webhook registry, `events/subscribe` and `events/unsubscribe` (derived subscription ids, `https:` and `whsec_` checks, signed endpoint verification). `sendMcpEventsWebhook`, `signMcpEventsWebhook` and `verifyMcpEventsWebhook` deliver and check Standard Webhooks signed messages.

### Patch Changes

- @nest-mcp/core@2.3.0

## 2.2.0

### Patch Changes

- @nest-mcp/core@2.2.0

## 2.1.0

### Patch Changes

- @nest-mcp/core@2.1.0

## 2.0.0

### Major Changes

- 4ddbd56: First stable release of the 2.x line. The packages build on the v2 MCP TypeScript SDK, implement the `2026-07-28` protocol revision, target NestJS 12 and Node.js 22.13 or newer, and are ESM-only. From this release the line follows Semantic Versioning: no breaking changes to the public API within 2.x.

  The 1.x line stays available under a `1` version range (`@nest-mcp/server@1`, `@nest-mcp/client@1`, `@nest-mcp/gateway@1`). 2.x has a different package layout and API, so moving to it is a migration rather than an in-place upgrade.

### Minor Changes

- fea134c: **Breaking default:** MCP HTTP serving now applies a fail-closed security posture. Browser requests
  from routable origins are rejected until their hostnames are listed in
  `httpSecurity.allowedOriginHostnames` (requests without an `Origin` header are unaffected); opt out
  entirely with `allowedOriginHostnames: false`. Request bodies are capped at 1 MiB by default
  (`maxBodyBytes`), enforced on the raw Node stream before the SDK buffers it and again at the fetch
  layer.

  Added MCP-aware CORS: the 2026-07-28 revision's `Mcp-Method`/`Mcp-Name` headers make every browser
  MCP POST CORS-preflighted, and the SDK handler answers preflights with 405 — the runtime now
  answers them for allowed origins and decorates responses. `@nest-mcp/server/security` gains
  `resolveMcpHttpSecurity`, `hardenMcpFetch`, `McpHardenedServer`, `withMcpNodeBodyLimit`, and the
  `MCP_CORS_*` header constants; runtime observers see pre-dispatch rejections as `request:rejected`
  events. `@nest-mcp/nestjs` adds `mcpCorsOptions()` for `app.enableCors()` and a
  `getHttpSecurityOptions()` controller override that replaces the runtime posture for one route.

- fea134c: Bootstrap the Nest MCP v2 runtime, client, server, observability, gateway, and NestJS module packages.
- fea134c: Narrow the Nest integration to a Nest-native public surface and remove redundant construction
  aliases across the lower runtimes.

  `@nest-mcp/nestjs` now exports its module, decorators, application services, Nest configuration types,
  and a deliberately small set of callback helpers instead of mirroring every core, client, server,
  gateway, and observability export. Import framework-neutral APIs from their owning packages.
  `McpModule` is local by default, ordinary Nest modules replace `forFeature()`, low-level server
  registration uses injectable contributors, server collaborators are configured through provider
  tokens, catalog and gateway policies are singleton Nest providers, and internal registries/options
  tokens are no longer public application services. A second configured root fails bootstrap; put all
  clients and servers in the application's single shared root. Use `McpCapabilitiesService` for supported live
  capability registration. Collaborators are explicitly registered under `McpModule` so Nest module
  isolation and lifecycle ordering are preserved.

  Remove the no-op `defineMcpServer`, `defineMcpServerFeature`, and
  `defineMcpCatalogExposureResolver` helpers; use contextual typing or `satisfies` instead. Remove
  the redundant `createMcpGateway`, `createMcpGatewayFeature`, and
  `createDefaultMcpClientTransportFactory` factories; construct `McpGateway` directly and use the
  shared default client transport factory. Remove `withMcpBearerAuth` and
  `withMcpRequestValidation`; construct `McpResourceServer` and `McpValidatedServer` directly.

- fea134c: Add `@nest-mcp/auth`, a framework-neutral OAuth toolkit for MCP resource servers, and wire it into
  the Nest adapter through a per-server `oauth` option group (Phase 1 of the authorization-server
  proxy roadmap).

  - **`@nest-mcp/auth`**: Client ID Metadata Document resolution (SEP-991) with strict URL admission,
    document validation against `@modelcontextprotocol/core` schemas, and an SSRF-hardened `node:https`
    fetcher that pins DNS at connect time (no `undici` dependency); a bounded, TTL-first
    `McpOAuthStore` contract that maps onto Redis primitives, plus a capacity-rejecting in-memory
    implementation; an asymmetric-by-default (EdDSA/ES256, HS256 for dev) JWT key ring, issuer, and
    verifier with JWKS publication and algorithm pinning; `createMcpProxyTokenVerifier` and
    `createJwksTokenVerifier` (`OAuthTokenVerifier`); and a token-free principal-claims projection.
    Subpaths `./cimd`, `./stores`, and `./testing`; `jose` is an optional peer needed only for JWKS
    verification.
  - **`@nest-mcp/server`**: `McpResourceServer` gains an optional fail-closed `anonymous` policy,
    consulted only after bearer verification refuses a request.
  - **`@nest-mcp/nestjs`**: `McpNestServerDefinition.oauth.resource` composes `McpResourceServer` bearer
    verification and RFC 9728/8414 metadata around the HTTP handler using injected provider tokens
    (`verifier`, optional `anonymous`), exposed via `McpRuntimeService.composeHttpHandler()` and the
    HTTP controller's default composition seam.

  Adds the OAuth 2.1 **authorization-server proxy** in front of a real upstream IdP: `@nest-mcp/auth`
  gains `McpOAuthProxy` (authorize → consent → callback → token, refresh rotation with reuse
  detection, two-tier PKCE, RFC 8707 resource binding, RFC 9207 `iss` validation via the client SDK),
  `createMcpOAuthRouter`, `McpOAuthServer`, `McpUpstreamAdapter` over the official client OAuth
  helpers, provider presets (`googleUpstream`/`githubUpstream`/`azureUpstream`/`genericUpstream`), a
  bounded `McpMemoryOAuthStore`, and an SSRF-guarded `createSsrfGuardedFetch`. `@nest-mcp/nestjs` adds the
  `oauth.proxy` option group (all extensibility via provider tokens — no key material in options),
  `McpOAuthControllerFor` (explicit per-endpoint routes, dispatch by handler identity), and
  `McpOAuthService.upstreamTokens()` for gateway user-delegation. The proxy holds upstream tokens
  server-side and mints its own EdDSA/ES256 access tokens, so the downstream MCP client never receives
  an upstream credential. Adversarially reviewed (56-agent workflow); all confirmed findings fixed
  before merge.

### Patch Changes

- fea134c: Admit tool-defined `Mcp-Param-*` request headers in the CORS preflight, so browser clients can
  mirror annotated tool parameters into headers without the host listing each one.
- Updated dependencies [4ddbd56]
- Updated dependencies [fea134c]
  - @nest-mcp/core@2.0.0

## 2.0.0-alpha.0

### Major Changes

- First prerelease of the 2.x line, built on the official MCP TypeScript SDK v2 and NestJS 12.
