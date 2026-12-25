# @nest-mcp/nestjs

## 2.6.1

### Patch Changes

- Updated dependencies [ce5259d]
- Updated dependencies [f3e9268]
  - @nest-mcp/auth@2.6.1
  - @nest-mcp/client@2.6.1
  - @nest-mcp/core@2.6.1
  - @nest-mcp/gateway@2.6.1
  - @nest-mcp/manager@2.6.1
  - @nest-mcp/server@2.6.1

## 2.6.0

### Minor Changes

- 5d04818: Authorize resource subscriptions, and give the Events extension hooks for the caller check, argument validation and subscription matching.

  - `McpServerDefinition.resourceSubscriptionAuthorization` (a provider token on a Nest server definition) decides which resource URIs a `subscriptions/listen` request may subscribe to, before the stream opens. A denial, a thrown error or a malformed decision answers HTTP 403 with a JSON-RPC error and reports a `request:rejected` runtime event. Without the option nothing changes: every listen is served.
  - `createMcpEventsFeature({ authorize })` runs before the provider for `events/list`, `events/poll`, `events/subscribe` and `events/unsubscribe`, and before every read of an `events/stream`, so a caller whose access is withdrawn receives `terminated`.
  - `createMcpEventsFeature({ argumentsSchema })` validates a subscription's arguments with a Standard Schema; a failure is `InvalidParams` with the issues, and the provider, the webhook registry, `authorize` and `matches` receive the schema's output. Webhook subscription ids stay derived from the arguments as sent.
  - `createMcpEventsFeature({ matches })` leaves out of polls and streams the occurrences that do not belong to a subscription; `mcpEventMatchesArguments` compares arguments with the occurrence's `data`.

  New type exports: `McpResourceSubscriptionAuthorizationPolicy`, `McpResourceSubscriptionInput`, `McpEventsAuthorizationRequest`.

- c5f82a5: Add parameter decorators for MCP handlers: `@McpArgs()`, `@McpUri()`, `@McpPrincipal()`, `@McpAuthInfo()`, `@McpSession()` and `@McpRequest()`.

  A `@Tool()`, `@Resource()` or `@Prompt()` method opts in with `parameters: "decorated"` in its options and decorates every parameter. `@McpArgs()` binds the validated arguments and `@McpArgs("name")` one of them; both take pipes (`@McpArgs("count", ParseIntPipe)`), because the decorators are built with Nest's `createParamDecorator()`. Decorators an application makes with that factory work too, reading the call through `McpExecutionContext.create(context)`.

  Handlers with decorated parameters need `enhancers: true` on every server they target. A missing decorator, an HTTP decorator such as `@Body()`, an MCP parameter decorator without the option, and a server without enhancers all fail at bootstrap with `McpModuleError` code `INVALID_HANDLER`. Positional handlers are unchanged.

  `McpSession` is now both the session type and the decorator. New type exports: `McpDecoratedParameters`, `McpDecoratedMethodDecorator`.

- 97b45ef: Run MCP handlers through Nest's guards, interceptors, pipes and exception filters, and read the call from them with `McpExecutionContext`.

  A server definition takes `enhancers: true`. Its `@Tool()`, `@Resource()` and `@Prompt()` methods then run through Nest's own enhancer pipeline, so `@UseGuards()`, `@UseInterceptors()`, `@UsePipes()` and `@UseFilters()` on the method or its class apply, and so do the application's global enhancers (`APP_GUARD`, `APP_INTERCEPTOR`, `APP_PIPE`, `APP_FILTER`). They run innermost, after `handlerAuthorization` and `handlerMiddleware`. Live registrations and the catalog's own tools run through the global enhancers only.

  While an enhancer runs for an MCP handler, `context.getType()` is `"mcp"`. `McpExecutionContext.create(context)` gives `getKind()`, `getName()`, `getServerName()`, `getArguments()`, `getUri()`, `getRequest()`, `getAuthInfo()`, `getPrincipal()` and `getSession()`, and works with the `ArgumentsHost` an exception filter receives. New exports: `McpExecutionContext`, `MCP_CONTEXT_TYPE`, and the types `McpContextType`, `McpHandlerKind`, `McpSession` and `AuthInfo`.

  The option is off by default and nothing changes without it, except that a handler which declares Nest enhancers on a server that leaves it off now gets a warning at bootstrap, because those enhancers do not run. Two things to know before turning it on:

  - Every global enhancer of the application starts to run for MCP calls. One written for HTTP only must return early unless `context.getType() === "http"`.
  - Request- and transient-scoped global enhancers cannot apply to an MCP call; a server that enables enhancers in such an application fails at bootstrap with `McpModuleError` code `INVALID_SCOPE` rather than skip them.

