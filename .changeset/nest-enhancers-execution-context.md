---
"@nest-mcp/nestjs": minor
---

Run MCP handlers through Nest's guards, interceptors, pipes and exception filters, and read the call from them with `McpExecutionContext`.

A server definition takes `enhancers: true`. Its `@Tool()`, `@Resource()` and `@Prompt()` methods then run through Nest's own enhancer pipeline, so `@UseGuards()`, `@UseInterceptors()`, `@UsePipes()` and `@UseFilters()` on the method or its class apply, and so do the application's global enhancers (`APP_GUARD`, `APP_INTERCEPTOR`, `APP_PIPE`, `APP_FILTER`). They run innermost, after `handlerAuthorization` and `handlerMiddleware`. Live registrations and the catalog's own tools run through the global enhancers only.

While an enhancer runs for an MCP handler, `context.getType()` is `"mcp"`. `McpExecutionContext.create(context)` gives `getKind()`, `getName()`, `getServerName()`, `getArguments()`, `getUri()`, `getRequest()`, `getAuthInfo()`, `getPrincipal()` and `getSession()`, and works with the `ArgumentsHost` an exception filter receives. New exports: `McpExecutionContext`, `MCP_CONTEXT_TYPE`, and the types `McpContextType`, `McpHandlerKind`, `McpSession` and `AuthInfo`.

The option is off by default and nothing changes without it, except that a handler which declares Nest enhancers on a server that leaves it off now gets a warning at bootstrap, because those enhancers do not run. Two things to know before turning it on:

- Every global enhancer of the application starts to run for MCP calls. One written for HTTP only must return early unless `context.getType() === "http"`.
- Request- and transient-scoped global enhancers cannot apply to an MCP call; a server that enables enhancers in such an application fails at bootstrap with `McpModuleError` code `INVALID_SCOPE` rather than skip them.
