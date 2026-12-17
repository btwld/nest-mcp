# Nest enhancers for MCP handlers

A server can run its `@Tool()`, `@Resource()` and `@Prompt()` methods through Nest's own
enhancer pipeline, so `@UseGuards()`, `@UseInterceptors()`, `@UsePipes()`, `@UseFilters()` and the
application's global enhancers (`APP_GUARD`, `APP_INTERCEPTOR`, `APP_PIPE`, `APP_FILTER`,
`app.useGlobalGuards()` and the like) apply to MCP calls the way they apply to controllers.

It is off by default and set per server:

```ts
McpModule.forRoot({
	servers: [
		{
			name: "orders",
			serverInfo: { name: "orders", version: "1.0.0" },
			enhancers: true,
		},
	],
});
```

With the option off nothing changes: handlers are called exactly as before, and a handler that
declares Nest enhancers gets one warning at bootstrap saying that they do not run.

## The `"mcp"` context type

While an enhancer runs for an MCP handler, `context.getType()` returns `"mcp"`. Pass
`McpContextType` as the type argument so that the comparison type-checks next to Nest's own
`"http"`, `"rpc"` and `"ws"`, then read the call through `McpExecutionContext`:

```ts
import { type CanActivate, type ExecutionContext, Injectable } from "@nestjs/common";
import { McpExecutionContext, type McpContextType } from "@nest-mcp/nestjs";

@Injectable()
export class OrderScopeGuard implements CanActivate {
	canActivate(context: ExecutionContext): boolean {
		if (context.getType<McpContextType>() !== "mcp") return true;
		const mcp = McpExecutionContext.create(context);
		if (mcp.getKind() !== "tool") return true;
		return mcp.getPrincipal()?.scopes.includes("orders:write") === true;
	}
}
```

| Method            | Returns                                                                                |
| ----------------- | -------------------------------------------------------------------------------------- |
| `getKind()`       | `"tool"`, `"resource"` (fixed and templated) or `"prompt"`                             |
| `getName()`       | The registered name of the tool, resource or prompt                                    |
| `getServerName()` | The name of the configured server that received the call                               |
| `getArguments()`  | The validated tool or prompt arguments, or a resource template's URI variables         |
| `getUri()`        | The requested URI of a resource read; `undefined` for tools and prompts                |
| `getRequest()`    | The SDK `ServerContext`, the same object a handler receives as its last parameter      |
| `getAuthInfo()`   | The verified access token of an HTTP call; `undefined` on stdio and anonymous requests |
| `getPrincipal()`  | The token-free principal, after the server's `principalClaims`                         |
| `getSession()`    | `{ id }`, where `id` is `undefined` for a server that serves each request on its own   |

`getArguments()` is a read-only object of `unknown` values: narrow what you read from it. The
arguments were already validated against the handler's schema by the time an enhancer sees them. A
handler without a schema, and a resource with a fixed URI, has an empty object.

`McpExecutionContext.create()` throws `McpModuleError` with code `INVALID_EXECUTION_CONTEXT` for
any other context type, so check `getType()` first in an enhancer that also serves HTTP.

`context.getClass()` and `context.getHandler()` are the provider class and the decorated method,
so `Reflector` reads metadata set with `SetMetadata()` or `Reflector.createDecorator()` as usual.
`context.getArgs()` is `[arguments, serverContext, call]`; prefer `McpExecutionContext` to reading
the tuple.

## Global enhancers and HTTP-only guards

Turning the option on makes **every** global enhancer of the application run for MCP handler
calls, including ones written with only HTTP in mind. A guard that calls
`context.switchToHttp().getRequest()` receives the MCP arguments instead of an HTTP request and
will usually refuse the call or throw. Make such enhancers tell the context type:

```ts
@Injectable()
export class SessionCookieGuard implements CanActivate {
	canActivate(context: ExecutionContext): boolean {
		if (context.getType() !== "http") return true;
		const request = context.switchToHttp().getRequest<{ headers: Record<string, string> }>();
		return request.headers["cookie"] !== undefined;
	}
}
```

The MCP HTTP endpoint itself is not affected: it authenticates through the server's `auth`
configuration before a handler is reached, and its verified token is what `getAuthInfo()` and
`getPrincipal()` return.

Global enhancers registered with `Scope.REQUEST` or `Scope.TRANSIENT` cannot be applied to an MCP
handler call, and Nest would skip them without a word. A server that sets `enhancers: true` in
such an application fails at bootstrap with `McpModuleError` code `INVALID_SCOPE`, naming the
tokens. Register those enhancers with the default scope, or leave the option off.