- ccc8a7a: Let a tool return a value, authorize each tool on its own, and answer a refused tool call with a tool result.

  - `@Tool({ ..., result: "value" })` lets the method return any value. What leaves the handler (or, with `enhancers: true`, Nest's interceptors and filters) is converted with the new `toMcpToolResult()` unless it already is a tool result: an object becomes its JSON as text plus `structuredContent`, other JSON values text only, a string itself. `toMcpToolResult()` is exported for live registrations and handlers that build their result themselves.
  - `ToolOptions.authorize`, on `@Tool()` and `registerTool()`, decides one call from its validated arguments, the principal and the request. It runs right after `handlerAuthorization` and before handler middleware, Nest enhancers and the handler, and fails closed.
  - `denyMcpToolCall(answer)` is a denial that answers the call with a tool result (`isError: true`, your text or content) instead of the fixed "MCP operation authorization was denied." error. A tool's `authorize` and the server's `handlerAuthorization` policy may both return it; lifecycle observers still record a denial. For resources and prompts it is an ordinary denial.

  New type exports: `McpToolAuthorizationCall`, `McpToolCallDenial`, `McpToolValueResult`. Nothing changes for tools that use none of this.

### Patch Changes

- Updated dependencies [5d04818]
  - @nest-mcp/server@2.6.0
  - @nest-mcp/auth@2.6.0
  - @nest-mcp/client@2.6.0
  - @nest-mcp/core@2.6.0
  - @nest-mcp/gateway@2.6.0
  - @nest-mcp/manager@2.6.0

## 2.5.0

### Patch Changes

- Updated dependencies [b9f477d]
  - @nest-mcp/auth@2.5.0
  - @nest-mcp/client@2.5.0
  - @nest-mcp/core@2.5.0
  - @nest-mcp/gateway@2.5.0
  - @nest-mcp/manager@2.5.0
  - @nest-mcp/server@2.5.0

## 2.4.1

### Patch Changes

- Updated dependencies [739dd2b]
  - @nest-mcp/server@2.4.1
  - @nest-mcp/auth@2.4.1
  - @nest-mcp/client@2.4.1
  - @nest-mcp/core@2.4.1
  - @nest-mcp/gateway@2.4.1
  - @nest-mcp/manager@2.4.1

## 2.4.0

### Minor Changes

- bbbc766: Add first-party clients, loopback redirects on any port and the device authorization grant to the OAuth proxy.

  - A registered `http:` loopback redirect on the IP literal `127.0.0.1` or `[::1]` now matches on any port, as RFC 8252 §7.3 requires; host, path and query still match exactly. `localhost` redirects still match exactly (RFC 8252 §8.3).
  - `McpOAuthClient.firstParty` (registered clients only): no consent screen, and grants slide on every refresh instead of ending `ttl.grantSeconds` after consent. With host sign-in, the host's sign-in page must then ask the user to confirm (see `docs/security-and-oauth.md`).
  - `describeHostSignIn(transactionId)` on the proxy and on `McpOAuthService`: the client, whether it is first-party, the scopes and the resource of a live host sign-in transaction, for the host's sign-in page.
  - The device authorization grant (RFC 8628) with host-owned state: `deviceAuthorization` (an `McpDeviceAuthorizationProvider`, requires `hostSignIn`), `POST /oauth/device_authorization`, the `device_code` grant at `/oauth/token`, and `McpOAuthClient.deviceAuthorization` to allow it per client. In Nest, `oauth.proxy.deviceAuthorization` and the controller route.
  - `McpOAuthService.verifyAccessToken(serverName, token)`, for a host that accepts the proxy's tokens outside the MCP endpoint.

### Patch Changes

- Updated dependencies [bbbc766]
  - @nest-mcp/auth@2.4.0
  - @nest-mcp/client@2.4.0
  - @nest-mcp/core@2.4.0
  - @nest-mcp/gateway@2.4.0
  - @nest-mcp/manager@2.4.0
  - @nest-mcp/server@2.4.0

## 2.3.1

### Patch Changes

- Updated dependencies [a8790b6]
  - @nest-mcp/server@2.3.1
  - @nest-mcp/auth@2.3.1
  - @nest-mcp/client@2.3.1
  - @nest-mcp/core@2.3.1
  - @nest-mcp/gateway@2.3.1
  - @nest-mcp/manager@2.3.1

## 2.3.0

### Patch Changes

- Updated dependencies [6da2242]
  - @nest-mcp/server@2.3.0
  - @nest-mcp/auth@2.3.0
  - @nest-mcp/client@2.3.0
  - @nest-mcp/core@2.3.0
  - @nest-mcp/gateway@2.3.0
  - @nest-mcp/manager@2.3.0

## 2.2.0

### Minor Changes

- 86e06e0: Token revocation and per-subject grant management for the OAuth authorization-server proxy.

  - `McpOAuthProxy` serves RFC 7009 token revocation (`revoke()`, `POST /oauth/revoke` in
    `createMcpOAuthRouter` and `McpOAuthControllerFor`) and advertises it as `revocation_endpoint`.
    Revoking a refresh token, or an access token issued to the grant's own client, ends the whole
    grant: its access tokens are refused at once and its refresh handles stop working.
  - `McpOAuthProxy.listGrants(subject)` lists the live grants of one subject (client id and name,
    resource, scopes, `createdAt`, `expiresAt`, `lastUsedAt`), and `revokeGrant(grantId, { subject })`
    revokes one. In Nest: `McpOAuthService.listGrants()` and `McpOAuthService.revokeGrant()`.
  - New optional store face `McpOAuthIndexedStore` (`listByIndex`, with an `index` tag on
    `McpOAuthStoreWriteOptions`) and `isMcpOAuthIndexedStore()`. `McpMemoryOAuthStore` and
    `McpDiskOAuthStore` implement it, and `withEncryptedValues` passes it through. Listing grants needs
    it; every other operation works with any `McpOAuthStore`.
  - Grants now record the client name shown on the consent screen, their expiry, and when tokens were
    last issued for them. A grant revocation writes the access-token deny marker before deleting the
    grant, and the marker outlives an access token by the verifier's largest clock skew plus a minute,
    so a refresh racing the revocation cannot bring the grant back.
  - An access token never outlives its grant: a refresh close to the grant's expiry gets a shorter
    token (`expires_in` says how long). Revoking an access token that still verifies after its grant
    expired denies it by grant id, and a store failure while checking a presented token answers
    `temporarily_unavailable` (503) instead of reporting it revoked.

### Patch Changes

- Updated dependencies [86e06e0]
  - @nest-mcp/auth@2.2.0
  - @nest-mcp/client@2.2.0
  - @nest-mcp/core@2.2.0
  - @nest-mcp/gateway@2.2.0
  - @nest-mcp/manager@2.2.0
  - @nest-mcp/server@2.2.0

## 2.1.0

### Minor Changes

- ba91202: Add host-managed sign-in to the OAuth authorization-server proxy, for hosts whose identity provider
  cannot be an OAuth redirect target (a client-side identity SDK, a session-cookie login). Configure
  `hostSignIn` instead of `upstream` on `McpOAuthProxy` (`oauth.proxy.hostSignIn` in Nest, a provider
  with `getHostSignIn()`): the approved consent sends the browser to the host's own sign-in page, and
  the host completes the transaction with `McpOAuthProxy.completeHostSignIn()` (or
  `McpOAuthService.completeHostSignIn()`), which returns the proxy callback URL with a single-use
  sign-in code bound to the transaction. The callback keeps every proxy invariant: it verifies the
  transaction's session-binding cookie before consuming the transaction or the code, the transaction
  must have been consented to, and two-tier PKCE, single-use codes and refresh-family revocation are
  unchanged. `hostSignIn.subject: "verbatim"` puts the host's opaque account id in `sub` instead of a
  pseudonym, and `hostSignIn.confirmAccount()` re-checks the account on every refresh (`false` revokes
  the grant). Grants from a host sign-in hold no upstream tokens (`McpGrantRecord.upstream` is now
  optional).

  The default consent page's CSP now admits the consent post's redirect targets (the sign-in page or
  upstream authorization endpoint, and the client's redirect URI) in `form-action`, which browsers
  apply to redirects after a form submission; custom consent renderers receive them as
  `McpConsentViewModel.navigationTargets`.

### Patch Changes

- Updated dependencies [ba91202]
  - @nest-mcp/auth@2.1.0
  - @nest-mcp/client@2.1.0
  - @nest-mcp/core@2.1.0
  - @nest-mcp/gateway@2.1.0
  - @nest-mcp/manager@2.1.0
  - @nest-mcp/server@2.1.0

## 2.0.0

### Major Changes

- 4ddbd56: First stable release of the 2.x line. The packages build on the v2 MCP TypeScript SDK, implement the `2026-07-28` protocol revision, target NestJS 12 and Node.js 22.13 or newer, and are ESM-only. From this release the line follows Semantic Versioning: no breaking changes to the public API within 2.x.

  The 1.x line stays available under a `1` version range (`@nest-mcp/server@1`, `@nest-mcp/client@1`, `@nest-mcp/gateway@1`). 2.x has a different package layout and API, so moving to it is a migration rather than an in-place upgrade.

### Minor Changes

- fea134c: Add optional static `httpRoutes` to `McpModule.forRoot` and `forRootAsync`. The module generates Nest
  controllers for named MCP runtimes and optional OAuth resource discovery documents, preserving
  class decorators, guards, interceptors, versioning, and the existing authenticated HTTP pipeline.
  Applications can remove boilerplate MCP transport controllers while keeping their own consent,
  upload, and other product routes. Existing controller factories and direct handlers remain supported.
- fea134c: Add process-local dynamic gateway topology with revision-fenced attach, detach, and atomic replace
  operations. Dynamic gateways advertise list-change support from an empty topology while retaining
  collision-free tool, prompt, resource, and resource-template routing.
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
- fea134c: Add a published, framework-neutral manager for bounded dynamic MCP client generations, including
  deterministic draining, cleanup quarantine, key-free state lifecycle subscriptions, catalog and
  operation delegation, a lease-scoped client-runtime integration callback, and optional lifecycle
  observation for every managed client runtime.

  Expose a thin Nest adapter at `@nest-mcp/nestjs/manager` with synchronous and asynchronous module
  configuration, provider-token generation resolvers and observers, an injectable manager service,
  and deterministic module shutdown.

- fea134c: Add a standalone Nest-owned `McpClientModule` and injectable `McpClientService` with synchronous
  and asynchronous configuration, module-local collaborators, optional `bootstrap.connectAll`
  connection, failed bootstrap rollback, and deterministic shutdown. The framework-neutral
  `McpClientRuntime` remains directly constructible from `@nest-mcp/client`.

  Compose outbound clients into `McpModule` through Nest module imports instead of embedding raw
  client runtime options in the inbound server root. Resolve callback-bearing client, gateway, and
  server collaborators from explicit singleton provider tokens, including transport/auth factories,
  middleware and lifecycle observers, gateway codecs and caches, request-state verification, JSON
  schema validators, and distributed server event buses. Context-aware gateway upstream selection is
  now supplied by an injectable `McpGatewayClientProvider`; raw structural upstreams remain available
  only from the framework-neutral gateway package. The neutral client's default implementation
  identity now derives its version from package metadata so prerelease bumps cannot drift. Provider
  binding also preserves client and gateway exact-transform identity and its typed continuation
  guarantees.

  `McpHttpControllerFor()` now accepts only the server name. Compose HTTP wrappers and Node-adapter
  error reporting through the controller's protected overrides so those paths can use injected Nest
  providers instead of factory-captured callbacks. Nest client configuration no longer accepts a raw
  singleton `runtime.principal`; use the provider-backed `principalResolver` seam.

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

- fea134c: Rename the Nest capability decorators to `Tool`, `Prompt`, `Resource`, and `Targets`, and remove the redundant `Mcp` prefix from their option, definition, and method-decorator types. Module, runtime, and protocol-level names remain MCP-qualified.
- fea134c: Return a real Zod v4 schema from `createMcpClientToolSchema`. Its Zod refinement retains exact
  Draft 2020-12 validation and identity parsing through the official MCP validator, while the schema
  continues to implement Standard Schema and preserve the immutable, detached remote JSON Schema
  definition. Explicit older dialects fail closed, and the previous async Standard Schema surface
  remains compatible.
- fea134c: Publish `MCP_RUNTIME_PHASES` and `MCP_RUNTIME_PROTOCOL_ERAS` as frozen tuples that mirror the
  `McpRuntimePhase` and `McpRuntimeProtocolEra` unions through a compile-time exhaustiveness fence,
  together with `mcpRuntimeStateSnapshotSchema`, `mcpRuntimeProbeSnapshotSchema`, and
  `mcpRuntimeCapabilitiesSnapshotSchema`. The validators implement Standard Schema v1 without adding
  a runtime dependency: they accept exactly what the manager emits, reject unknown properties and
  unpublished phases, eras, or state error codes, and return a frozen normalized snapshot so hosts
  can validate persisted projections on the way back in.

  Accept an `McpRuntimeToolCallOptions` object as the fourth `callTool` argument. A positional
  `AbortSignal` stays source compatible as the cancellation-only form, and pinning `toolDefinition`
  threads that exact definition to the managed client runtime so structured output is validated
  against it instead of a cached `tools/list` view. `McpManagerService` from `@nest-mcp/nestjs/manager`
  inherits the widened call surface.

- fea134c: Add authorization-safe per-request tool catalog exposure for Nest servers and exact method- or
  operation-specific transform helpers for client and gateway middleware. Manual input-required
  client calls now expose their continuation result in method-keyed and high-level return types.

### Patch Changes

- fea134c: Add opt-in bounded concurrent admission across process and connector capacity, nullable connector ceilings, fair FIFO scheduling across connector keys, and distinct queue-full and admission-timeout diagnostics. Reserve transports against the existing lease ledger and retain charges through cleanup; cancellation, retirement, and shutdown remove queued work without redispatch. Expose key-free admission timing and capacity notifications.
- fea134c: Declare `@nest-mcp/auth` as a runtime dependency so production installs can import the built Nest
  module's OAuth integration without relying on development dependencies. Add a first-class
  `@nest-mcp/nestjs/client` entrypoint for outbound-only Nest applications without loading inbound server,
  gateway, or OAuth implementation code.
- fea134c: Declare stable NestJS 12 peer support and refresh the validated dependency toolchain.
- fea134c: Publish fixed-group packages sequentially and verify each registry tarball before continuing so
  trusted-publisher credential exchanges cannot leave a release only partially available.
- fea134c: Support explicit tools-only gateway composition with local MCP handlers on one authenticated server. Gateway and native tool policies remain independent, SDK registrations reject exact name collisions, and local prompts/resources retain their handlers.
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [4ddbd56]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
  - @nest-mcp/auth@2.0.0
  - @nest-mcp/server@2.0.0
  - @nest-mcp/core@2.0.0
  - @nest-mcp/client@2.0.0
  - @nest-mcp/manager@2.0.0
  - @nest-mcp/gateway@2.0.0

## 2.0.0-alpha.0

### Major Changes

- First prerelease of the 2.x line, built on the official MCP TypeScript SDK v2 and NestJS 12.
