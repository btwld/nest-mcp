---
"@nest-mcp/nestjs": minor
---

Let a tool return a value, authorize each tool on its own, and answer a refused tool call with a tool result.

- `@Tool({ ..., result: "value" })` lets the method return any value. What leaves the handler (or, with `enhancers: true`, Nest's interceptors and filters) is converted with the new `toMcpToolResult()` unless it already is a tool result: an object becomes its JSON as text plus `structuredContent`, other JSON values text only, a string itself. `toMcpToolResult()` is exported for live registrations and handlers that build their result themselves.
- `ToolOptions.authorize`, on `@Tool()` and `registerTool()`, decides one call from its validated arguments, the principal and the request. It runs right after `handlerAuthorization` and before handler middleware, Nest enhancers and the handler, and fails closed.
- `denyMcpToolCall(answer)` is a denial that answers the call with a tool result (`isError: true`, your text or content) instead of the fixed "MCP operation authorization was denied." error. A tool's `authorize` and the server's `handlerAuthorization` policy may both return it; lifecycle observers still record a denial. For resources and prompts it is an ordinary denial.

New type exports: `McpToolAuthorizationCall`, `McpToolCallDenial`, `McpToolValueResult`. Nothing changes for tools that use none of this.
