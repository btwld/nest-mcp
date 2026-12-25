# @nest-mcp/auth

## 2.6.1

### Patch Changes

- ce5259d: Make the guarded transports handle protocol switches and compressed responses.

  - A server that answers `101 Switching Protocols` now fails the request with reason `network`. The request never settled before, even after its signal was aborted or its timeout passed.
  - A body compressed with one of `gzip`, `deflate` or `br` is decoded, although the transports ask for `identity`. Byte limits count the decoded bytes. A caller that decoded such a body itself must stop doing so.
  - `createSsrfGuardedFetch` and `createStreamingSsrfGuardedFetch` send the user agent `nest-mcp-auth` when the caller sets none, as the document fetcher already did.
  - `createStreamingSsrfGuardedFetch` accepts `maxSockets`, the number of connections open at once to one host. The default stays 16.
  - Aborting a request to `createStreamingSsrfGuardedFetch` while its body is still arriving fails the read with reason `timeout`. An abort just after the response arrived could give an empty body instead, and one during an uncompressed body reported `network`.

- f3e9268: Add `McpOAuthGrantReader`, which lists a subject's live grants from the issuer and the token store alone, so a process that only checks grants needs none of the proxy's signing keys or secrets.
- @nest-mcp/core@2.6.1
  - @nest-mcp/server@2.6.1

## 2.6.0

### Patch Changes

- Updated dependencies [5d04818]
  - @nest-mcp/server@2.6.0
  - @nest-mcp/core@2.6.0

## 2.5.0

### Minor Changes

- b9f477d: Give a refused redirect its own reason on `McpDocumentFetchError`.

  `createSsrfGuardedFetch` and `createStreamingSsrfGuardedFetch` (and a lease from `openGuardedFetch`) now reject a 3xx with reason `redirect` instead of the generic `network`. The messages are unchanged ("OAuth endpoints must not redirect." and "Guarded endpoints must not redirect."), so a caller can stop matching them and test `error.reason === "redirect"`. The CIMD resolver maps a custom document fetcher that throws this reason to `redirect-not-allowed`.

  `McpDocumentFetchFailure`, exported from `@nest-mcp/auth/cimd`, gains the member `"redirect"`. Two things to check when upgrading:

  - Code that treated `reason === "network"` as covering redirects no longer sees them there; add `"redirect"` where a refused redirect should be handled the same way.
  - Code that handles the union exhaustively, such as a `switch` with a `never` check and no default branch or a `Record<McpDocumentFetchFailure, …>`, stops compiling until it handles `"redirect"`.

### Patch Changes

- @nest-mcp/core@2.5.0
  - @nest-mcp/server@2.5.0

## 2.4.1

### Patch Changes

- Updated dependencies [739dd2b]
  - @nest-mcp/server@2.4.1
  - @nest-mcp/core@2.4.1

## 2.4.0

### Minor Changes

- bbbc766: Add first-party clients, loopback redirects on any port and the device authorization grant to the OAuth proxy.

  - A registered `http:` loopback redirect on the IP literal `127.0.0.1` or `[::1]` now matches on any port, as RFC 8252 §7.3 requires; host, path and query still match exactly. `localhost` redirects still match exactly (RFC 8252 §8.3).
  - `McpOAuthClient.firstParty` (registered clients only): no consent screen, and grants slide on every refresh instead of ending `ttl.grantSeconds` after consent. With host sign-in, the host's sign-in page must then ask the user to confirm (see `docs/security-and-oauth.md`).
  - `describeHostSignIn(transactionId)` on the proxy and on `McpOAuthService`: the client, whether it is first-party, the scopes and the resource of a live host sign-in transaction, for the host's sign-in page.
  - The device authorization grant (RFC 8628) with host-owned state: `deviceAuthorization` (an `McpDeviceAuthorizationProvider`, requires `hostSignIn`), `POST /oauth/device_authorization`, the `device_code` grant at `/oauth/token`, and `McpOAuthClient.deviceAuthorization` to allow it per client. In Nest, `oauth.proxy.deviceAuthorization` and the controller route.
  - `McpOAuthService.verifyAccessToken(serverName, token)`, for a host that accepts the proxy's tokens outside the MCP endpoint.

### Patch Changes

- @nest-mcp/core@2.4.0
  - @nest-mcp/server@2.4.0

## 2.3.1

### Patch Changes

- Updated dependencies [a8790b6]
  - @nest-mcp/server@2.3.1
  - @nest-mcp/core@2.3.1

## 2.3.0

### Patch Changes

- Updated dependencies [6da2242]
  - @nest-mcp/server@2.3.0
  - @nest-mcp/core@2.3.0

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

- @nest-mcp/core@2.2.0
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

- @nest-mcp/core@2.1.0
  - @nest-mcp/server@2.1.0

## 2.0.0

### Major Changes

- 4ddbd56: First stable release of the 2.x line. The packages build on the v2 MCP TypeScript SDK, implement the `2026-07-28` protocol revision, target NestJS 12 and Node.js 22.13 or newer, and are ESM-only. From this release the line follows Semantic Versioning: no breaking changes to the public API within 2.x.

  The 1.x line stays available under a `1` version range (`@nest-mcp/server@1`, `@nest-mcp/client@1`, `@nest-mcp/gateway@1`). 2.x has a different package layout and API, so moving to it is a migration rather than an in-place upgrade.

