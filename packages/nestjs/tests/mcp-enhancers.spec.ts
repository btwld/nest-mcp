import {
	Catch,
	Injectable,
	Logger,
	Scope,
	SetMetadata,
	UseFilters,
	UseGuards,
	UseInterceptors,
	UsePipes,
} from "@nestjs/common";
import type {
	ArgumentMetadata,
	ArgumentsHost,
	CallHandler,
	CanActivate,
	ExceptionFilter,
	ExecutionContext,
	INestApplication,
	NestInterceptor,
	PipeTransform,
	Provider,
} from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, Reflector } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import {
	Client,
	InMemoryTransport,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { allowMcpOperation } from "@nest-mcp/core";
import type { McpServerRuntime } from "@nest-mcp/server";
import { map } from "rxjs";
import type { Observable } from "rxjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
	McpExecutionContext,
	McpModule,
	McpModuleError,
	McpRuntimeService,
	Prompt,
	Resource,
	ResourceTemplate,
	Tool,
} from "../src/index.ts";
import type {
	CallToolResult,
	McpContextType,
	McpHandlerAuthorizationPolicy,
	McpHandlerMiddlewareProvider,
	McpNestServerDefinition,
	ServerContext,
} from "../src/index.ts";
import { createMcpServerTestFetch } from "../src/testing/index.ts";

const ROLE = "test:role";
const Role = (role: string) => SetMetadata(ROLE, role);

/** What ran, in order, across the enhancers and handlers of one test. */
@Injectable()
class Trace {
	readonly entries: string[] = [];

	add(entry: string): void {
		this.entries.push(entry);
	}
}

function text(value: string): CallToolResult {
	return { content: [{ type: "text", text: value }] };
}

/** Allows a tool only to a caller that names the role the handler requires. */
@Injectable()
class RoleGuard implements CanActivate {
	constructor(
		private readonly reflector: Reflector,
		private readonly trace: Trace,
	) {}

	canActivate(context: ExecutionContext): boolean {
		if (context.getType<McpContextType>() !== "mcp") return true;
		const mcp = McpExecutionContext.create(context);
		this.trace.add(`guard:${mcp.getKind()}:${mcp.getName()}`);
		const required = this.reflector.get<string | undefined>(ROLE, context.getHandler());
		if (required === undefined) return true;
		return mcp.getArguments()["role"] === required;
	}
}

@Injectable()
class TraceInterceptor implements NestInterceptor {
	constructor(private readonly trace: Trace) {}

	intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
		const mcp = McpExecutionContext.create(context);
		this.trace.add(`interceptor:before:${mcp.getName()}`);
		return next.handle().pipe(
			map((value: unknown) => {
				this.trace.add(`interceptor:after:${mcp.getName()}`);
				return value;
			}),
		);
	}
}

class OutOfStockError extends Error {}

@Catch(OutOfStockError)
class OutOfStockFilter implements ExceptionFilter {
	catch(_error: OutOfStockError, host: ArgumentsHost): CallToolResult {
		const mcp = McpExecutionContext.create(host);
		return {
			isError: true,
			content: [{ type: "text", text: `${mcp.getName()}: out of stock on ${mcp.getServerName()}` }],
		};
	}
}

@Injectable()
class ParameterTypesPipe implements PipeTransform {
	constructor(private readonly trace: Trace) {}

	transform(value: unknown, metadata: ArgumentMetadata): unknown {
		this.trace.add(`pipe:${metadata.type}`);
		return value;
	}
}

@Injectable()
@UseInterceptors(TraceInterceptor)
class OrderTools {
	constructor(private readonly trace: Trace) {}

	@Tool({ name: "cancel-order", inputSchema: z.object({ id: z.string(), role: z.string() }) })
	@Role("admin")
	@UseGuards(RoleGuard)
	cancel({ id }: { id: string }, context: ServerContext) {
		this.trace.add(`handler:cancel-order:${context.mcpReq.method}`);
		return text(`cancelled ${id}`);
	}

