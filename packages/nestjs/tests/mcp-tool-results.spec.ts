import { Catch, Injectable, UseFilters, UseInterceptors } from "@nestjs/common";
import type {
	ArgumentsHost,
	CallHandler,
	ExceptionFilter,
	ExecutionContext,
	INestApplication,
	NestInterceptor,
	Provider,
} from "@nestjs/common";
import { Test } from "@nestjs/testing";
import {
	Client,
	InMemoryTransport,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { McpServerRuntime } from "@nest-mcp/server";
import { map } from "rxjs";
import type { Observable } from "rxjs";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
	McpCapabilitiesService,
	McpModule,
	McpModuleError,
	McpRuntimeService,
	Resource,
	Tool,
	allowMcpOperation,
	denyMcpOperation,
	denyMcpToolCall,
	toMcpToolResult,
} from "../src/index.ts";
import type {
	CallToolResult,
	McpHandlerAuthorizationPolicy,
	McpHandlerLifecycleObserver,
	McpHandlerMiddlewareProvider,
	McpNestServerDefinition,
	McpToolAuthorizationCall,
} from "../src/index.ts";
import { createMcpServerTestFetch } from "../src/testing/index.ts";

/** What ran, in order, across the pipeline of one test. */
@Injectable()
class Trace {
	readonly entries: string[] = [];
}

const trace = new Trace();
const sharedTrace: Provider = { provide: Trace, useValue: trace };

class StockError extends Error {}

@Catch(StockError)
class StockFilter implements ExceptionFilter {
	catch(error: StockError, _host: ArgumentsHost): CallToolResult {
		return { isError: true, content: [{ type: "text", text: `stock: ${error.message}` }] };
	}
}

@Injectable()
class TotalInterceptor implements NestInterceptor {
	intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
		return next.handle().pipe(map((value: unknown) => ({ value, total: 1 })));
	}
}

@Injectable()
class ResultInterceptor implements NestInterceptor {
	intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
		return next
			.handle()
			.pipe(
				map((value: unknown) => ({ content: [{ type: "text", text: `made ${String(value)}` }] })),
			);
	}
}

const orderInput = z.object({ id: z.string(), role: z.string().optional() });

@Injectable()
class ValueTools {
	@Tool({ name: "order", inputSchema: orderInput, result: "value" })
	order({ id }: z.output<typeof orderInput>) {
		return { id, placedAt: new Date("2026-01-02T03:04:05.000Z"), lines: [{ sku: "a", count: 2 }] };
	}

	@Tool({ name: "orders", result: "value" })
	orders() {
		return ["o-1", "o-2"];
	}

	@Tool({ name: "note", result: "value" })
	note() {
		return "plain text";
	}

	@Tool({ name: "nothing", result: "value" })
	nothing() {}

	@Tool({ name: "already", result: "value" })
	already(): CallToolResult {
		return { content: [{ type: "text", text: "kept" }], structuredContent: { kept: true } };
	}

	@Tool({ name: "wrapped", result: "value" })
	@UseInterceptors(TotalInterceptor)
	wrapped() {
		return "inner";
	}

	@Tool({ name: "made", result: "value" })
	@UseInterceptors(ResultInterceptor)
	made() {
		return 7;
	}

	@Tool({ name: "stock", result: "value" })
	@UseFilters(StockFilter)
	stock(): number {
		throw new StockError("none left");
	}
}

function authorizeByRole(call: McpToolAuthorizationCall<typeof orderInput>) {
	trace.entries.push(`authorize:${call.name}:${call.serverName}:${call.arguments.id}`);
	if (call.arguments.role === "admin") return allowMcpOperation({ policy: "roles" });
	if (call.arguments.role === "silent") return denyMcpOperation("Role is not admin.");
	if (call.arguments.role === "broken") throw new Error("policy backend is down");
	return denyMcpToolCall(
		`403 (action_forbidden): ${call.arguments.role ?? "nobody"} may not cancel.`,
	);
}

@Injectable()
class GuardedTools {
	@Tool({ name: "cancel", inputSchema: orderInput, authorize: authorizeByRole })
	cancel({ id }: z.output<typeof orderInput>) {
		trace.entries.push(`handler:cancel:${id}`);
		return toMcpToolResult({ cancelled: id });
	}

	@Tool({ name: "open" })
	open() {
		trace.entries.push("handler:open");
		return toMcpToolResult("open");
	}

	@Resource({ name: "guide", uri: "docs://guide" })
	guide(uri: URL) {
		return { contents: [{ uri: uri.href, text: "guide" }] };
	}
}

@Injectable()
class TracingPolicy implements McpHandlerAuthorizationPolicy {
	constructor(private readonly log: Trace) {}

