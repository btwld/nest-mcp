# @nest-mcp/conformance

## 2.6.1

## 2.6.0

## 2.5.0

## 2.4.1

## 2.4.0

## 2.3.1

## 2.3.0

## 2.2.0

## 2.1.0

## 2.0.0

### Major Changes

- 4ddbd56: First stable release of the 2.x line. The packages build on the v2 MCP TypeScript SDK, implement the `2026-07-28` protocol revision, target NestJS 12 and Node.js 22.13 or newer, and are ESM-only. From this release the line follows Semantic Versioning: no breaking changes to the public API within 2.x.

  The 1.x line stays available under a `1` version range (`@nest-mcp/server@1`, `@nest-mcp/client@1`, `@nest-mcp/gateway@1`). 2.x has a different package layout and API, so moving to it is a migration rather than an in-place upgrade.

### Minor Changes

- fea134c: Added bounded hostile-value capture and canonical catalog digests, so hosts stop hand-rolling both
  around the canonicalizer. `canonicalizeMcpConformanceValue` enforces only its own fixed ceilings and
  walks a hostile shape on the way there; `captureMcpConformanceValue(value, limits)` refuses the
  shape instead, copying an untrusted value into deep-frozen, null-prototype JSON data under
  caller-supplied bounds and rejecting proxies, accessor and non-enumerable properties, symbol keys,
  sparse or subclassed arrays, exotic prototypes, cycles, and non-finite numbers.
  `captureMcpToolArguments` layers a bounded argument record on it with predictive byte accounting
  that is cross-checked against the canonicalizer's exact output byte length. Bounds resolve through
  `resolveMcpConformanceCaptureLimits` against `MCP_CONFORMANCE_DEFAULT_CAPTURE_LIMITS` and
  `MCP_CONFORMANCE_HARD_CAPTURE_LIMITS`, and a refusal is an `McpConformanceCaptureError` carrying a
  structural `code` that never quotes the rejected value.

  `digestMcpRuntimeCatalog(snapshot, { domain, toolSchemaDomain, limits })` returns one
  `catalogFingerprint` plus a per-tool `schemaDigest` so a management path and a serving path can
  compare the same surface. The snapshot is typed structurally by its `tools`, `resources`,
  `resourceTemplates`, and `prompts` collections, keeping the kernel free of a runtime dependency.
  Discovery order never reaches a digest — each collection sorts on its identity with a canonical-form
  tiebreak — and a repeated identity is refused rather than silently collapsed. `fingerprintMcpConformanceValue`'s
  domain rule now also validates both caller-supplied digest domains, and the new
  `toMcpConformanceFingerprintHex` renders a `sha256:<base64url>` fingerprint as 64 lowercase
  hexadecimal characters for digest columns that check a fixed-width hexadecimal form.

- fea134c: Added a bounded, lossy `tools/call` result projection. Text stays text under per-block and shared
  UTF-8 budgets, non-text blocks become descriptor-only summaries, and structured content is rebuilt
  as frozen null-prototype JSON under fixed hard ceilings. Hostile or unrepresentable values are
  dropped from that enumerable string-key JSON surface without invoking getters and make the immutable
  result explicitly `truncated`. Symbol and non-enumerable state is ignored outside the wire surface,
  and every retained string is copied so a short projection cannot pin a hostile source string.
- fea134c: Scoped the package to what it actually does and dropped the dead CI-regression half. The manifest
  description and keywords now state runtime integrity and safety probing for third-party MCP servers
  instead of conformance testing, and the README opens by disclaiming any relationship to the official
  `@modelcontextprotocol/conformance` spec-compliance suite: this kernel runs bounded, read-only
  probes against a server you do not control and supplies the canonicalization, bounded-capture, and
  catalog-fingerprinting primitives that detect catalog drift and refuse hostile payloads. It asserts
  nothing about the MCP specification.

  `compareMcpConformanceReports` and `toMcpConformanceJUnit` are removed with their types
  (`McpConformanceReportComparison`, `McpConformanceComparableReportComparison`,
  `McpConformanceIncomparableReportComparison`, `McpConformanceComparisonVerdict`,
  `McpConformanceCheckChange`), along with the now-unreachable `maxJunitBytes` entry in
  `MCP_CONFORMANCE_DEFAULT_LIMITS` and `MCP_CONFORMANCE_HARD_LIMITS`. Baseline-versus-candidate
  comparison and JUnit projection belong to a release pipeline, not to a runtime integrity kernel, and
  no caller in this repository used either. Plan execution, immutable reports, fingerprints, capture,
  catalog digests, and bounded JSON parsing and serialization are unchanged.

  `descriptor.subject` keeps its name — the control-plane API response contract and its web client
  both read it — and now carries a schema doc comment stating what it records: the build of the
  observing client that produced the report, never the observed target, which is `descriptor.target`.

- fea134c: Add bounded OAuth storage snapshot parsers, passive catalog inspection, and exact tool catalog preparation so hosts can consume shared MCP mechanics without reimplementing them.

  The client OAuth surface parses authorities, authorization transactions (including authority-digest verification), and bootstrap discovery results as detached immutable values. Parsing performs no network I/O and does not replace host endpoint admission, credential encryption, callback/session binding, expiry, or atomic transaction consumption.

  The client provides fresh bounded raw discovery on an already acquired runtime and a per-run inspection target. Conformance provides seven passive discovery checks, ambiguity-first tool selection, exact definition capture, and domain-separated input/output schema identities. The conformance kernel remains independent of the SDK, client, manager, Nest, and product state; the client reuses its existing bounded capture implementation.

  Manager refresh retains official SDK aggregation, cache population, and protocol filtering. Passive inspection intentionally inspects raw definitions and does not populate that execution cache.

- fea134c: Add a behavioral options argument to `captureMcpConformanceValue` and `captureMcpToolArguments`.
  `undefinedPolicy: "reject"` now refuses undefined values at any depth, while the default `"json"`
  policy preserves the existing object-omission and array-to-null behavior.
- fea134c: Add a framework-neutral conformance runner with bounded immutable reports, explicit side-effect gating, semantic baseline comparison, stable fingerprints, and JSON/JUnit export.

### Patch Changes

- fea134c: Expose report schemas, immutable types and JSON validation through the browser-safe `/report` subpath. Use standard UTF-8 encoding without Node globals while preserving report size and consistency checks.
- fea134c: Use bounded native byte counting and detached UTF-16 copies for fitted MCP result strings. Preserve Unicode, lone surrogates, truncation budgets, and all result validation; avoid character-by-character rebuilding of large accepted results. No API changes.

## 2.0.0-alpha.0

### Major Changes

- First prerelease of the 2.x line, built on the official MCP TypeScript SDK v2 and NestJS 12.