	@Tool({ name: "reserve", inputSchema: z.object({ id: z.string() }) })
	@UseFilters(OutOfStockFilter)
	reserve(_input: { id: string }): CallToolResult {
		throw new OutOfStockError("none left");
	}

	@Tool({ name: "ping" })
	@UsePipes(ParameterTypesPipe)
	ping(context: ServerContext) {
		return text(`pong ${context.mcpReq.method}`);
	}
}

@Injectable()
class LayoutHandlers {
	@Resource({ name: "guide", uri: "docs://guide" })
	guide(uri: URL, context: ServerContext) {
		return { contents: [{ uri: uri.href, text: `guide via ${context.mcpReq.method}` }] };
	}

	@Resource({ name: "order", uri: new ResourceTemplate("orders://{id}", { list: undefined }) })
	order(uri: URL, variables: Record<string, string | string[]>, context: ServerContext) {
		return {
			contents: [
				{ uri: uri.href, text: `${String(variables["id"])} via ${context.mcpReq.method}` },
			],
		};
	}

	@Prompt({ name: "summarize", argsSchema: z.object({ topic: z.string() }) })
	summarize({ topic }: { topic: string }, context: ServerContext) {
		return {
			messages: [
				{
					role: "user" as const,
					content: { type: "text" as const, text: `${topic} via ${context.mcpReq.method}` },
				},
			],
		};
	}

	@Prompt({ name: "greeting" })
	greeting(context: ServerContext) {
		return {
			messages: [
				{
					role: "user" as const,
					content: { type: "text" as const, text: `hello via ${context.mcpReq.method}` },
				},
			],
		};
	}
}

/** Records the MCP view every kind of handler call gives a guard. */
@Injectable()
class ViewGuard implements CanActivate {
	readonly views: Record<string, unknown>[] = [];

	canActivate(context: ExecutionContext): boolean {
		const mcp = McpExecutionContext.create(context);
		this.views.push({
			type: context.getType(),
			kind: mcp.getKind(),
			name: mcp.getName(),
			server: mcp.getServerName(),
			arguments: mcp.getArguments(),
			uri: mcp.getUri()?.href,
			method: mcp.getRequest().mcpReq.method,
			session: mcp.getSession().id,
			subject: mcp.getPrincipal()?.subject,
			clientId: mcp.getAuthInfo()?.clientId,
			class: context.getClass().name,
			handler: context.getHandler().name,
		});
		return true;
	}
}

/** An application guard written for HTTP only: it would throw on an MCP call. */
@Injectable()
class HttpSessionGuard implements CanActivate {
	canActivate(context: ExecutionContext): boolean {
		if (context.getType<McpContextType>() !== "http") return true;
		const request: unknown = context.switchToHttp().getRequest();
		return typeof request === "object" && request !== null && "session" in request;
	}
}

@Injectable()
class DenyResourcesGuard implements CanActivate {
	canActivate(context: ExecutionContext): boolean {
		if (context.getType<McpContextType>() !== "mcp") return true;
		return McpExecutionContext.create(context).getKind() !== "resource";
	}
}

@Injectable()
class UpperCaseInterceptor implements NestInterceptor {
	intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
		return next.handle().pipe(map((value: unknown) => upperCaseText(value)));
	}
}

function upperCaseText(value: unknown): unknown {
	const result = z
		.object({ content: z.array(z.object({ type: z.literal("text"), text: z.string() })) })
		.safeParse(value);
	if (!result.success) return value;
	return {
		content: result.data.content.map((block) => ({ ...block, text: block.text.toUpperCase() })),
	};
}

@Injectable()
class UnwrapInterceptor implements NestInterceptor {
	intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
		return next.handle().pipe(map(() => "not a tool result"));
	}
}

@Injectable()
class BrokenTools {
	@Tool({ name: "unwrapped" })
	@UseInterceptors(UnwrapInterceptor)
	unwrapped() {
		return text("discarded");
	}
}

