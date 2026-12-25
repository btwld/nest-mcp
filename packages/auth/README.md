# @nest-mcp/auth

Framework-neutral OAuth toolkit for [Model Context Protocol](https://modelcontextprotocol.io) v2
servers. It targets the stateless 2026-07-28 revision and builds on
`@modelcontextprotocol/{client,core,server}` v2 as peer dependencies.

It ships both the resource-server building blocks (Client ID Metadata Document resolution, token
storage, JWT issuing/verification) and the OAuth 2.1 authorization-server proxy (`McpOAuthProxy`:
authorize/consent/callback/token with two-tier PKCE, refresh rotation, and upstream token swap),
durable/encrypted stores, and RFC 8693 token exchange.

## Install

```sh
pnpm add @nest-mcp/auth @modelcontextprotocol/client@2 @modelcontextprotocol/core@2 @modelcontextprotocol/server@2
# jose is an optional peer, needed only for createJwksTokenVerifier
pnpm add jose
```

## Exports

| Entry       | Contents                                                                                                  |
| ----------- | --------------------------------------------------------------------------------------------------------- |
| `.`         | JWT key ring + issuer/verifier, proxy and JWKS `OAuthTokenVerifier`s, principal-claims projection, errors |
| `./cimd`    | Client ID Metadata Document resolver and the SSRF-hardened document, OAuth, and streaming fetchers        |
| `./stores`  | `McpOAuthStore` contract and the bounded in-memory implementation                                         |
| `./testing` | An ephemeral signing ring and access-token minter for tests                                               |

`./cimd` and `./stores` never import `@nest-mcp/server` or `@modelcontextprotocol/server`, so a
gateway or client host can adopt CIMD validation or the storage contract on its own.

## Client ID Metadata Documents

CIMD (SEP-991) replaces Dynamic Client Registration for 2026-07-28. A `client_id` is an HTTPS URL
whose document describes the client. Resolution is strict and SSRF-hardened:

```ts
import { createMcpClientIdMetadataResolver } from "@nest-mcp/auth/cimd";

const resolver = createMcpClientIdMetadataResolver({
	allowedHosts: [".apps.example.com"], // optional trust policy
	maxDocumentBytes: 8_192,
});

const metadata = await resolver.resolve("https://app.example.com/oauth/client.json");
```

- URL admission (before any network I/O): HTTPS only, path required, no dot-segments/fragment/userinfo,
  no query by default, bounded length, IP-literal and host-allowlist checks.
- The fetcher uses `node:https` with a connection-time `lookup` hook, so the addresses validated are
  exactly the addresses connected to — no DNS-rebinding window, no `undici` dependency. Redirects are
  never followed; loopback, private, link-local (incl. `169.254.169.254`), NAT64, 6to4, and
  IPv4-mapped IPv6 ranges are blocked.
- Successful documents are cached (LRU, TTL clamped, `no-store` honored). Failures are never cached;
  repeated failures open a per-host circuit breaker.

## Guarded outbound transports

Three fetchers share one scheme/host policy and one connect-time `lookup` hook, so a URL is judged
by identical rules whichever one carries it:

| Export                            | Body handling                          | Use for                                            |
| --------------------------------- | -------------------------------------- | -------------------------------------------------- |
| `createNodeDocumentFetcher`       | Buffered, hard byte cap                | CIMD documents                                     |
| `createSsrfGuardedFetch`          | Buffered (256 KiB), hard total timeout | OAuth discovery and token endpoints                |
| `createStreamingSsrfGuardedFetch` | Streamed `ReadableStream`              | MCP HTTP transports, including `text/event-stream` |

All three accept the same two policy switches, both fail-closed (unset preserves the historical
behavior — https only, any host outside the blocked ranges):

- `allowedHosts` — exact hostnames, compared after normalization (lowercased, one trailing dot
  removed, IPv6 brackets stripped). `normalizeGuardedHost` is exported for hosts that keep their own
  list.
- `allowLoopbackHttp` — permits `http:` to a host whose **every** resolved address is loopback
  (127.0.0.0/8 or `::1`); a mixed answer set still fails, `https:` keeps blocking loopback, and
  `::ffff:127.0.0.1` is deliberately not loopback. `isLoopbackAddress` is exported.

All three ask for an uncompressed response (`accept-encoding: identity`). A server that compresses
anyway has its body decoded if it used one of `gzip`, `deflate` (in the zlib format) or `br`, and
every byte limit counts the decoded bytes. A body in any other encoding, or in several, is returned
as it is. Requests carry the user agent `nest-mcp-auth` unless the caller sets one.

### Failure reasons

A guarded transport that refuses or fails a request throws `McpDocumentFetchError` (exported from
`@nest-mcp/auth/cimd`), whose `code` is `MCP_DOCUMENT_FETCH_FAILED` and whose `reason` says what
went wrong:

| `reason`           | Meaning                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------- |
| `insecure-url`     | Not an absolute URL, a scheme that is not admitted, or userinfo, a fragment or a query. |
| `blocked-address`  | The host is, or resolves to, a blocked address range.                                   |
| `host-not-allowed` | The host is outside `allowedHosts` or the admitted origin.                              |
| `redirect`         | The upstream answered with a 3xx.                                                       |
| `too-large`        | The response exceeds a byte limit.                                                      |
| `timeout`          | The request timed out, went idle or was aborted.                                        |
| `network`          | Any other failure: a failed lookup or connection, or an invalid upstream response.      |

`createSsrfGuardedFetch` and `createStreamingSsrfGuardedFetch` never follow a redirect and reject a
3xx with `redirect`. `createNodeDocumentFetcher` returns the 3xx status to its caller instead; the
CIMD resolver turns it into `redirect-not-allowed`. Reasons may be added in a minor release, so keep
a default branch when switching over `McpDocumentFetchFailure`.

```ts
import { McpDocumentFetchError } from "@nest-mcp/auth/cimd";

try {
	await guardedFetch(url);
} catch (error) {
	if (error instanceof McpDocumentFetchError && error.reason === "redirect") {
		// The endpoint tried to send the request elsewhere.
	}
	throw error;
}
```

### Streaming transport fetch

`createStreamingSsrfGuardedFetch` is a complete `FetchLike`, so it drops straight into
`McpHttpClientTransportDefinition.fetch` (or `StreamableHTTPClientTransport`'s `fetch`) with no cast:

```ts
import { createStreamingSsrfGuardedFetch } from "@nest-mcp/auth/cimd";

const fetch = createStreamingSsrfGuardedFetch({
	allowedHosts: ["mcp.example.com"],
	idleTimeoutMs: 300_000,
});
```

It keeps the connect-time DNS pinning, blocked-range predicate, SNI pinning, and forced
`accept-encoding: identity` of the buffering fetch, is `redirect: "manual"` by construction (a 3xx is
rejected with reason `redirect`, never followed), and hands back a live body:

- `maxResponseBytes` (default 4 MiB) is a running total for ordinary responses, also checked against
  a declared `Content-Length` before a byte is read.
- `maxSseEventBytes` (default 1 MiB) replaces it for `text/event-stream`: the budget is **per event**
  (CR/LF/CRLF framing, reset at each blank line) with no total cap, so a healthy session can stream
  for as long as it lives.
- `idleTimeoutMs` (default 5 minutes) bounds the gap between bytes while the body is being read.
- `maxSockets` (default 16) is how many connections may be open at once to one host; more requests
  wait for a free one. An open event stream holds its connection, so raise this for a fetch that many
  sessions with the same server share.

Any violation errors the stream and destroys the connection. Requests may carry the body shapes the
transport and the OAuth helpers send — a JSON string, `URLSearchParams`, raw bytes, `Blob`,
`FormData`, or a `ReadableStream`.

### Admit before you decrypt

For hosts that must reject an endpoint before unsealing the credential it would have carried,
admission is a separate step. `admitMcpHttpEndpoint` resolves and judges the endpoint once;
`openGuardedFetch` then binds a lease whose sockets replay only those pinned answers:

```ts
import { admitMcpHttpEndpoint, openGuardedFetch } from "@nest-mcp/auth/cimd";

const admitted = await admitMcpHttpEndpoint(endpoint, { allowedHosts, allowLoopbackHttp: false });
const { fetch, close } = openGuardedFetch(admitted); // decrypt the token only past this line
try {
	/* … */
} finally {
	await close();
}
```

Every request on the lease must stay on the admitted origin, and the record itself is not forgeable:
`openGuardedFetch` refuses an object this module did not admit.

## Tokens

Mint and verify RFC 9068 `at+jwt` access tokens with a key ring. EdDSA is the default so replicas and
resource servers share only a public key:

```ts
import {
	createMcpTokenKeyRing,
	generateMcpSigningKey,
	createMcpProxyTokenVerifier,
} from "@nest-mcp/auth";

const ring = createMcpTokenKeyRing({ keys: [generateMcpSigningKey("EdDSA")] });
const verifier = createMcpProxyTokenVerifier({
	ring,
	issuer: "https://mcp.example.com",
	resources: ["https://mcp.example.com/mcp"],
});
```

`verifier` satisfies the SDK `OAuthTokenVerifier` contract, so it drops straight into
`McpResourceServer` (or the Nest `oauth.resource` group). The verifier pins the signature algorithm
from the resolved key — never the token header — and projects only allowlisted `{sub, tid}` claims.

For servers fronting an external authorization server, `createJwksTokenVerifier` validates tokens
against a remote JWKS (requires `jose`).

## Storage

`McpOAuthStore` is a bounded, TTL-first contract that maps one-to-one onto Redis primitives
(`GET`/`SET EX`/`SET NX EX`/`GETDEL`/`DEL`) with no scan operations, so a distributed adapter needs
no API change. The optional `McpOAuthIndexedStore` face adds one listing operation,
`listByIndex(tag)`, for records written with an `index` tag (a Redis set per tag, or an indexed
column); the proxy needs it only to list a user's grants (`isMcpOAuthIndexedStore` tells whether a
store has it). Implementations compose:

- `McpMemoryOAuthStore` — bounded in-memory; rejects writes at capacity rather than evicting live
  records. Indexed.
- `McpDiskOAuthStore` — single-node filesystem persistence with an atomic, cross-process `take`.
  Indexed (a listing reads every record file).
- `withEncryptedValues(store, { keys })` — AES-256-GCM at rest with key rotation; the AEAD binds each
  ciphertext to its key id and storage key so records cannot be relocated. Indexed when the wrapped
  store is; tags stay in clear (the proxy's are hashes).

```ts
import { McpDiskOAuthStore, withEncryptedValues } from "@nest-mcp/auth/stores";

const store = withEncryptedValues(new McpDiskOAuthStore({ directory: "/var/lib/mcp-oauth" }), {
	keys: [{ id: "2026-02", secret: process.env.OAUTH_STORE_KEY! }],
});
```

## Authorization-server proxy

`McpOAuthProxy` fronts a real upstream IdP, holding upstream tokens server-side and minting its own
audience-scoped access tokens. The upstream leg reuses the official `@modelcontextprotocol/client`
OAuth helpers (discovery, PKCE, RFC 9207 `iss` validation) through `McpUpstreamAdapter`; provider
presets (`googleUpstream`, `githubUpstream`, `azureUpstream`, `genericUpstream`) supply the issuer,
scopes, and quirks. Compose it as a fetch facade with `McpOAuthServer`, or serve it in NestJS via
`McpOAuthControllerFor` and the `oauth.proxy` option group. See `docs/security-and-oauth.md` for the
threat model and the invariants it enforces.

Hosts whose sign-in is not a redirectable OAuth/OIDC server (a client-side identity SDK, a session login)
configure `hostSignIn` instead of an upstream: after consent the browser signs in on the host's own
page, and the host completes the transaction with `completeHostSignIn()`, which returns the proxy
callback URL carrying a single-use code bound to the transaction and its session cookie.

### First-party clients, loopback redirects and devices

- **Loopback redirects.** A registered `http:` redirect on the IP literal `127.0.0.1` or `[::1]`
  matches that redirect on any port (RFC 8252 §7.3), so a native app can bind whichever port is
  free. The host and path still match exactly; other redirects, `localhost` included (RFC 8252
  §8.3), match exactly.
- **First-party clients.** A registered client marked `firstParty: true` is the host's own app: it
  gets no consent screen (signing in is the approval), and its grants slide, each refresh renewing
  the grant for `ttl.grantSeconds`. Client ID metadata documents are self-asserted, so neither flag
  is honored for them. Without the consent screen, a host sign-in page that completes by itself
  would issue tokens to any local program that starts the flow: require one explicit user action
  for first-party transactions (`describeHostSignIn()` says whether a transaction is one).
- **Device authorization grant** (RFC 8628). With `hostSignIn`, configure `deviceAuthorization`, an
  `McpDeviceAuthorizationProvider`, and mark clients `deviceAuthorization: true`. The proxy serves
  `POST /oauth/device_authorization` (advertised as `device_authorization_endpoint`) and the
  `urn:ietf:params:oauth:grant-type:device_code` grant at `/oauth/token`; the host issues the codes,
  shows the verification page, records the user's decision and answers each poll, returning the
  approval once. The proxy then creates the grant and issues its own tokens.

### Revocation and authorized applications

The proxy serves RFC 7009 revocation at `POST /oauth/revoke`, advertised as `revocation_endpoint`.
Revoking a refresh token (or an access token issued to the grant's own client) ends its whole grant:
the grant's access tokens are refused at once and its refresh handles stop working. Unknown or
already-revoked tokens answer `200`, as the RFC requires.

For a host's own "authorized applications" page, `listGrants(subject)` returns the live grants of one
subject (grant id, client id and name, resource, scopes, `createdAt`, `expiresAt`, `lastUsedAt`) and
`revokeGrant(grantId, { subject })` revokes one of them. Listing needs an indexed token store:

```ts
const grants = await proxy.listGrants(user.subject);
const revoked = await proxy.revokeGrant(grants[0].grantId, { subject: user.subject }); // true
```

A process that only checks grants, such as an event delivery worker, needs neither the proxy nor its
keys. `McpOAuthGrantReader` returns the same list from the issuer and the store:

```ts
const reader = new McpOAuthGrantReader({ issuer: "https://mcp.example.com", tokenStore });
const grants = await reader.listGrants(user.subject);
```

## NestJS

The `@nest-mcp/nestjs` adapter consumes this package through the per-server `oauth` option group
(`oauth.resource` for resource-server protection, `oauth.proxy` for the authorization-server proxy).
See `@nest-mcp/nestjs` and `docs/security-and-oauth.md`.
