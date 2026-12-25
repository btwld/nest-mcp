# @nest-mcp/client

## 2.6.1

### Patch Changes

- @nest-mcp/conformance@2.6.1
  - @nest-mcp/core@2.6.1

## 2.6.0

### Patch Changes

- @nest-mcp/conformance@2.6.0
  - @nest-mcp/core@2.6.0

## 2.5.0

### Patch Changes

- @nest-mcp/conformance@2.5.0
  - @nest-mcp/core@2.5.0

## 2.4.1

### Patch Changes

- @nest-mcp/conformance@2.4.1
  - @nest-mcp/core@2.4.1

## 2.4.0

### Patch Changes

- @nest-mcp/conformance@2.4.0
  - @nest-mcp/core@2.4.0

## 2.3.1

### Patch Changes

- @nest-mcp/conformance@2.3.1
  - @nest-mcp/core@2.3.1

## 2.3.0

### Patch Changes

- @nest-mcp/conformance@2.3.0
  - @nest-mcp/core@2.3.0

## 2.2.0

### Patch Changes

- @nest-mcp/conformance@2.2.0
  - @nest-mcp/core@2.2.0

## 2.1.0

### Patch Changes

- @nest-mcp/conformance@2.1.0
  - @nest-mcp/core@2.1.0

## 2.0.0

### Major Changes

- 4ddbd56: First stable release of the 2.x line. The packages build on the v2 MCP TypeScript SDK, implement the `2026-07-28` protocol revision, target NestJS 12 and Node.js 22.13 or newer, and are ESM-only. From this release the line follows Semantic Versioning: no breaking changes to the public API within 2.x.

  The 1.x line stays available under a `1` version range (`@nest-mcp/server@1`, `@nest-mcp/client@1`, `@nest-mcp/gateway@1`). 2.x has a different package layout and API, so moving to it is a migration rather than an in-place upgrade.

### Minor Changes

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

- fea134c: Add a pure OAuth provisioning planner over captured discovery, public client provenance, and explicit host strategy order, plus a bounded challenge probe over host-admitted fetch. Hosts retain credential custody, browser consent, endpoint admission, atomic state transitions, and registration dispatch fences.

  Expose configurable duration histogram arithmetic with JSON-safe, geometry-checked snapshots and lossless sufficient-statistic merging. The fixed-memory collector now shares this arithmetic with durable consumers without selecting their persistence, dimensions, or telemetry policy.

- fea134c: Add a bounded, framework-neutral `McpClientLeaseManager` for opaque, non-secret identity keys. It
  deduplicates concurrent resource creation, maintains active reference counts, drains retired
  generations safely, supports explicit idle reuse, and defaults every resource to close on final
  release.
- fea134c: Add passive MCP authentication detection over host-admitted fetch. Validate anonymous modern discovery or a complete legacy handshake through the official SDK, or require validated OAuth bootstrap evidence after an authorization denial. Keep unsupported authentication, unreachable endpoints, invalid responses, and failed metadata discovery indeterminate. Bound streaming response reads, deadlines, and legacy session cleanup without performing registration, token acquisition, or feature invocation.

  Hosts may supply a separate guarded OAuth metadata fetch while retaining endpoint-only admission for MCP traffic. Existing challenge probing and OAuth enrollment APIs are unchanged.

- fea134c: Add bounded OAuth storage snapshot parsers, passive catalog inspection, and exact tool catalog preparation so hosts can consume shared MCP mechanics without reimplementing them.

  The client OAuth surface parses authorities, authorization transactions (including authority-digest verification), and bootstrap discovery results as detached immutable values. Parsing performs no network I/O and does not replace host endpoint admission, credential encryption, callback/session binding, expiry, or atomic transaction consumption.

  The client provides fresh bounded raw discovery on an already acquired runtime and a per-run inspection target. Conformance provides seven passive discovery checks, ambiguity-first tool selection, exact definition capture, and domain-separated input/output schema identities. The conformance kernel remains independent of the SDK, client, manager, Nest, and product state; the client reuses its existing bounded capture implementation.

  Manager refresh retains official SDK aggregation, cache population, and protocol filtering. Passive inspection intentionally inspects raw definitions and does not populate that execution cache.

