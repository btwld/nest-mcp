---
"@nest-mcp/auth": minor
"@nest-mcp/nestjs": minor
---

Add first-party clients, loopback redirects on any port and the device authorization grant to the OAuth proxy.

- A registered `http:` loopback redirect on the IP literal `127.0.0.1` or `[::1]` now matches on any port, as RFC 8252 §7.3 requires; host, path and query still match exactly. `localhost` redirects still match exactly (RFC 8252 §8.3).
- `McpOAuthClient.firstParty` (registered clients only): no consent screen, and grants slide on every refresh instead of ending `ttl.grantSeconds` after consent. With host sign-in, the host's sign-in page must then ask the user to confirm (see `docs/security-and-oauth.md`).
- `describeHostSignIn(transactionId)` on the proxy and on `McpOAuthService`: the client, whether it is first-party, the scopes and the resource of a live host sign-in transaction, for the host's sign-in page.
- The device authorization grant (RFC 8628) with host-owned state: `deviceAuthorization` (an `McpDeviceAuthorizationProvider`, requires `hostSignIn`), `POST /oauth/device_authorization`, the `device_code` grant at `/oauth/token`, and `McpOAuthClient.deviceAuthorization` to allow it per client. In Nest, `oauth.proxy.deviceAuthorization` and the controller route.
- `McpOAuthService.verifyAccessToken(serverName, token)`, for a host that accepts the proxy's tokens outside the MCP endpoint.
