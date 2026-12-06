---
"@nest-mcp/server": patch
---

Events: every `notifications/events/active` of a stream now carries a cursor a client can resume from without losing or repeating events, including after a `maxAgeMs` lookback. Before, the first one repeated the requested cursor even when the lookback had moved the start, so a client that reconnected with it could receive events older than its lookback. When events follow, the cursor is the provider's new optional `McpEventsReadResult.startCursor`, the position just before the first of them, falling back to the requested cursor. After an empty read that moved the start, it is the provider's cursor, which is the lookback's cutoff. A truncated later read is advertised the same way, so a drop before its events no longer loses them. The webhook registry contract now says that the lookback applies once: queue the first read's occurrences and then persist its cursor. A refresh of a stored subscription keeps its position.
