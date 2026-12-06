---
"@nest-mcp/server": patch
---

Events: a stream opened with a `maxAgeMs` lookback no longer reports the requested cursor in its first `notifications/events/active`. An empty first read now reports the position the lookback moved to, and a read with events reports `null` (each event carries its own cursor), so a client that reconnects before the first event no longer receives events older than its lookback. The provider contract now says that an empty lookback read answers the cutoff, and the webhook registry contract says that the lookback applies once: queue the first read's occurrences, then persist its cursor.