@Catch()
class EverythingFilter implements ExceptionFilter {
	catch(error: unknown, host: ArgumentsHost): CallToolResult {
		if (host.getType<McpContextType>() !== "mcp") throw error;
		const message = error instanceof Error ? error.message : String(error);
		return { isError: true, content: [{ type: "text", text: `filtered: ${message}` }] };
	}
}

@Injectable({ scope: Scope.REQUEST })
class RequestScopedGuard implements CanActivate {
	canActivate(): boolean {
		return true;
	}
}

describe("Nest enhancers on MCP handlers", () => {
	let application: INestApplication | undefined;

	afterEach(async () => {
		await application?.close();
		application = undefined;
		vi.restoreAllMocks();
	});

	it("calls handlers directly and warns about declared enhancers when the option is off", async () => {
		const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
		application = await bootstrap([server("plain")], [Trace, OrderTools]);
		const session = await connect(application.get(McpRuntimeService).server("plain"));

		try {
			const result = await session.client.callTool({
				name: "cancel-order",
				arguments: { id: "o-1", role: "guest" },
			});

			expect(result.content).toEqual([{ type: "text", text: "cancelled o-1" }]);
			expect(application.get(Trace).entries).toEqual(["handler:cancel-order:tools/call"]);
			expect(warn.mock.calls.map(([message]) => String(message))).toContainEqual(
				expect.stringContaining(
					'MCP handler OrderTools.cancel declares Nest enhancers (guard RoleGuard, interceptor TraceInterceptor) that do not run on server "plain"',
				),
			);
		} finally {
			await session.close();
		}
	});

	it("runs method and class enhancers in Nest's order around the handler", async () => {
		application = await bootstrap([{ ...server("orders"), enhancers: true }], [Trace, OrderTools]);
		const session = await connect(application.get(McpRuntimeService).server("orders"));

		try {
			const allowed = await session.client.callTool({
				name: "cancel-order",
				arguments: { id: "o-1", role: "admin" },
			});
			const denied = await session.client.callTool({
				name: "cancel-order",
				arguments: { id: "o-2", role: "guest" },
			});

			expect(allowed.content).toEqual([{ type: "text", text: "cancelled o-1" }]);
			expect(denied).toMatchObject({
				isError: true,
				content: [{ type: "text", text: "Forbidden resource" }],
			});
			expect(application.get(Trace).entries).toEqual([
				"guard:tool:cancel-order",
				"interceptor:before:cancel-order",
				"handler:cancel-order:tools/call",
				"interceptor:after:cancel-order",
				"guard:tool:cancel-order",
			]);
		} finally {
			await session.close();
		}
	});

	it("answers a tool call with what an exception filter returns", async () => {
		application = await bootstrap([{ ...server("orders"), enhancers: true }], [Trace, OrderTools]);
		const session = await connect(application.get(McpRuntimeService).server("orders"));

		try {
			const result = await session.client.callTool({ name: "reserve", arguments: { id: "o-1" } });

			expect(result).toMatchObject({
				isError: true,
				content: [{ type: "text", text: "reserve: out of stock on orders" }],
			});
		} finally {
			await session.close();
		}
	});

	it("presents positional parameters to pipes as custom parameters", async () => {
		application = await bootstrap([{ ...server("orders"), enhancers: true }], [Trace, OrderTools]);
		const session = await connect(application.get(McpRuntimeService).server("orders"));

		try {
			const result = await session.client.callTool({ name: "ping", arguments: {} });

			expect(result.content).toEqual([{ type: "text", text: "pong tools/call" }]);
			expect(application.get(Trace).entries).toEqual([
				"interceptor:before:ping",
				"pipe:custom",
				"interceptor:after:ping",
			]);
		} finally {
			await session.close();
		}
	});

	it("gives every handler layout its own positional arguments and the MCP view", async () => {
		application = await bootstrap(
			[{ ...server("layouts"), enhancers: true }],
			[LayoutHandlers, ViewGuard, { provide: APP_GUARD, useExisting: ViewGuard }],
		);
		const session = await connect(application.get(McpRuntimeService).server("layouts"));

		try {
			const guide = await session.client.readResource({ uri: "docs://guide" });
			const order = await session.client.readResource({ uri: "orders://o-7" });
			const summarize = await session.client.getPrompt({
				name: "summarize",
				arguments: { topic: "tides" },
			});
			const greeting = await session.client.getPrompt({ name: "greeting" });

			expect(guide.contents).toEqual([{ uri: "docs://guide", text: "guide via resources/read" }]);
			expect(order.contents).toEqual([{ uri: "orders://o-7", text: "o-7 via resources/read" }]);
			expect(summarize.messages[0]?.content).toEqual({
				type: "text",
				text: "tides via prompts/get",
			});
			expect(greeting.messages[0]?.content).toEqual({
				type: "text",
				text: "hello via prompts/get",
			});
			expect(application.get(ViewGuard).views).toEqual([
				{
					type: "mcp",
					kind: "resource",
					name: "guide",
					server: "layouts",
					arguments: {},
					uri: "docs://guide",
					method: "resources/read",
					session: undefined,
					subject: undefined,
					clientId: undefined,
					class: "LayoutHandlers",
					handler: "guide",
				},
				{
					type: "mcp",
					kind: "resource",
					name: "order",
					server: "layouts",
					arguments: { id: "o-7" },
					uri: "orders://o-7",
					method: "resources/read",
					session: undefined,
					subject: undefined,
					clientId: undefined,
					class: "LayoutHandlers",
					handler: "order",
				},
				{
					type: "mcp",
					kind: "prompt",
					name: "summarize",
					server: "layouts",
					arguments: { topic: "tides" },
					uri: undefined,
					method: "prompts/get",
					session: undefined,
					subject: undefined,
					clientId: undefined,
					class: "LayoutHandlers",
					handler: "summarize",
				},
				{
					type: "mcp",
					kind: "prompt",
					name: "greeting",
					server: "layouts",
					arguments: {},
					uri: undefined,
					method: "prompts/get",
					session: undefined,
					subject: undefined,
					clientId: undefined,
					class: "LayoutHandlers",
					handler: "greeting",
				},
			]);
		} finally {
			await session.close();
		}
	});

	it("exposes the verified token and the projected principal of an HTTP call", async () => {
		application = await bootstrap(
			[
				{
					...server("accounts"),
					enhancers: true,
					principalClaims: ClaimsProvider,
				},
			],
			[Trace, OrderTools, ViewGuard, { provide: APP_GUARD, useExisting: ViewGuard }],
			[ClaimsProvider],
		);
		const client = new Client(
			{ name: "enhancers-test", version: "1.0.0" },
			{ versionNegotiation: { mode: "auto" } },
		);
		await client.connect(
			new StreamableHTTPClientTransport(new URL("http://accounts.test/mcp"), {
				fetch: createMcpServerTestFetch(application.get(McpRuntimeService).server("accounts"), {
					authInfo: { token: "opaque", clientId: "agent-1", scopes: ["orders:write"] },
				}),
			}),
		);

		try {
			await client.callTool({ name: "ping", arguments: {} });

			expect(application.get(ViewGuard).views).toEqual([
				expect.objectContaining({
					kind: "tool",
					name: "ping",
					subject: "user-agent-1",
					clientId: "agent-1",
				}),
			]);
		} finally {
			await client.close();
		}
	});

	it("applies application enhancers, and lets an HTTP-only guard step aside", async () => {
		application = await bootstrap(
			[{ ...server("global"), enhancers: true }],
			[
				Trace,
				OrderTools,
				LayoutHandlers,
				{ provide: APP_GUARD, useClass: HttpSessionGuard },
				{ provide: APP_GUARD, useClass: DenyResourcesGuard },
				{ provide: APP_INTERCEPTOR, useClass: UpperCaseInterceptor },
				{ provide: APP_FILTER, useClass: EverythingFilter },
			],
		);
		const session = await connect(application.get(McpRuntimeService).server("global"));

		try {
			const tool = await session.client.callTool({ name: "ping", arguments: {} });
			const denied = await session.client.callTool({
				name: "cancel-order",
				arguments: { id: "o-1", role: "guest" },
			});
			const resource = await captureFailure(session.client.readResource({ uri: "docs://guide" }));

			expect(tool.content).toEqual([{ type: "text", text: "PONG TOOLS/CALL" }]);
			expect(denied).toMatchObject({
				isError: true,
				content: [{ type: "text", text: "filtered: Forbidden resource" }],
			});
			// A filter's tool result is not a resource result, so the read is refused.
			expect(resource).toBeInstanceOf(Error);
		} finally {
			await session.close();
		}
	});

	it("runs application enhancers for live registrations, which have no provider method", async () => {
		application = await bootstrap(
			[{ ...server("live"), enhancers: true }],
			[
				ViewGuard,
				{ provide: APP_GUARD, useExisting: ViewGuard },
				{ provide: APP_INTERCEPTOR, useClass: UpperCaseInterceptor },
			],
		);
		const runtime = application.get(McpRuntimeService);
		runtime.capabilities.registerTool(
			{ name: "live-tool", inputSchema: z.object({ id: z.string() }) },
			({ id }, context) => text(`live ${id} ${context.mcpReq.method}`),
		);
		const session = await connect(runtime.server("live"));

		try {
			const result = await session.client.callTool({ name: "live-tool", arguments: { id: "x" } });

			expect(result.content).toEqual([{ type: "text", text: "LIVE X TOOLS/CALL" }]);
			expect(application.get(ViewGuard).views).toEqual([
				expect.objectContaining({
					kind: "tool",
					name: "live-tool",
					arguments: { id: "x" },
					class: "McpDynamicHandlerHost",
				}),
			]);
		} finally {
			await session.close();
		}
	});

	it("keeps handler authorization and handler middleware ahead of the enhancers", async () => {
		// The policy and the middleware are collaborators of the MCP root; the handlers live in
		// the application module. One trace serves both.
		const trace = new Trace();
		const sharedTrace = { provide: Trace, useValue: trace };
		application = await bootstrap(
			[
				{
					...server("ordered"),
					enhancers: true,
					handlerAuthorization: TracingPolicy,
					handlerMiddleware: [TracingMiddleware],
				},
			],
			[sharedTrace, OrderTools],
			[sharedTrace, TracingPolicy, TracingMiddleware],
		);
		const session = await connect(application.get(McpRuntimeService).server("ordered"));

		try {
			await session.client.callTool({
				name: "cancel-order",
				arguments: { id: "o-1", role: "admin" },
			});

			expect(trace.entries).toEqual([
				"authorization",
				"middleware:before",
				"guard:tool:cancel-order",
				"interceptor:before:cancel-order",
				"handler:cancel-order:tools/call",
				"interceptor:after:cancel-order",
				"middleware:after",
			]);
		} finally {
			await session.close();
		}
	});

	it("applies enhancers per server when a handler targets several", async () => {
		vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
		application = await bootstrap(
			[{ ...server("guarded"), enhancers: true }, server("open")],
			[Trace, OrderTools],
		);
		const runtime = application.get(McpRuntimeService);
		const guarded = await connect(runtime.server("guarded"));
		const open = await connect(runtime.server("open"));

		try {
			const call = { name: "cancel-order", arguments: { id: "o-1", role: "guest" } };

			expect(await guarded.client.callTool(call)).toMatchObject({ isError: true });
			expect((await open.client.callTool(call)).content).toEqual([
				{ type: "text", text: "cancelled o-1" },
			]);
		} finally {
			await open.close();
			await guarded.close();
		}
	});

	it("refuses a value that is not a result of the handler's kind", async () => {
		vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
		application = await bootstrap([{ ...server("broken"), enhancers: true }], [BrokenTools]);
		const session = await connect(application.get(McpRuntimeService).server("broken"));

		try {
			const result = await session.client.callTool({ name: "unwrapped", arguments: {} });

			expect(result).toMatchObject({
				isError: true,
				content: [
					{
						type: "text",
						text: expect.stringContaining(
							"MCP tool handler BrokenTools.unwrapped produced a value that is not a tool result",
						),
					},
				],
			});
		} finally {
			await session.close();
		}
	});

	it("fails bootstrap when a global enhancer is request-scoped", async () => {
		const testingModule = await Test.createTestingModule({
			imports: [McpModule.forRoot({ servers: [{ ...server("scoped"), enhancers: true }] })],
			providers: [Trace, OrderTools, { provide: APP_GUARD, useClass: RequestScopedGuard }],
		}).compile();
		application = testingModule.createNestApplication();

		const failure = await captureFailure(application.init());

		expect(failure).toBeInstanceOf(McpModuleError);
		if (!(failure instanceof McpModuleError)) return;
		expect(failure.code).toBe("INVALID_SCOPE");
		expect(failure.message).toContain("request- or transient-scoped global enhancers (APP_GUARD)");
	});

	it("rejects a non-boolean enhancers option", async () => {
		const definition = server("typo");
		Reflect.set(definition, "enhancers", "yes");
		const testingModule = await Test.createTestingModule({
			imports: [McpModule.forRoot({ servers: [definition] })],
		}).compile();
		application = testingModule.createNestApplication();

		const failure = await captureFailure(application.init());

		expect(failure).toBeInstanceOf(McpModuleError);
		if (!(failure instanceof McpModuleError)) return;
		expect(failure.code).toBe("INVALID_OPTIONS");
	});
});

