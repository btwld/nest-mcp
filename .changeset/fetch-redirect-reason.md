---
"@nest-mcp/auth": minor
---

Give a refused redirect its own reason on `McpDocumentFetchError`.

`createSsrfGuardedFetch` and `createStreamingSsrfGuardedFetch` (and a lease from `openGuardedFetch`) now reject a 3xx with reason `redirect` instead of the generic `network`. The messages are unchanged ("OAuth endpoints must not redirect." and "Guarded endpoints must not redirect."), so a caller can stop matching them and test `error.reason === "redirect"`. The CIMD resolver maps a custom document fetcher that throws this reason to `redirect-not-allowed`.

`McpDocumentFetchFailure`, exported from `@nest-mcp/auth/cimd`, gains the member `"redirect"`. Two things to check when upgrading:

- Code that treated `reason === "network"` as covering redirects no longer sees them there; add `"redirect"` where a refused redirect should be handled the same way.
- Code that handles the union exhaustively, such as a `switch` with a `never` check and no default branch or a `Record<McpDocumentFetchFailure, …>`, stops compiling until it handles `"redirect"`.
