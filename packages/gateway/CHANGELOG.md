# @nest-mcp/gateway

## 2.6.1

### Patch Changes

- @nest-mcp/client@2.6.1
  - @nest-mcp/core@2.6.1
  - @nest-mcp/server@2.6.1

## 2.6.0

### Patch Changes

- Updated dependencies [5d04818]
  - @nest-mcp/server@2.6.0
  - @nest-mcp/client@2.6.0
  - @nest-mcp/core@2.6.0

## 2.5.0

### Patch Changes

- @nest-mcp/client@2.5.0
  - @nest-mcp/core@2.5.0
  - @nest-mcp/server@2.5.0

## 2.4.1

### Patch Changes

- Updated dependencies [739dd2b]
  - @nest-mcp/server@2.4.1
  - @nest-mcp/client@2.4.1
  - @nest-mcp/core@2.4.1

## 2.4.0

### Patch Changes

- @nest-mcp/client@2.4.0
  - @nest-mcp/core@2.4.0
  - @nest-mcp/server@2.4.0

## 2.3.1

### Patch Changes

- Updated dependencies [a8790b6]
  - @nest-mcp/server@2.3.1
  - @nest-mcp/client@2.3.1
  - @nest-mcp/core@2.3.1

## 2.3.0

### Patch Changes

- Updated dependencies [6da2242]
  - @nest-mcp/server@2.3.0
  - @nest-mcp/client@2.3.0
  - @nest-mcp/core@2.3.0

## 2.2.0

### Patch Changes

- @nest-mcp/client@2.2.0
  - @nest-mcp/core@2.2.0
  - @nest-mcp/server@2.2.0

## 2.1.0

### Patch Changes

- @nest-mcp/client@2.1.0
  - @nest-mcp/core@2.1.0
  - @nest-mcp/server@2.1.0

## 2.0.0

### Major Changes

- 4ddbd56: First stable release of the 2.x line. The packages build on the v2 MCP TypeScript SDK, implement the `2026-07-28` protocol revision, target NestJS 12 and Node.js 22.13 or newer, and are ESM-only. From this release the line follows Semantic Versioning: no breaking changes to the public API within 2.x.

  The 1.x line stays available under a `1` version range (`@nest-mcp/server@1`, `@nest-mcp/client@1`, `@nest-mcp/gateway@1`). 2.x has a different package layout and API, so moving to it is a migration rather than an in-place upgrade.

### Minor Changes

- fea134c: Add process-local dynamic gateway topology with revision-fenced attach, detach, and atomic replace
  operations. Dynamic gateways advertise list-change support from an empty topology while retaining
  collision-free tool, prompt, resource, and resource-template routing.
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

- fea134c: Add authorization-safe per-request tool catalog exposure for Nest servers and exact method- or
  operation-specific transform helpers for client and gateway middleware. Manual input-required
  client calls now expose their continuation result in method-keyed and high-level return types.

### Patch Changes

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

- fea134c: Support explicit tools-only gateway composition with local MCP handlers on one authenticated server. Gateway and native tool policies remain independent, SDK registrations reject exact name collisions, and local prompts/resources retain their handlers.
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
  - @nest-mcp/server@2.0.0
  - @nest-mcp/core@2.0.0
  - @nest-mcp/client@2.0.0

## 2.0.0-alpha.0

### Major Changes

- First prerelease of the 2.x line, built on the official MCP TypeScript SDK v2 and NestJS 12.
