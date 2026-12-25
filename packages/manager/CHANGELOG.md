# @nest-mcp/manager

## 2.6.1

### Patch Changes

- @nest-mcp/client@2.6.1
  - @nest-mcp/core@2.6.1

## 2.6.0

### Patch Changes

- @nest-mcp/client@2.6.0
  - @nest-mcp/core@2.6.0

## 2.5.0

### Patch Changes

- @nest-mcp/client@2.5.0
  - @nest-mcp/core@2.5.0

## 2.4.1

### Patch Changes

- @nest-mcp/client@2.4.1
  - @nest-mcp/core@2.4.1

## 2.4.0

### Patch Changes

- @nest-mcp/client@2.4.0
  - @nest-mcp/core@2.4.0

## 2.3.1

### Patch Changes

- @nest-mcp/client@2.3.1
  - @nest-mcp/core@2.3.1

## 2.3.0

### Patch Changes

- @nest-mcp/client@2.3.0
  - @nest-mcp/core@2.3.0

## 2.2.0

### Patch Changes

- @nest-mcp/client@2.2.0
  - @nest-mcp/core@2.2.0

## 2.1.0

### Patch Changes

- @nest-mcp/client@2.1.0
  - @nest-mcp/core@2.1.0

## 2.0.0

### Major Changes

- 4ddbd56: First stable release of the 2.x line. The packages build on the v2 MCP TypeScript SDK, implement the `2026-07-28` protocol revision, target NestJS 12 and Node.js 22.13 or newer, and are ESM-only. From this release the line follows Semantic Versioning: no breaking changes to the public API within 2.x.

  The 1.x line stays available under a `1` version range (`@nest-mcp/server@1`, `@nest-mcp/client@1`, `@nest-mcp/gateway@1`). 2.x has a different package layout and API, so moving to it is a migration rather than an in-place upgrade.

### Minor Changes

- fea134c: Add `McpRuntimeOwnership`, a framework-neutral bounded coordinator for shared opaque runtime
  generations. Cooperative final release, force-retirement fencing, manager-retirement barriers,
  idempotent owner settlement, manager-close handling, aggregate cleanup failures, and key-free
  snapshots and errors let hosts delete projection-ownership bookkeeping without moving durable state
  or product policy into the SDK.
- fea134c: Add immediate bounded admission for concurrent isolated operations keyed by a host-owned connector identity. Preserve exclusive ordering across generations, cancellation, close-before-settlement, and quarantine after uncertain cleanup. Hosts must supply the same admission key to all isolated operations for a connector and explicitly authorize independent concurrency.
- fea134c: Add an explicit exclusive operation lease mode for non-pooled, close-before-settlement managed MCP
  runtimes, including same-generation conflict fencing and retirement coverage. Shared catalog refresh
  now waits for every parallel discovery request before releasing its lease, while exclusive refresh
  serializes those requests for minimal OAuth providers. The public docs identify `refreshCatalog`
  plus `digestMcpRuntimeCatalog` as the generic freshness/change boundary.
- fea134c: Add a published, framework-neutral manager for bounded dynamic MCP client generations, including
  deterministic draining, cleanup quarantine, key-free state lifecycle subscriptions, catalog and
  operation delegation, a lease-scoped client-runtime integration callback, and optional lifecycle
  observation for every managed client runtime.

  Expose a thin Nest adapter at `@nest-mcp/nestjs/manager` with synchronous and asynchronous module
  configuration, provider-token generation resolvers and observers, an injectable manager service,
  and deterministic module shutdown.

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

- fea134c: Add opt-in bounded FIFO admission for exclusive operations with `exclusiveContention: "queue"`.
  Concurrent callers each acquire fresh admitted transport material after prior cleanup, while the
  existing exclusive default remains fail-fast. Queue waiting shares the request deadline, respects
  caller cancellation, and is fenced by retirement, shutdown, and cleanup quarantine. Expose a global
  `maxQueuedOperations` bound and key-free queue diagnostics.

  Add `awaitCleanupOnCancel` to client lease acquisition. Exclusive manager operations select it so
  cancellation during acquisition drains their abandoned material before a queued operation starts;
  ordinary client acquisitions retain immediate, caller-local cancellation by default.

### Patch Changes

- fea134c: Preserve the waiting caller's async context when a different caller releases capacity and wakes transport allocation. Tenant context and request-local diagnostics remain attached to the admitted caller.
- fea134c: Add opt-in bounded concurrent admission across process and connector capacity, nullable connector ceilings, fair FIFO scheduling across connector keys, and distinct queue-full and admission-timeout diagnostics. Reserve transports against the existing lease ledger and retain charges through cleanup; cancellation, retirement, and shutdown remove queued work without redispatch. Expose key-free admission timing and capacity notifications.
- fea134c: Expose an awaited admitted-generation onConnected hook with the immutable negotiated state so hosts can retain connection observations without extending runtime leases or probing twice.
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
  - @nest-mcp/core@2.0.0
  - @nest-mcp/client@2.0.0

## 2.0.0-alpha.0

### Major Changes

- First prerelease of the 2.x line, built on the official MCP TypeScript SDK v2 and NestJS 12.