	authorize: McpHandlerAuthorizationPolicy["authorize"] = (operation) => {
		this.log.entries.push(`policy:${operation.input.name}`);
		return allowMcpOperation();
	};
}

@Injectable()
class TracingMiddleware implements McpHandlerMiddlewareProvider {
	constructor(private readonly log: Trace) {}

	handle: McpHandlerMiddlewareProvider["handle"] = (operation, next) => {
		this.log.entries.push(`middleware:${operation.input.name}`);
		return next();
	};
}

@Injectable()
class RecordingObserver implements McpHandlerLifecycleObserver {
	constructor(private readonly log: Trace) {}

	onEvent: McpHandlerLifecycleObserver["onEvent"] = (event) => {
		this.log.entries.push(
			event.type === "operation.failed" ? `${event.type}:${event.error.name}` : event.type,
		);
	};
}

/** Refuses every tool with an answer and every other handler with a plain denial. */
@Injectable()
class MaintenancePolicy implements McpHandlerAuthorizationPolicy {
	authorize: McpHandlerAuthorizationPolicy["authorize"] = (operation) =>
		denyMcpToolCall(
			{
				content: [{ type: "text", text: `${operation.input.name} is under maintenance.` }],
				structuredContent: { code: "maintenance" },
			},
			{ policy: "maintenance", reason: "Maintenance window." },
		);
}

describe("toMcpToolResult", () => {
	it("gives an object as JSON text and structured content", () => {
		const value = { id: "o-1", at: new Date("2026-01-02T03:04:05.000Z"), skipped: undefined };

		expect(toMcpToolResult(value)).toEqual({
			content: [{ type: "text", text: '{"id":"o-1","at":"2026-01-02T03:04:05.000Z"}' }],
			structuredContent: { id: "o-1", at: "2026-01-02T03:04:05.000Z" },
		});
	});

	it("gives other JSON values as text only", () => {
		expect(toMcpToolResult(["a", 1])).toEqual({ content: [{ type: "text", text: '["a",1]' }] });
		expect(toMcpToolResult(12)).toEqual({ content: [{ type: "text", text: "12" }] });
		expect(toMcpToolResult(null)).toEqual({ content: [{ type: "text", text: "null" }] });
		expect(toMcpToolResult(false)).toEqual({ content: [{ type: "text", text: "false" }] });
	});

	it("gives a string as it is and nothing for undefined", () => {
		expect(toMcpToolResult("done")).toEqual({ content: [{ type: "text", text: "done" }] });
		expect(toMcpToolResult(undefined)).toEqual({ content: [] });
		expect(toMcpToolResult(() => 1)).toEqual({ content: [] });
	});

	it("returns a tool result as it is", () => {
		const result: CallToolResult = { isError: true, content: [{ type: "text", text: "no" }] };

		expect(toMcpToolResult(result)).toBe(result);
	});

	it("throws for a value JSON cannot represent", () => {
		expect(() => toMcpToolResult({ count: 1n })).toThrow(TypeError);
	});
});

describe("denyMcpToolCall", () => {
	it("makes a denial that carries the answer and uses its text as the reason", () => {
		const denial = denyMcpToolCall("403 (action_forbidden): not yours");

		expect(denial).toEqual({
			effect: "deny",
			reason: "403 (action_forbidden): not yours",
			attributes: {},
			result: {
				isError: true,
				content: [{ type: "text", text: "403 (action_forbidden): not yours" }],
			},
		});
		expect(Object.isFrozen(denial)).toBe(true);
	});

	it("always marks a given result as an error and keeps a given reason and policy", () => {
		const denial = denyMcpToolCall(
			{
				content: [{ type: "text", text: "Connect your account." }],
				structuredContent: { code: "x" },
			},
			{ reason: "Not connected.", policy: "connections" },
		);

		expect(denial.result).toEqual({
			isError: true,
			content: [{ type: "text", text: "Connect your account." }],
			structuredContent: { code: "x" },
		});
		expect(denial.reason).toBe("Not connected.");
		expect(denial.policy).toBe("connections");
	});

	it("has a reason when the answer has no text", () => {
		expect(denyMcpToolCall({ content: [] }).reason).toBe("The tool call was refused.");
	});

	it("rejects an answer that is not a tool result", () => {
		expect(() => Reflect.apply(denyMcpToolCall, undefined, [{ content: "no" }])).toThrow(TypeError);
	});
});