## Method and class enhancers

```ts
import { Injectable, UseFilters, UseGuards, UseInterceptors } from "@nestjs/common";
import { Tool } from "@nest-mcp/nestjs";
import { z } from "zod/v4";

const cancelOrderInput = z.object({ orderId: z.string() });

@Injectable()
@UseGuards(OrderScopeGuard)
export class OrderTools {
	@Tool({ name: "orders.cancel", inputSchema: cancelOrderInput })
	@UseInterceptors(AuditInterceptor)
	@UseFilters(OrderErrorFilter)
	cancel({ orderId }: z.output<typeof cancelOrderInput>) {
		return { content: [{ type: "text" as const, text: `Cancelled ${orderId}.` }] };
	}
}
```

Enhancers referenced by class are resolved by Nest from the module that provides the handler's
class, with their constructor dependencies. If Nest cannot resolve one, the server fails at
bootstrap with code `INVALID_HANDLER` instead of running the handler without it.

Handler signatures do not change: a tool or prompt still receives `(arguments, context)`, a fixed
resource `(uri, context)` and a resource template `(uri, variables, context)`.

### Order

For one call, outermost first:

1. `handlerLifecycleObserver`
2. `handlerAuthorization`
3. The tool's own `authorize` option
4. `handlerMiddleware`
5. Guards: global, class, method
6. Interceptors: global, class, method
7. Pipes: global, class, method
8. The handler
9. Exception filters, for an error thrown from step 5 onwards: method, class, global

Handler authorization and handler middleware stay ahead of Nest's enhancers, so a guard never
runs for a call the server's authorization policy denied.

### Guards

A guard that returns `false` makes Nest throw `ForbiddenException`. For a tool the client receives
a tool result with `isError: true` and the exception message (`Forbidden resource`) as text; for a
resource or prompt it receives a JSON-RPC error. Throw an error with a message of your own, or
handle the exception in a filter, to say more.

### Interceptors

An interceptor wraps the handler and may replace what it returns. The value that leaves the
pipeline must be a result of the handler's kind (a tool result with `content`, a resource result
with `contents`, a prompt result with `messages`); anything else is refused with code
`INVALID_HANDLER` rather than sent to the client.

```ts
@Injectable()
export class AuditInterceptor implements NestInterceptor {
	constructor(private readonly audit: AuditLog) {}

	intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
		if (context.getType<McpContextType>() !== "mcp") return next.handle();
		const mcp = McpExecutionContext.create(context);
		return next.handle().pipe(tap(() => this.audit.record(mcp.getKind(), mcp.getName())));
	}
}
```

### Exception filters

A filter receives an `ArgumentsHost`. `McpExecutionContext.create(host)` works there too. What the
filter returns becomes the handler's result, which lets a filter turn an application error into a
tool result:

```ts
@Catch(OrderNotFoundError)
export class OrderErrorFilter implements ExceptionFilter {
	catch(error: OrderNotFoundError, host: ArgumentsHost) {
		const mcp = McpExecutionContext.create(host);
		return {
			isError: true,
			content: [{ type: "text" as const, text: `${mcp.getName()}: ${error.message}` }],
		};
	}
}
```

An error no filter handles is rethrown to the SDK, which answers a tool call with an `isError`
result carrying the error message and a resource or prompt request with a JSON-RPC error. Nest
logs unhandled errors that are not its own `HttpException` family before rethrowing them.

### Pipes

Pipes run on the handler's parameters after the SDK validated them against the handler's schema.
Each parameter reaches a pipe with `metadata.type === "custom"`, so a global `ValidationPipe`
leaves them alone unless it sets `validateCustomDecorators`. The schema on the decorator remains
the way to validate MCP input.

## Parameter decorators

A handler can take its input through parameter decorators instead of the positional layout. Add
`parameters: "decorated"` to the options and decorate every parameter:

```ts
import { Injectable, ParseIntPipe } from "@nestjs/common";
import { McpArgs, McpPrincipal, McpRequest, Tool } from "@nest-mcp/nestjs";
import type { McpServerPrincipal, ServerContext } from "@nest-mcp/nestjs";
import { z } from "zod/v4";

const refundInput = z.object({ orderId: z.string(), cents: z.string() });

@Injectable()
export class RefundTools {
	constructor(private readonly refunds: RefundService) {}

	@Tool({ name: "orders.refund", inputSchema: refundInput, parameters: "decorated" })
	async refund(
		@McpArgs() input: z.output<typeof refundInput>,
		@McpArgs("cents", ParseIntPipe) cents: number,
		@McpPrincipal() principal: McpServerPrincipal | undefined,
		@McpRequest() request: ServerContext,
	) {
		await this.refunds.refund(input.orderId, cents, principal?.subject, request.mcpReq.signal);
		return { content: [{ type: "text" as const, text: `Refunded ${input.orderId}.` }] };
	}
}
```

