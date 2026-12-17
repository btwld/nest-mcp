---
"@nest-mcp/server": minor
"@nest-mcp/nestjs": minor
---

Authorize resource subscriptions, and give the Events extension hooks for the caller check, argument validation and subscription matching.

- `McpServerDefinition.resourceSubscriptionAuthorization` (a provider token on a Nest server definition) decides which resource URIs a `subscriptions/listen` request may subscribe to, before the stream opens. A denial, a thrown error or a malformed decision answers HTTP 403 with a JSON-RPC error and reports a `request:rejected` runtime event. Without the option nothing changes: every listen is served.
- `createMcpEventsFeature({ authorize })` runs before the provider for `events/list`, `events/poll`, `events/subscribe` and `events/unsubscribe`, and before every read of an `events/stream`, so a caller whose access is withdrawn receives `terminated`.
- `createMcpEventsFeature({ argumentsSchema })` validates a subscription's arguments with a Standard Schema; a failure is `InvalidParams` with the issues, and the provider, the webhook registry, `authorize` and `matches` receive the schema's output. Webhook subscription ids stay derived from the arguments as sent.
- `createMcpEventsFeature({ matches })` leaves out of polls and streams the occurrences that do not belong to a subscription; `mcpEventMatchesArguments` compares arguments with the occurrence's `data`.

New type exports: `McpResourceSubscriptionAuthorizationPolicy`, `McpResourceSubscriptionInput`, `McpEventsAuthorizationRequest`.
