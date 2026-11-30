# Policies

The policy engine controls access to tools by evaluating rules against tool names and the caller's identity, roles, and scopes. Policies apply to tool calls. They do not filter the tool list, and they do not apply to resources or prompts.

## Configuration

Policies are configured via the `policies` option in `McpGatewayOptions`:

```typescript
import { McpGatewayModule } from '@nest-mcp/gateway';

McpGatewayModule.forRoot({
  server: { name: 'my-gateway', version: '1.0.0' },
  upstreams: [/* ... */],
  policies: {
    defaultEffect: 'deny',
    rules: [
      { pattern: 'weather_*', effect: 'allow' },
      { pattern: 'gh_delete_*', effect: 'deny', reason: 'Destructive operations blocked' },
      { pattern: 'gh_*', effect: 'allow', roles: ['developer'] },
      { pattern: 'admin_*', effect: 'require_approval', reason: 'Admin tools need approval' },
    ],
  },
})
```

### PoliciesConfig

| Property | Type | Required | Description |
|----------|------|----------|-------------|
| `defaultEffect` | `'allow' \| 'deny' \| 'require_approval'` | Yes | Effect applied when no rule matches the tool name. |
| `rules` | `PolicyRule[]` | Yes | Ordered list of rules. The first matching rule wins. |

### PolicyRule

| Property | Type | Required | Description |
|----------|------|----------|-------------|
| `pattern` | `string` | Yes | Glob pattern matched against the prefixed tool name. Supports `*` (any characters) and `?` (single character). |
| `effect` | `'allow' \| 'deny' \| 'require_approval'` | Yes | The effect if this rule matches. |
| `reason` | `string` | No | Human-readable reason returned when the tool call is denied or requires approval. |
| `roles` | `string[]` | No | If set, the rule only matches when the caller has at least one of these roles. |
| `scopes` | `string[]` | No | If set, the rule only matches when the caller has at least one of these scopes. |
| `userMatch` | `string` | No | If set, the rule only matches when the caller's `userId` matches this glob pattern. |

A rule that sets more than one of `roles`, `scopes` and `userMatch` matches only when all of them are satisfied.

## Policy effects

| Effect | Behavior |
|--------|----------|
| `allow` | The tool call proceeds normally. |
| `deny` | The tool call is rejected immediately. The response contains an error message with the rule's `reason`. |
| `require_approval` | The tool call is rejected with an approval-required message. Your application can implement an approval workflow on top of this. |

## Evaluation order

Rules are evaluated in the order they appear in the `rules` array. The first rule whose `pattern` matches the tool name **and** whose context constraints (`roles`, `scopes`, `userMatch`) are satisfied determines the effect. If no rule matches, `defaultEffect` is used.

A rule whose constraints the caller does not satisfy is skipped, whatever its effect, and evaluation continues with the next rule. A caller without the information a constraint needs (no roles, no scopes, or no user id) never satisfies that constraint.

## PolicyContext

The optional `PolicyContext` provides identity information about the caller:

```typescript
import type { PolicyContext } from '@nest-mcp/gateway';

const context: PolicyContext = {
  userId: 'user-123',
  roles: ['developer', 'reviewer'],
  scopes: ['tools:read', 'tools:write'],
};
```

| Property | Type | Description |
|----------|------|-------------|
| `userId` | `string` | Identifier for the calling user. Matched against `userMatch` in rules. |
| `roles` | `string[]` | Roles assigned to the caller. Matched against `roles` in rules. |
| `scopes` | `string[]` | Scopes/permissions for the caller. Matched against `scopes` in rules. |

### Proxied tool calls

For the tools the gateway registers from its upstreams, the context is built from the caller of each call:

| Property | Source |
|----------|--------|
| `userId` | `ctx.user.id`. With [bearer-token authentication](../server/auth.md), this is the token's `sub` claim, or the OAuth client id for a token without one. |
| `roles` | `ctx.user.roles`. A verified token does not carry roles: assign them in a [global guard](../server/auth-decorators.md#global-guards) listed in `server.guards`. |
| `scopes` | `ctx.user.scopes`, or the scopes of the verified token when the user has none. |

A property is left out when the caller does not have it. A call with neither a user nor a verified token (a gateway without authentication, for example) has no context at all, so rules with `roles`, `scopes` or `userMatch` never match it.

```typescript
import type { McpGuard, McpGuardContext } from '@nest-mcp/common';

export class RolesFromDirectoryGuard implements McpGuard {
  canActivate(context: McpGuardContext): boolean {
    if (context.user) {
      context.user.roles = lookUpRoles(context.user.id);
    }
    return true;
  }
}

McpGatewayModule.forRoot({
  server: { name: 'my-gateway', version: '1.0.0', guards: [RolesFromDirectoryGuard] },
  upstreams: [/* ... */],
  policies: {
    defaultEffect: 'deny',
    rules: [{ pattern: 'gh_*', effect: 'allow', roles: ['developer'] }],
  },
})
```

### Calling the gateway service yourself

`GatewayService.callTool(toolName, args, context)` takes the context as its third argument. A call without one is evaluated like a call from an unauthenticated caller.

## RBAC example

Restrict admin tools to callers with the `admin` role by allowing that role and denying everyone else:

```typescript
policies: {
  defaultEffect: 'allow',
  rules: [
    { pattern: 'admin_*', effect: 'allow', roles: ['admin'] },
    { pattern: 'admin_*', effect: 'deny', reason: 'Admin access required' },
  ],
}
```

With this configuration:
- A call to `admin_reset` from a caller with the `admin` role matches the first rule and proceeds.
- A call to `admin_reset` from any other caller, authenticated or not, skips the first rule, matches the second and is denied.
- Every other tool falls through to `defaultEffect: 'allow'`.

With `defaultEffect: 'deny'` the second rule is not needed:

```typescript
policies: {
  defaultEffect: 'deny',
  rules: [
    { pattern: 'admin_*', effect: 'allow', roles: ['admin'] },
    { pattern: 'weather_*', effect: 'allow' },
  ],
}
```

A `deny` rule with a constraint blocks only the callers that satisfy the constraint. This rule denies `admin_*` tools to callers with the `contractor` role and leaves them open to everyone else, unauthenticated callers included:

```typescript
{ pattern: 'admin_*', effect: 'deny', roles: ['contractor'] }
```

## Using the PolicyEngineService directly

```typescript
import { Injectable } from '@nestjs/common';
import { PolicyEngineService } from '@nest-mcp/gateway';

@Injectable()
export class MyService {
  constructor(private readonly policyEngine: PolicyEngineService) {}

  checkAccess(toolName: string) {
    const result = this.policyEngine.evaluate(toolName, {
      userId: 'user-123',
      roles: ['developer'],
    });

    if (result.effect === 'deny') {
      console.log(`Denied: ${result.reason}`);
    }
  }
}
```

## See Also

- [Routing](./routing.md) -- policy patterns match against prefixed tool names
- [Module](./module.md) -- where to configure policies
- [Transforms](./transforms.md) -- transforms run after policy evaluation
