---
"@nest-mcp/auth": minor
"@nest-mcp/nestjs": minor
---

Add host-managed sign-in to the OAuth authorization-server proxy, for hosts whose identity provider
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
