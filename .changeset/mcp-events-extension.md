---
"@nest-mcp/server": minor
---

Add `@nest-mcp/server/events`: server support for the MCP Events extension (`io.modelcontextprotocol/events`). `createMcpEventsFeature` serves `events/list`, `events/poll`, `events/stream` (push over the request's SSE response, with heartbeats and wake-ups) and, with a webhook registry, `events/subscribe` and `events/unsubscribe` (derived subscription ids, `https:` and `whsec_` checks, signed endpoint verification). `sendMcpEventsWebhook`, `signMcpEventsWebhook` and `verifyMcpEventsWebhook` deliver and check Standard Webhooks signed messages.