### Minor Changes

- fea134c: Expose the synchronous guarded host policy from `@nest-mcp/auth/cimd` so hosts can apply the SDK's
  canonical scheme, host-allowlist, and address rules before performing durable work. Guarded fetch
  leases now preserve the admission-time `allowQuery` policy instead of permitting query strings for
  every admitted endpoint.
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

- fea134c: Add durable/encrypted OAuth storage and RFC 8693 token exchange to the authorization-server proxy.

  - **Encrypted store decorator** (`withEncryptedValues`): AES-256-GCM at rest with a 12-byte IV and an
    AEAD binding of `version|keyId|storageKey`, so a record cannot be relocated to a different key or
    storage slot. Multi-key rotation (first key writes, all decrypt); an unknown key id or failed tag
    surfaces as a missing record — never plaintext, never a thrown error.
  - **Disk store** (`McpDiskOAuthStore`): single-node filesystem persistence with per-record TTL,
    atomic writes, a cross-process atomic `take` via `rename`, path-traversal- and collision-safe key
    hashing, and a `sweep()` maintenance pass. Compose it under `withEncryptedValues` for
    confidentiality at rest.
  - **RFC 8693 token exchange**: `McpOAuthProxy` handles
    `grant_type=urn:ietf:params:oauth:grant-type:token-exchange` as its own STS — a confidential,
    authenticated client exchanges a proxy-minted `subject_token` for a new access token scoped to a
    configured `resource` with a subset of the grant's scopes (no refresh token). Advertised in
    authorization-server metadata.

  Retires the "persistent OAuth token stores" and "token exchange" items from the CHANGELOG roadmap.
  Adversarially reviewed (18 confirmed findings, incl. a disk `setIfAbsent` race, a token-exchange
  scope re-widening, and an exchange-chain lifetime extension); all fixed before merge — the disk store
  now serializes same-key writers and uses `link`-based creation, encrypted values pin a 128-bit auth
  tag and offer a fail-closed `strict` mode, and exchange binds scope to the presented token, clamps
  the issued token's lifetime to the subject token's, and keeps the target within the grant's resource.

- fea134c: Add a transport-grade streaming SSRF-guarded fetch and give the existing guarded transports an
  exact host allowlist and a loopback-http door.

  `createStreamingSsrfGuardedFetch` is a complete `FetchLike` — it drops into
  `McpHttpClientTransportDefinition.fetch` with no cast — that keeps the connect-time DNS pinning,
  blocked-range predicate, SNI pinning, and forced `accept-encoding: identity` of
  `createSsrfGuardedFetch` while handing back a live `ReadableStream`, which is what a long-lived
  `text/event-stream` MCP session needs and the buffering fetch structurally cannot serve. Redirects
  are manual by construction and any 3xx is rejected. `maxResponseBytes` (4 MiB) meters ordinary
  bodies as a running total and against a declared `Content-Length`; `text/event-stream` swaps it for
  a per-event `maxSseEventBytes` budget (1 MiB, CR/LF/CRLF framing, reset at each blank line) with no
  total cap, plus an `idleTimeoutMs` gap between bytes. A violation errors the stream and destroys the
  connection. Zero new runtime dependencies — it is built on `node:https`/`node:http` like the
  existing guarded fetch.

  `admitMcpHttpEndpoint` and `openGuardedFetch` split admission from the connection so a host can
  reject an endpoint before decrypting the credential it would have sent; the lease replays only the
  answers pinned at admission and confines every request to the admitted origin.

  `createSsrfGuardedFetch` and `createNodeDocumentFetcher` gain the shared `allowedHosts` (exact match
  after normalization) and `allowLoopbackHttp` (permits `http:` only to a host whose every resolved
  address is loopback) options; both are fail-closed, so existing callers see no behavior change.
  Also exported: `normalizeGuardedHost`, `isLoopbackAddress`, `McpGuardedHostPolicyOptions`,
  `McpResolvedAddress`, and the `MCP_STREAM_*` fence constants. `McpDocumentFetchFailure` gains a
  `host-not-allowed` reason, which CIMD resolution maps to the existing `host-not-allowed` failure.

### Patch Changes

- fea134c: Keep `McpDiskOAuthStore.setIfAbsent` single-winner when several store instances or processes replace the same expired record. Expired records are now removed only under an exclusive per-record lock file, after re-reading them, so one instance can no longer unlink a replacement another instance just wrote. `get` and `sweep` remove expired records the same way, and `sweep` reclaims a lock left behind by a crashed holder after the orphan grace period.
- fea134c: Match the IPv4 special-purpose exclusions of the guarded fetchers to their actual `/24` blocks (`192.0.0.0/24`, `192.0.2.0/24`, `192.88.99.0/24`, `198.51.100.0/24`, `203.0.113.0/24`). The check previously compared only the first two octets and refused the whole surrounding `/16`, which made public hosts such as `192.0.78.24` unreachable even when explicitly allowed.
- Updated dependencies [fea134c]
- Updated dependencies [4ddbd56]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
- Updated dependencies [fea134c]
  - @nest-mcp/server@2.0.0
  - @nest-mcp/core@2.0.0

## 2.0.0-alpha.0

### Major Changes

- First prerelease of the 2.x line, built on the official MCP TypeScript SDK v2 and NestJS 12.
