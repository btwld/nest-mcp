---
"@nest-mcp/server": patch
---

Return a Bearer discovery challenge with configured resource metadata and scopes when a request has no Bearer credentials. Reserve token errors for actual Bearer attempts, in line with RFC 6750 section 3.1.