describe("tools that return a value", () => {
	let application: INestApplication | undefined;

	afterEach(async () => {
		await application?.close();
		application = undefined;
		trace.entries.length = 0;
	});

	it("converts the value on a server without enhancers", async () => {
		application = await bootstrap([server("plain")], [ValueTools]);
		const session = await connect(application.get(McpRuntimeService).server("plain"));

		try {
			const { client } = session;

			expect(await client.callTool({ name: "order", arguments: { id: "o-1" } })).toMatchObject({
				content: [
					{
						type: "text",
						text: '{"id":"o-1","placedAt":"2026-01-02T03:04:05.000Z","lines":[{"sku":"a","count":2}]}',
					},
				],
				structuredContent: {
					id: "o-1",
					placedAt: "2026-01-02T03:04:05.000Z",
					lines: [{ sku: "a", count: 2 }],
				},
			});
			expect((await client.callTool({ name: "orders", arguments: {} })).content).toEqual([
				{ type: "text", text: '["o-1","o-2"]' },
			]);
			expect((await client.callTool({ name: "note", arguments: {} })).content).toEqual([
				{ type: "text", text: "plain text" },
			]);
			expect((await client.callTool({ name: "nothing", arguments: {} })).content).toEqual([]);
			expect(await client.callTool({ name: "already", arguments: {} })).toMatchObject({
				content: [{ type: "text", text: "kept" }],
				structuredContent: { kept: true },
			});
		} finally {
			await session.close();
		}
	});

	it("converts what interceptors leave, and keeps a result an interceptor or filter made", async () => {
		application = await bootstrap([{ ...server("enhanced"), enhancers: true }], [ValueTools]);
		const session = await connect(application.get(McpRuntimeService).server("enhanced"));

		try {
			const { client } = session;

			expect(await client.callTool({ name: "wrapped", arguments: {} })).toMatchObject({
				content: [{ type: "text", text: '{"value":"inner","total":1}' }],
				structuredContent: { value: "inner", total: 1 },
			});
			expect((await client.callTool({ name: "made", arguments: {} })).content).toEqual([
				{ type: "text", text: "made 7" },
			]);
			expect(await client.callTool({ name: "stock", arguments: {} })).toMatchObject({
				isError: true,
				content: [{ type: "text", text: "stock: none left" }],
			});
		} finally {
			await session.close();
		}
	});

	it("rejects a result option other than value", () => {
		expect(() => {
			Reflect.apply(Tool, undefined, [{ name: "odd", result: "json" }]);
		}).toThrow('MCP tool "odd" result must be "value" when given.');
	});
});