- fea134c: Return a real Zod v4 schema from `createMcpClientToolSchema`. Its Zod refinement retains exact
  Draft 2020-12 validation and identity parsing through the official MCP validator, while the schema
  continues to implement Standard Schema and preserve the immutable, detached remote JSON Schema
  definition. Explicit older dialects fail closed, and the previous async Standard Schema surface
  remains compatible.
- fea134c: Add authorization-safe per-request tool catalog exposure for Nest servers and exact method- or
  operation-specific transform helpers for client and gateway middleware. Manual input-required
  client calls now expose their continuation result in method-keyed and high-level return types.
- fea134c: Add a dedicated `@nest-mcp/client/oauth` surface for strict, host-managed outbound OAuth. It
  provides exact resource and issuer discovery, mandatory endpoint policy checks, PKCE and
  digest-only state transactions, pre-registered client authentication, revisioned credential CAS,
  durable pre-dispatch refresh claims, bounded refresh coordination, invalidation hooks for runtime
  lease eviction, and a per-binding minimal transport provider without implicit redirects or Dynamic
  Client Registration.
- fea134c: Add opt-in bounded FIFO admission for exclusive operations with `exclusiveContention: "queue"`.
  Concurrent callers each acquire fresh admitted transport material after prior cleanup, while the
  existing exclusive default remains fail-fast. Queue waiting shares the request deadline, respects
  caller cancellation, and is fenced by retirement, shutdown, and cleanup quarantine. Expose a global
  `maxQueuedOperations` bound and key-free queue diagnostics.

  Add `awaitCleanupOnCancel` to client lease acquisition. Exclusive manager operations select it so
  cancellation during acquisition drains their abandoned material before a queued operation starts;
  ordinary client acquisitions retain immediate, caller-local cancellation by default.

- fea134c: Add a host-managed OAuth bootstrap that parses bounded Bearer challenges, discovers
  protected-resource and authorization-server metadata, returns explicit issuer-selection and
  strict-compatibility results, honors challenged scope priority, and exposes CIMD and legacy DCR
  capabilities without performing registration. Add an explicit dynamic-registration compatibility
  subpath that performs one policy-approved public-client registration POST without retries or host
  state.

### Patch Changes

- fea134c: Add the optional AI SDK tool adapter for sanitized descriptors and host-protected invocation, preserving exact names, inputs and cancellation without adding AI to core consumers.
- fea134c: Add opt-in bounded concurrent admission across process and connector capacity, nullable connector ceilings, fair FIFO scheduling across connector keys, and distinct queue-full and admission-timeout diagnostics. Reserve transports against the existing lease ledger and retain charges through cleanup; cancellation, retirement, and shutdown remove queued work without redispatch. Expose key-free admission timing and capacity notifications.
- fea134c: Accept OAuth authorization servers that do not advertise RFC 9207 response issuer support. The
  callback still requires an exact `iss` when support is advertised and rejects every mismatched
  `iss` value when one is returned.
- fea134c: Allow native OAuth clients to use RFC 8252 loopback HTTP redirect URIs throughout authorization and token exchange while continuing to reject non-loopback HTTP callbacks.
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

- fea134c: Preserve optional MCP tool fields by explicitly disabling provider strict-schema normalization in the AI SDK adapter. This prevents Responses API calls from requiring optional or mutually exclusive query options. Inputs and protected execution validation remain unchanged; consumers require no code changes.
- fea134c: Add an optional exact credential revision to the minimal OAuth auth provider. Pinned operations fail closed after rotation, and delayed concurrent authentication failures cannot refresh or adopt a replacement credential. Existing unpinned providers retain their binding-following behavior.
- fea134c: Accept successful legacy dynamic-registration responses that follow the MCP SDK schema while still rejecting conflicting security-sensitive metadata.
- fea134c: Enforce the RFC 6749 ASCII NQCHAR grammar for configured, discovered, registered, and returned
  OAuth scope tokens, while preserving valid punctuation such as commas. Token exchange now retains
  the pinned requested scope when the response omits it; refresh can retain a caller-supplied current
  scope, and both flows reject an explicit scope that widens the bound grant.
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
  - @nest-mcp/core@2.0.0
  - @nest-mcp/conformance@2.0.0

## 2.0.0-alpha.0

### Major Changes

- First prerelease of the 2.x line, built on the official MCP TypeScript SDK v2 and NestJS 12.