| Decorator          | Binds                                                                            |
| ------------------ | -------------------------------------------------------------------------------- |
| `@McpArgs()`       | The validated arguments: tool or prompt arguments, or a template's URI variables |
| `@McpArgs("name")` | One argument by name                                                             |
| `@McpUri()`        | The requested URI of a resource read, as a `URL`                                 |
| `@McpPrincipal()`  | The token-free principal, or `undefined`                                         |
| `@McpAuthInfo()`   | The verified access token of an HTTP call, or `undefined`                        |
| `@McpSession()`    | The session, `{ id }`                                                            |
| `@McpRequest()`    | The SDK `ServerContext`                                                          |

They are built with Nest's `createParamDecorator()`, so pipes apply the way they do on a
controller: `@McpArgs(SomePipe)` and `@McpArgs("name", SomePipe)` take pipe classes or instances,
which run after the handler's global, class and method pipes. A pipe sees
`metadata.type === "custom"`, `metadata.data` (the argument name, if any) and `metadata.metatype`.

Your own decorators work the same way. Make them with Nest's factory and read the call from the
execution context:

```ts
import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import { McpExecutionContext } from "@nest-mcp/nestjs";

export const Caller = createParamDecorator((_data: unknown, context: ExecutionContext) => {
	const principal = McpExecutionContext.create(context).getPrincipal();
	if (principal?.subject === undefined) throw new Error("An access token is required.");
	return { id: principal.subject, clientId: principal.clientId };
});
```

Rules, all checked at bootstrap with code `INVALID_HANDLER`:

- Every server the handler targets must set `enhancers: true`: Nest's pipeline is what resolves
  the parameters.
- With `parameters: "decorated"` every parameter needs a decorator. A parameter without one would
  receive `undefined`.
- HTTP decorators (`@Body()`, `@Req()`, `@Headers()`...) are refused: an MCP call has no HTTP
  request for them to read.
- The MCP parameter decorators are refused on a handler that does not set
  `parameters: "decorated"`.

With the option, TypeScript checks only what the method returns; the parameter types are the
method's own, as with any Nest parameter decorator. The decorated arguments were validated by the
handler's schema, so `@McpArgs() input: z.output<typeof schema>` is accurate; a single argument's
declared type is your statement, which a pipe can enforce.

## Tool results

A tool method normally returns a tool result. Two things let it return something else.

**An interceptor or an exception filter may produce the result.** Whatever leaves Nest's pipeline
is what the client receives, so an interceptor can wrap or replace the handler's return, and a
filter can answer for an error (see [Exception filters](#exception-filters)).

**`result: "value"` lets the method return any value.** TypeScript then accepts any return type,
and the value that leaves the pipeline is converted with `toMcpToolResult()` unless it already is
a tool result:

```ts
@Injectable()
export class OrderTools {
	constructor(private readonly orders: OrderService) {}

	@Tool({ name: "orders.get", inputSchema: getOrderInput, result: "value" })
	get({ orderId }: z.output<typeof getOrderInput>) {
		return this.orders.get(orderId);
	}
}
```

`toMcpToolResult(value)` gives an object as its JSON in one text block plus `structuredContent`,
any other JSON value as text only, a string as it is, and `undefined` as a result without content.
The option does not need `enhancers: true`; with enhancers, interceptors see the value the method
returned and may change it before it is converted. A live registration has no option to set: its
handler calls `toMcpToolResult()` itself.

To refuse a call with a tool result rather than run it, see `authorize` and `denyMcpToolCall()`
in the [package README](../packages/nestjs/README.md#per-tool-authorization).

## Handlers without a provider method

Live registrations (`McpCapabilitiesService`), low-level contributors and the catalog's own tools
have no class to decorate. On a server with `enhancers: true` they run through the application's
**global** enhancers only; `context.getClass().name` is `McpDynamicHandlerHost` and no pipe runs
for them. `McpExecutionContext` gives the same view of the call.

Tools projected from a gateway's upstream servers are not handler calls and do not pass through
Nest's enhancers; use the gateway's authorization and middleware for them.
