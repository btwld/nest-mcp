---
"@nest-mcp/gateway": minor
---

Authentication for gateway upstream connections.

**Static credentials.** `UpstreamConfig` accepts `headers`, `authProvider` (an MCP SDK
`OAuthClientProvider`) and `fetch` for the `streamable-http` and `sse` transports. They
authenticate the gateway's shared connection to the upstream, which aggregates the lists and
answers health checks.

**Per-caller credentials.** `callerCredentials` is a resolver called with the downstream caller
(`user`, `authInfo`, `sessionId`, `request`) and the upstream name. It returns the credentials for
that caller, for example headers carrying a token obtained with a token exchange. Tool calls,
resource reads, prompt gets and completions then run on a connection that carries only those
credentials, so the upstream sees the real caller.

- Per-caller connections live in a pool keyed by upstream, principal and credentials. It is filled
  on demand, evicts idle connections after `callerPool.idleTimeoutMs` (default 5 minutes), holds at
  most `callerPool.maxSize` connections per upstream (default 100) and is closed on shutdown.
- The resolver fails closed: a caller is refused when it throws or returns nothing. Returning
  `'shared'` uses the gateway's shared connection for that caller.
- The response cache keeps results obtained with a caller's credentials apart per principal and
  credentials, and sampling and elicitation requests on a caller's connection are forwarded to
  that caller only.

The access token a caller presents to the gateway is never forwarded to an upstream implicitly;
the MCP authorization specification forbids token passthrough. `callerTokenPassthrough()` is an
explicit opt-in for the one case where it is acceptable, a gateway and an upstream that share the
same audience.

Upstreams that set none of these options behave exactly as before. See the "Authentication"
section of the gateway upstreams guide.
