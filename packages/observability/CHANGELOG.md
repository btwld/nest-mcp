# @nest-mcp/observability

## 2.6.1

### Patch Changes

- @nest-mcp/core@2.6.1

## 2.6.0

### Patch Changes

- @nest-mcp/core@2.6.0

## 2.5.0

### Patch Changes

- @nest-mcp/core@2.5.0

## 2.4.1

### Patch Changes

- @nest-mcp/core@2.4.1

## 2.4.0

### Patch Changes

- @nest-mcp/core@2.4.0

## 2.3.1

### Patch Changes

- @nest-mcp/core@2.3.1

## 2.3.0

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

- fea134c: Add `McpFixedMemoryMetricsCollector`, a framework-neutral synchronous sink for the canonical batches
  emitted by `createMcpMetricsObserver`. It exposes immutable process snapshots, a fixed rolling
  window and duration histogram, bounded operation grouping, strict atomic batch parsing, and a
  fixed-label Prometheus representation without retaining identifiers, payloads, targets, or errors.
- fea134c: Bootstrap the Nest MCP v2 runtime, client, server, observability, gateway, and NestJS module packages.
- fea134c: Add a pure OAuth provisioning planner over captured discovery, public client provenance, and explicit host strategy order, plus a bounded challenge probe over host-admitted fetch. Hosts retain credential custody, browser consent, endpoint admission, atomic state transitions, and registration dispatch fences.

  Expose configurable duration histogram arithmetic with JSON-safe, geometry-checked snapshots and lossless sufficient-statistic merging. The fixed-memory collector now shares this arithmetic with durable consumers without selecting their persistence, dimensions, or telemetry policy.

### Patch Changes

- Updated dependencies [4ddbd56]
- Updated dependencies [fea134c]
  - @nest-mcp/core@2.0.0

## 2.0.0-alpha.0

### Major Changes

- First prerelease of the 2.x line, built on the official MCP TypeScript SDK v2 and NestJS 12.