@Injectable()
class ClaimsProvider {
	resolvePrincipalClaims(authInfo: { readonly clientId: string }) {
		return { subject: `user-${authInfo.clientId}` };
	}
}

@Injectable()
class TracingPolicy implements McpHandlerAuthorizationPolicy {
	constructor(private readonly trace: Trace) {}

	authorize() {
		this.trace.add("authorization");
		return allowMcpOperation();
	}
}

@Injectable()
class TracingMiddleware implements McpHandlerMiddlewareProvider {
	constructor(private readonly trace: Trace) {}

	handle: McpHandlerMiddlewareProvider["handle"] = async (_operation, next) => {
		this.trace.add("middleware:before");
		const output = await next();
		this.trace.add("middleware:after");
		return output;
	};
}

function server(name: string): McpNestServerDefinition {
	return { name, serverInfo: { name, version: "1.0.0" } };
}

async function bootstrap(
	servers: readonly McpNestServerDefinition[],
	providers: readonly Provider[],
	collaborators: Provider[] = [],
): Promise<INestApplication> {
	const testingModule = await Test.createTestingModule({
		imports: [McpModule.forRoot({ servers, collaborators: { providers: collaborators } })],
		providers: [...providers],
	}).compile();
	const application = testingModule.createNestApplication();
	await application.init();
	return application;
}

async function connect(
	runtime: McpServerRuntime,
): Promise<{ readonly client: Client; close(): Promise<void> }> {
	const built = await runtime.createServer({ era: "modern" });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await built.connect(serverTransport);
	const client = new Client(
		{ name: "enhancers-test", version: "1.0.0" },
		{ versionNegotiation: { mode: "auto" } },
	);
	await client.connect(clientTransport);
	return {
		client,
		close: async () => {
			try {
				await client.close();
			} finally {
				await built.close();
			}
		},
	};
}

async function captureFailure(task: Promise<unknown>): Promise<unknown> {
	try {
		await task;
		return undefined;
	} catch (error) {
		return error;
	}
}
