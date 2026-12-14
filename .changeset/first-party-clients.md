---
"@nest-mcp/auth": minor
"@nest-mcp/nestjs": minor
---

Add first-party clients, loopback redirects on any port and the device authorization grant to the OAuth proxy.

- A registered `http:` loopback redirect (`127.0.0.1`, `[::1]`, `localhost`) now matches on any port, as RFC 8252 §7.3 requires; host, path and query still match exactly.
- `McpOAuthClient.firstParty` (registered clients only): no consent screen, and grants slide on every refresh instead of ending `ttl.grantSeconds` after consent.
- The device authorization grant (RFC 8628) with host-owned state: `deviceAuthorization` (an `McpDeviceAuthorizationProvider`, requires `hostSignIn`), `POST /oauth/device_authorization`, the `device_code` grant at `/oauth/token`, and `McpOAuthClient.deviceAuthorization` to allow it per client. In Nest, `oauth.proxy.deviceAuthorization` and the controller route.
- `McpOAuthService.verifyAccessToken(serverName, token)`, for a host that accepts the proxy's tokens outside the MCP endpoint.
