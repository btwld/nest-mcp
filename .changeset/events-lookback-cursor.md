---
"@nest-mcp/server": patch
---

Events: a stream opened with a `maxAgeMs` lookback no longer reports the requested cursor in its first `notifications/events/active`. An empty first read now reports the position the lookback moved to, and a read with events reports `null` (each event carries its own cursor), so a client that reconnects before the first event no longer receives events older than its lookback. The provider and webhook registry contracts now say that the lookback's cutoff is the cursor to answer and persist.
