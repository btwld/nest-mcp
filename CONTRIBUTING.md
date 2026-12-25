# Contributing

This branch carries the 2.x line. The 1.x line, built on the v1 MCP TypeScript SDK, is maintained
on the [`v1`](https://github.com/btwld/nest-mcp/tree/v1) branch with its own tooling and release
workflow; send 1.x fixes there.

Nest MCP is an ESM-only pnpm workspace targeting Node.js `>=22.13.0`, stable NestJS 12, TypeScript 7, and the official MCP TypeScript SDK v2.

## Set up the workspace

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm run check
pnpm run test
pnpm run build
```

Use the exact pnpm version declared in `package.json`. Do not edit the vendored projects under `references/`; they are research inputs and are excluded from published packages.

## Package boundaries

- `core` must remain free of NestJS and official MCP SDK runtime dependencies.
- `client` imports client-side official SDK surfaces only.
- `manager` owns dynamic generation lifecycle without importing product connection records.
- `conformance` owns bounded plan/report semantics without importing Nest, MCP SDK, client,
  manager, or product code.
- `server` imports server and hosting-adapter surfaces only.
- `apps` owns generic direct-server Apps metadata and capability composition without importing
  NestJS, gateway, browser bridge, or product adapter packages.
- `gateway` may compose client and server packages but must not move routing or token policy into core.
- `nestjs` owns Nest decorators, discovery, DI, and application lifecycle—not protocol behavior.

Avoid dependency cycles. Internal runtime dependencies use `workspace:^`; official SDK and Nest packages exposed through public APIs remain peer dependencies with exact workspace development pins.

## TypeScript and API style

- Use ESM, named exports, explicit package export maps, and `.ts` extensions for relative source imports.
- Use `import type` where imports are type-only.
- Keep strict TypeScript enabled. Do not introduce `any` to bridge an SDK boundary; validate `unknown` or add a typed adapter.
- Prefer discriminated unions and immutable inputs for public runtime contracts.
- Preserve cancellation signals and primary errors across middleware.
- Keep decorated Nest classes in the Nest package so framework-neutral packages stay portable.
- Add an explicit tsdown entry and package export for every public subpath. Do not rely on deep imports.

Public API changes require tests, documentation, and a Changeset. Consumer-visible behavior pins should compare against literal expected values rather than importing the value being tested.

## Tests

```sh
pnpm run test
pnpm run test:coverage
pnpm run verify:pack
pnpm run verify:attw
```

Tests should be deterministic and avoid external services in the default suite. Prefer official in-process transports or a handler-backed `fetch` for client/server integration tests. Close clients before handlers, registries, or Nest applications so in-flight exchanges cannot leak between tests.

Add coverage at the boundary where behavior is observable:

- core middleware order, re-entry, authorization, cancellation, and observer isolation;
- client connection state, discovery freshness, auth retry, and transport ownership;
- server per-request construction, feature registration, resource authentication, and shutdown;
- gateway routing, name collisions, capability projection, and credential separation;
- Nest discovery, module configuration, provider lifecycles, and Express/Fastify mounting.

Any test that needs Postgres, Redis, a broker, or a live identity provider must live in a separately named opt-in suite and fail clearly when its required environment is selected but unavailable.

## Documentation and security

Update the relevant file under `docs/` whenever a change affects state ownership, auth, middleware order, telemetry fields, or deployment assumptions. Never put real tokens, client secrets, internal URLs, or captured MCP payloads in tests or documentation.

Report vulnerabilities through the process in [SECURITY.md](SECURITY.md), not a public issue.

## Changesets

Add a Changeset for every publishable change:

```sh
pnpm changeset
```

The ten packages release as one fixed group: every release publishes all of them at the same version, and the largest bump among the pending Changesets decides it. Use `patch`, for a compatible addition to the public API too: releases stay on the current minor line. A `minor` or `major` is a maintainer's decision, so ask before adding one. Explain migration requirements in the summary.

## Releasing

Changesets on `main` make the release workflow push the version bump to `changeset-release/main`.
GitHub Actions may not open pull requests in this repository, so the run then fails on purpose
and its summary links to the pull request to open by hand; its checks run once a maintainer opens
it. Merging it publishes through npm Trusted Publishing (OIDC, with provenance), tags every
package, and creates GitHub releases. The
guarded publisher refuses to run outside GitHub Actions on `main`, from a dirty worktree, with a
version set outside the Changesets fixed group, or with a prerelease identifier that disagrees with
`.changeset/pre.json`.

The publisher releases one package at a time and waits up to twenty minutes for npm to make each
version installable. If a run still fails partway, rerun it: packages already at the target version
are skipped, a version npm is still finalizing is awaited rather than published again, and the rest
are published.

### One-time npm bootstrap

npm only lets maintainers configure a trusted publisher after a package exists. `@nest-mcp/client`,
`@nest-mcp/server`, and `@nest-mcp/gateway` already exist from the 1.x line and keep their
publishers; the other seven names are new and need one manual publish before the first 2.x release
pull request is merged. Until then the release workflow stops at the first new name and publishes
nothing.

Publish the seven names once, interactively, from a clean checkout of `main` taken before that
release pull request is merged. The manifests there still carry the placeholder version
`2.0.0-alpha.0`, so the real `2.0.0` stays free for the workflow to publish with provenance:

```sh
pnpm run verify
for PKG in core manager conformance apps observability auth nestjs; do
  (cd "packages/$PKG" && pnpm publish --access public --tag bootstrap --provenance=false)
done
```

Use pnpm here because it rewrites internal `workspace:^` ranges in the published manifests. Complete
npm's browser or two-factor flow locally; never add an npm token to this repository. The placeholder
is not meant to be installed: it exists only so the names exist.

Then bind each package to the routine release workflow. A package that already has this publisher
reports it and is left as it is. Do not pass an environment: the workflow job declares none, and the
1.x release workflow on `v1` shares the same publishers:

```sh
for PKG in @nest-mcp/core @nest-mcp/client @nest-mcp/manager @nest-mcp/conformance @nest-mcp/server @nest-mcp/apps @nest-mcp/auth @nest-mcp/observability @nest-mcp/gateway @nest-mcp/nestjs; do
  npm trust github "$PKG" \
    --file release.yml \
    --repository btwld/nest-mcp \
    --allow-publish \
    --yes
done
```

After this bootstrap, all publication must use the GitHub release workflow. Once `2.0.0` is on npm,
retire the placeholder so it cannot be mistaken for a release:

```sh
for PKG in core manager conformance apps observability auth nestjs; do
  npm deprecate "@nest-mcp/$PKG@2.0.0-alpha.0" "Placeholder used to register the package name. Install 2.0.0 or later."
  npm dist-tag rm "@nest-mcp/$PKG" bootstrap
done
```

## Pull requests

Before requesting review:

1. Run `pnpm run check` and `pnpm run test`.
2. Run `pnpm run verify:pack` for export-map and packed-package validation.
3. Add or update a Changeset.
4. Update documentation and examples.
5. Confirm generated output, coverage, local environment files, and vendored references are not included.
