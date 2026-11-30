---
"@nest-mcp/gateway": patch
---

Two fixes for proxied tool calls.

**Response cache key.** `ResponseCacheService.buildKey` built the key from the top-level
argument names only: nested properties were left out, so calls that differed only in a nested
argument (`{ filter: { owner: 'a' } }` and `{ filter: { owner: 'b' } }`) shared one cache entry
and the second caller got the first caller's result. The key now covers the whole argument
object at every depth and does not depend on property order at any depth. Array order still
matters. Keys of calls with flat arguments are unchanged; keys of calls with nested arguments
change, so a key passed to `invalidate()` or a pattern passed to `invalidateByPattern()` that
was written against the old form of such a key has to be updated.

**Policy context.** The tools the gateway registers from its upstreams now pass the caller to
the policy engine: `userId` from `ctx.user.id`, `roles` from `ctx.user.roles`, and `scopes` from
`ctx.user.scopes` or, when the user has none, from the verified token. Before, no context was
passed, so a rule with `roles`, `scopes` or `userMatch` never matched a proxied tool call and
was skipped.

This can change the effect of an existing configuration. Rules with `roles`, `scopes` or
`userMatch` start matching the callers they name: an `allow` rule that was skipped now lets
those callers through, and a `deny` or `require_approval` rule that was skipped now stops them.
Review such rules before upgrading. Rules without these three properties, and gateways without
authentication, behave as before.