describe("tool authorization", () => {
	let application: INestApplication | undefined;

	afterEach(async () => {
		await application?.close();
		application = undefined;
		trace.entries.length = 0;
	});

	it("runs after the server policy and before handler middleware and the handler", async () => {
		application = await bootstrap(
			[
				{
					...server("ordered"),
					handlerAuthorization: TracingPolicy,
					handlerMiddleware: [TracingMiddleware],
					handlerLifecycleObserver: RecordingObserver,
				},
			],
			[sharedTrace, GuardedTools],
			[sharedTrace, TracingPolicy, TracingMiddleware, RecordingObserver],
		);
		const session = await connect(application.get(McpRuntimeService).server("ordered"));

		try {
			const result = await session.client.callTool({
				name: "cancel",
				arguments: { id: "o-1", role: "admin" },
			});

			expect(result).toMatchObject({ structuredContent: { cancelled: "o-1" } });
			expect(trace.entries).toEqual([
				"operation.started",
				"policy:cancel",
				"authorize:cancel:ordered:o-1",
				"middleware:cancel",
				"handler:cancel:o-1",
				"operation.succeeded",
			]);
		} finally {
			await session.close();
		}
	});

	it("answers a denial made with denyMcpToolCall as the tool's result, before anything else runs", async () => {
		application = await bootstrap(
			[
				{
					...server("answered"),
					handlerMiddleware: [TracingMiddleware],
					handlerLifecycleObserver: RecordingObserver,
				},
			],
			[sharedTrace, GuardedTools],
			[sharedTrace, TracingMiddleware, RecordingObserver],
		);
		const session = await connect(application.get(McpRuntimeService).server("answered"));

		try {
			const result = await session.client.callTool({
				name: "cancel",
				arguments: { id: "o-2", role: "guest" },
			});

			expect(result).toMatchObject({
				isError: true,
				content: [{ type: "text", text: "403 (action_forbidden): guest may not cancel." }],
			});
			expect(trace.entries).toEqual([
				"operation.started",
				"authorize:cancel:answered:o-2",
				"operation.failed:McpAuthorizationError",
			]);
		} finally {
			await session.close();
		}
	});

	it("keeps the fixed authorization error for a plain denial and for a policy that throws", async () => {
		application = await bootstrap([server("closed")], [sharedTrace, GuardedTools]);
		const session = await connect(application.get(McpRuntimeService).server("closed"));

		try {
			for (const role of ["silent", "broken"]) {
				const result = await session.client.callTool({
					name: "cancel",
					arguments: { id: "o-3", role },
				});

				expect(result).toMatchObject({
					isError: true,
					content: [{ type: "text", text: "MCP operation authorization was denied." }],
				});
			}
			expect(trace.entries).toEqual(["authorize:cancel:closed:o-3", "authorize:cancel:closed:o-3"]);
		} finally {
			await session.close();
		}
	});

	it("leaves tools without the option alone", async () => {
		application = await bootstrap([server("mixed")], [sharedTrace, GuardedTools]);
		const session = await connect(application.get(McpRuntimeService).server("mixed"));

		try {
			expect((await session.client.callTool({ name: "open", arguments: {} })).content).toEqual([
				{ type: "text", text: "open" },
			]);
			expect(trace.entries).toEqual(["handler:open"]);
		} finally {
			await session.close();
		}
	});

	it("gives a live registration's authorize the arguments, the principal and the request", async () => {
		application = await bootstrap([server("live")], []);
		const calls: unknown[] = [];
		application.get(McpCapabilitiesService).registerTool(
			{
				name: "github_create_comment",
				inputSchema: z.object({ orgId: z.string(), body: z.string() }),
				authorize: (call) => {
					calls.push({
						name: call.name,
						server: call.serverName,
						orgId: call.arguments.orgId,
						subject: call.principal?.subject,
						clientId: call.request.http?.authInfo?.clientId,
						method: call.request.mcpReq.method,
					});
					return call.arguments.orgId === "acme"
						? allowMcpOperation()
						: denyMcpToolCall(`403 (action_forbidden): no access to ${call.arguments.orgId}.`);
				},
			},
			({ body }) => {
				calls.push("handler");
				return toMcpToolResult({ posted: body });
			},
		);
		const client = new Client(
			{ name: "results-test", version: "1.0.0" },
			{ versionNegotiation: { mode: "auto" } },
		);
		await client.connect(
			new StreamableHTTPClientTransport(new URL("http://live.test/mcp"), {
				fetch: createMcpServerTestFetch(application.get(McpRuntimeService).server("live"), {
					authInfo: { token: "opaque", clientId: "agent-1", scopes: ["actions:write"] },
				}),
			}),
		);

		try {
			const refused = await client.callTool({
				name: "github_create_comment",
				arguments: { orgId: "other", body: "hi" },
			});
			const allowed = await client.callTool({
				name: "github_create_comment",
				arguments: { orgId: "acme", body: "hi" },
			});

			expect(refused).toMatchObject({
				isError: true,
				content: [{ type: "text", text: "403 (action_forbidden): no access to other." }],
			});
			expect(allowed).toMatchObject({ structuredContent: { posted: "hi" } });
			expect(calls).toEqual([
				expect.objectContaining({ orgId: "other", clientId: "agent-1", method: "tools/call" }),
				{
					name: "github_create_comment",
					server: "live",
					orgId: "acme",
					subject: undefined,
					clientId: "agent-1",
					method: "tools/call",
				},
				"handler",
			]);
		} finally {
			await client.close();
		}
	});

	it("lets the server policy answer tools, and denies other handlers the usual way", async () => {
		application = await bootstrap(
			[{ ...server("maintenance"), handlerAuthorization: MaintenancePolicy }],
			[sharedTrace, GuardedTools],
			[MaintenancePolicy],
		);
		const session = await connect(application.get(McpRuntimeService).server("maintenance"));

		try {
			const tool = await session.client.callTool({ name: "open", arguments: {} });
			const resource = await captureFailure(session.client.readResource({ uri: "docs://guide" }));

			expect(tool).toMatchObject({
				isError: true,
				content: [{ type: "text", text: "open is under maintenance." }],
				structuredContent: { code: "maintenance" },
			});
			expect(resource).toBeInstanceOf(Error);
			expect(trace.entries).toEqual([]);
		} finally {
			await session.close();
		}
	});

	it("rejects an authorize option that is not a function", async () => {
		application = await bootstrap([server("strict")], []);
		const capabilities = application.get(McpCapabilitiesService);

		const register = capabilities.registerTool.bind(capabilities);

		const failure = captureSync(() =>
			Reflect.apply(register, undefined, [
				{ name: "odd", authorize: "admin" },
				() => toMcpToolResult("never"),
			]),
		);

		expect(failure).toBeInstanceOf(McpModuleError);
		if (!(failure instanceof McpModuleError)) return;
		expect(failure.code).toBe("INVALID_OPTIONS");
		expect(failure.message).toBe('MCP tool "odd" authorize must be a function.');
	});
});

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
		{ name: "results-test", version: "1.0.0" },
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

function captureSync(task: () => unknown): unknown {
	try {
		task();
		return undefined;
	} catch (error) {
		return error;
	}
}
