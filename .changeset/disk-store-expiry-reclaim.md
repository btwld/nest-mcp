---
"@nest-mcp/auth": patch
---

Keep `McpDiskOAuthStore.setIfAbsent` single-winner when several store instances or processes replace the same expired record. Expired records are now removed only under an exclusive per-record lock file, after re-reading them, so one instance can no longer unlink a replacement another instance just wrote. `get` and `sweep` remove expired records the same way, and `sweep` reclaims a lock left behind by a crashed holder after the orphan grace period.
