---
"@nest-mcp/auth": minor
"@nest-mcp/nestjs": minor
---

Token revocation and per-subject grant management for the OAuth authorization-server proxy.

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
