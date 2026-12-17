import {
	Body,
	Injectable,
	ParseIntPipe,
	SetMetadata,
	UseGuards,
	UsePipes,
	createParamDecorator,
} from "@nestjs/common";
import type {
	ArgumentMetadata,
	CanActivate,
	ExecutionContext,
	INestApplication,
	PipeTransform,
	Provider,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import {
	Client,
	InMemoryTransport,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { McpServerRuntime } from "@nest-mcp/server";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
	McpArgs,
	McpAuthInfo,
	McpExecutionContext,
	McpModule,
	McpModuleError,
	McpPrincipal,
	McpRequest,
	McpRuntimeService,
	McpSession,
	McpUri,
	Prompt,
	Resource,
	ResourceTemplate,
	Tool,
} from "../src/index.ts";
import type {
	AuthInfo,
	CallToolResult,
	McpNestServerDefinition,
	McpServerPrincipal,
	ServerContext,
} from "../src/index.ts";
import { createMcpServerTestFetch } from "../src/testing/index.ts";

function text(value: string): CallToolResult {
	return { content: [{ type: "text", text: value }] };
}

/** What the pipes of one test saw, in order. */
@Injectable()
class PipeLog {
	readonly entries: string[] = [];
}

@Injectable()
class RecordingPipe implements PipeTransform {
	constructor(private readonly log: PipeLog) {}

	transform(value: unknown, metadata: ArgumentMetadata): unknown {
		this.log.entries.push(
			`${metadata.type}:${String(metadata.data)}:${String(metadata.metatype?.name)}`,
		);
		return value;
	}
}

class DoublingPipe implements PipeTransform {
	transform(value: unknown): unknown {
		return typeof value === "number" ? value * 2 : value;
	}
}

/** An application decorator, made with Nest's own factory from the MCP view of the call. */
const Caller = createParamDecorator((_data: unknown, context: ExecutionContext) => {
	const mcp = McpExecutionContext.create(context);
	return `${mcp.getPrincipal()?.subject ?? "anonymous"} calling ${mcp.getName()}`;
});

const REQUIRED_SCOPE = "test:scope";

@Injectable()
class ScopeGuard implements CanActivate {
	constructor(private readonly reflector: Reflector) {}

	canActivate(context: ExecutionContext): boolean {
		const scope = this.reflector.get<string | undefined>(REQUIRED_SCOPE, context.getHandler());
		if (scope === undefined) return true;
		return McpExecutionContext.create(context).getPrincipal()?.scopes.includes(scope) === true;
	}
}

const transferInput = z.object({ from: z.string(), to: z.string(), amount: z.string() });

@Injectable()
class AccountTools {
	@Tool({ name: "transfer", inputSchema: transferInput, parameters: "decorated" })
	@SetMetadata(REQUIRED_SCOPE, "accounts:write")
	@UseGuards(ScopeGuard)
	transfer(
		@McpArgs() input: z.output<typeof transferInput>,
		@McpArgs("amount", ParseIntPipe, new DoublingPipe()) doubled: number,
		@McpPrincipal() principal: McpServerPrincipal | undefined,
		@McpAuthInfo() authInfo: Readonly<AuthInfo> | undefined,
		@McpSession() session: McpSession,
		@McpRequest() request: ServerContext,
		@Caller() caller: string,
	) {
		return text(
			JSON.stringify({
				input,
				doubled,
				subject: principal?.subject,
				clientId: authInfo?.clientId,
				session: session.id ?? null,
				method: request.mcpReq.method,
				caller,
			}),
		);
	}

	@Tool({ name: "count", inputSchema: z.object({ value: z.string() }), parameters: "decorated" })
	@UsePipes(RecordingPipe)
	count(@McpArgs("value", ParseIntPipe) value: number, @McpArgs() all: object) {
		return text(`${typeof value}:${String(value)}:${Object.keys(all).join(",")}`);
	}

	@Tool({ name: "whoami", parameters: "decorated" })
	whoami(@McpPrincipal() principal: McpServerPrincipal | undefined) {
		return text(principal?.subject ?? "anonymous");
	}

	@Tool({ name: "noop", parameters: "decorated" })
	noop() {
		return text("done");
	}

	@Resource({ name: "guide", uri: "docs://guide", parameters: "decorated" })
	guide(@McpUri() uri: URL, @McpArgs() variables: object) {
		return {
			contents: [{ uri: uri.href, text: `guide:${String(Object.keys(variables).length)}` }],
		};
	}

	@Resource({
		name: "statement",
		uri: new ResourceTemplate("accounts://{account}/statements/{month}", { list: undefined }),
		parameters: "decorated",
	})
	statement(
		@McpUri() uri: URL,
		@McpArgs("account") account: string,
		@McpArgs("month", ParseIntPipe) month: number,
	) {
		return { contents: [{ uri: uri.href, text: `${account}:${String(month + 1)}` }] };
	}

	@Prompt({
		name: "explain",
		argsSchema: z.object({ topic: z.string() }),
		parameters: "decorated",
	})
	explain(@McpArgs("topic") topic: string, @McpRequest() request: ServerContext) {
		return {
			messages: [
				{
					role: "user" as const,
					content: { type: "text" as const, text: `${topic} via ${request.mcpReq.method}` },
				},
			],
		};
	}
}

@Injectable()
class ClaimsProvider {
	resolvePrincipalClaims(authInfo: { readonly clientId: string }) {
		return { subject: `user-${authInfo.clientId}` };
	}
}

@Injectable()
class UndeclaredDecoratedParameters {
	@Tool({ name: "undeclared", inputSchema: z.object({ id: z.string() }) })
	undeclared(@McpArgs() input: { id: string }, _context: ServerContext) {
		return text(input.id);
	}
}

@Injectable()
class LeadingUnboundParameter {
	@Tool({ name: "leading", inputSchema: z.object({ id: z.string() }), parameters: "decorated" })
	leading(_context: ServerContext, @McpArgs("id") id: string) {
		return text(id);
	}
}

@Injectable()
class TrailingUnboundParameter {
	@Tool({ name: "trailing", inputSchema: z.object({ id: z.string() }), parameters: "decorated" })
	trailing(@McpArgs("id") id: string, _context: ServerContext) {
		return text(id);
	}
}

@Injectable()
class HttpBoundParameter {
	@Tool({ name: "http-bound", inputSchema: z.object({ id: z.string() }), parameters: "decorated" })
	httpBound(@Body() body: unknown) {
		return text(String(body));
	}
}

describe("MCP parameter decorators", () => {
	let application: INestApplication | undefined;

	afterEach(async () => {
		await application?.close();
		application = undefined;
	});

	it("binds the arguments, one argument through pipes, the caller and the request", async () => {
		application = await bootstrap(
			[{ ...server("accounts"), enhancers: true, principalClaims: ClaimsProvider }],
			[PipeLog, AccountTools],
			[ClaimsProvider],
		);
		const client = new Client(
			{ name: "parameters-test", version: "1.0.0" },
			{ versionNegotiation: { mode: "auto" } },
		);
		await client.connect(
			new StreamableHTTPClientTransport(new URL("http://accounts.test/mcp"), {
				fetch: createMcpServerTestFetch(application.get(McpRuntimeService).server("accounts"), {
					authInfo: { token: "opaque", clientId: "agent-1", scopes: ["accounts:write"] },
				}),
			}),
		);

		try {
			const result = await client.callTool({
				name: "transfer",
				arguments: { from: "a", to: "b", amount: "21" },
			});

			expect(result.isError).toBeUndefined();
			expect(result.content).toEqual([
				{
					type: "text",
					text: JSON.stringify({
						input: { from: "a", to: "b", amount: "21" },
						doubled: 42,
						subject: "user-agent-1",
						clientId: "agent-1",
						session: null,
						method: "tools/call",
						caller: "user-agent-1 calling transfer",
					}),
				},
			]);
		} finally {
			await client.close();
		}
	});

	it("still runs guards with the decorated method as the handler", async () => {
		application = await bootstrap(
			[{ ...server("accounts"), enhancers: true }],
			[PipeLog, AccountTools],
		);
		const session = await connect(application.get(McpRuntimeService).server("accounts"));

		try {
			const result = await session.client.callTool({
				name: "transfer",
				arguments: { from: "a", to: "b", amount: "1" },
			});

			expect(result).toMatchObject({
				isError: true,
				content: [{ type: "text", text: "Forbidden resource" }],
			});
		} finally {
			await session.close();
		}
	});

	it("runs method pipes and parameter pipes on each bound value, as custom parameters", async () => {
		application = await bootstrap(
			[{ ...server("accounts"), enhancers: true }],
			[PipeLog, AccountTools],
		);
		const session = await connect(application.get(McpRuntimeService).server("accounts"));

		try {
			const counted = await session.client.callTool({ name: "count", arguments: { value: "7" } });
			const refused = await session.client.callTool({ name: "count", arguments: { value: "x" } });

			expect(counted.content).toEqual([{ type: "text", text: "number:7:value" }]);
			expect(refused).toMatchObject({
				isError: true,
				content: [{ type: "text", text: "Validation failed (numeric string is expected)" }],
			});
			expect(application.get(PipeLog).entries.slice(0, 2).toSorted()).toEqual([
				"custom:undefined:Object",
				"custom:value:Number",
			]);
		} finally {
			await session.close();
		}
	});

	it("binds handlers of every kind, with or without parameters", async () => {
		application = await bootstrap(
			[{ ...server("accounts"), enhancers: true }],
			[PipeLog, AccountTools],
		);
		const session = await connect(application.get(McpRuntimeService).server("accounts"));

		try {
			const { client } = session;

			expect((await client.callTool({ name: "whoami", arguments: {} })).content).toEqual([
				{ type: "text", text: "anonymous" },
			]);
			expect((await client.callTool({ name: "noop", arguments: {} })).content).toEqual([
				{ type: "text", text: "done" },
			]);
			expect((await client.readResource({ uri: "docs://guide" })).contents).toEqual([
				{ uri: "docs://guide", text: "guide:0" },
			]);
			expect(
				(await client.readResource({ uri: "accounts://acme/statements/11" })).contents,
			).toEqual([{ uri: "accounts://acme/statements/11", text: "acme:12" }]);
			expect(
				(await client.getPrompt({ name: "explain", arguments: { topic: "fees" } })).messages,
			).toEqual([{ role: "user", content: { type: "text", text: "fees via prompts/get" } }]);
		} finally {
			await session.close();
		}
	});

	it("fails bootstrap when a server without enhancers hosts a handler with decorated parameters", async () => {
		const failure = await captureFailure(bootstrap([server("plain")], [PipeLog, AccountTools]));

		expect(failure).toBeInstanceOf(McpModuleError);
		if (!(failure instanceof McpModuleError)) return;
		expect(failure.code).toBe("INVALID_HANDLER");
		expect(failure.message).toContain('needs enhancers: true on server "plain"');
	});

	it.each([
		[
			"MCP parameter decorators without the option",
			UndeclaredDecoratedParameters,
			'UndeclaredDecoratedParameters.undeclared uses MCP parameter decorators. Add parameters: "decorated"',
		],
		[
			"a parameter no decorator binds, before a bound one",
			LeadingUnboundParameter,
			"Parameter 0 of MCP handler LeadingUnboundParameter.leading has no parameter decorator",
		],
		[
			"a parameter no decorator binds, after the bound ones",
			TrailingUnboundParameter,
			"Parameter 1 of MCP handler TrailingUnboundParameter.trailing has no parameter decorator",
		],
		[
			"a parameter bound by an HTTP decorator",
			HttpBoundParameter,
			"Parameter 0 of MCP handler HttpBoundParameter.httpBound is bound by a decorator that reads an HTTP request",
		],
	])("fails bootstrap for %s", async (_case, handlers, message) => {
		const failure = await captureFailure(
			bootstrap([{ ...server("strict"), enhancers: true }], [handlers]),
		);

		expect(failure).toBeInstanceOf(McpModuleError);
		if (!(failure instanceof McpModuleError)) return;
		expect(failure.code).toBe("INVALID_HANDLER");
		expect(failure.message).toContain(message);
	});

	it("rejects a parameters option other than decorated", () => {
		expect(() => {
			Reflect.apply(Tool, undefined, [{ name: "odd", parameters: "positional" }]);
		}).toThrow('MCP tool "odd" parameters must be "decorated" when given.');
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
		{ name: "parameters-test", version: "1.0.0" },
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
