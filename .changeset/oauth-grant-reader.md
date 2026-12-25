---
"@nest-mcp/auth": patch
---

Add `McpOAuthGrantReader`, which lists a subject's live grants from the issuer and the token store alone, so a process that only checks grants needs none of the proxy's signing keys or secrets.
