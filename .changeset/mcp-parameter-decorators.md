---
"@nest-mcp/nestjs": minor
---

Add parameter decorators for MCP handlers: `@McpArgs()`, `@McpUri()`, `@McpPrincipal()`, `@McpAuthInfo()`, `@McpSession()` and `@McpRequest()`.

A `@Tool()`, `@Resource()` or `@Prompt()` method opts in with `parameters: "decorated"` in its options and decorates every parameter. `@McpArgs()` binds the validated arguments and `@McpArgs("name")` one of them; both take pipes (`@McpArgs("count", ParseIntPipe)`), because the decorators are built with Nest's `createParamDecorator()`. Decorators an application makes with that factory work too, reading the call through `McpExecutionContext.create(context)`.

Handlers with decorated parameters need `enhancers: true` on every server they target. A missing decorator, an HTTP decorator such as `@Body()`, an MCP parameter decorator without the option, and a server without enhancers all fail at bootstrap with `McpModuleError` code `INVALID_HANDLER`. Positional handlers are unchanged.

`McpSession` is now both the session type and the decorator. New type exports: `McpDecoratedParameters`, `McpDecoratedMethodDecorator`.
