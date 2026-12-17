import type { ExecutionContext } from "@nestjs/common";
import { McpExecutionContext } from "../src/index.ts";
import type {
	AuthInfo,
	McpContextType,
	McpHandlerKind,
	McpNestServerDefinition,
	McpServerPrincipal,
	McpSession,
	ServerContext,
} from "../src/index.ts";

type IsExact<Left, Right> = [Left] extends [Right]
	? [Right] extends [Left]
		? true
		: false
	: false;
type AssertTrue<Value extends true> = Value;

declare const context: ExecutionContext;

/** The MCP context type compares with "mcp" next to Nest's own types. */
export const isMcpContext: boolean = context.getType<McpContextType>() === "mcp";
export const isHttpContext: boolean = context.getType<McpContextType>() === "http";

// @ts-expect-error Nest's own context types do not include "mcp".
export const isNotComparable: boolean = context.getType() === "mcp";

const mcp = McpExecutionContext.create(context);

/** Proves the accessors keep their documented types. */
export type ExecutionContextAccessors = [
	AssertTrue<IsExact<ReturnType<typeof mcp.getKind>, McpHandlerKind>>,
	AssertTrue<IsExact<McpHandlerKind, "tool" | "resource" | "prompt">>,
	AssertTrue<IsExact<ReturnType<typeof mcp.getName>, string>>,
	AssertTrue<IsExact<ReturnType<typeof mcp.getServerName>, string>>,
	AssertTrue<IsExact<ReturnType<typeof mcp.getUri>, URL | undefined>>,
	AssertTrue<IsExact<ReturnType<typeof mcp.getRequest>, ServerContext>>,
	AssertTrue<IsExact<ReturnType<typeof mcp.getAuthInfo>, Readonly<AuthInfo> | undefined>>,
	AssertTrue<IsExact<ReturnType<typeof mcp.getPrincipal>, McpServerPrincipal | undefined>>,
	AssertTrue<IsExact<ReturnType<typeof mcp.getSession>, McpSession>>,
];

/** Arguments are an object of unknown values: a guard narrows what it reads. */
export const callArguments: Readonly<Record<string, unknown>> = mcp.getArguments();
export const oneArgument: unknown = mcp.getArguments()["id"];

// @ts-expect-error A value read from the arguments is unknown until it is narrowed.
export const unsafeArgument: string = mcp.getArguments()["id"];

// @ts-expect-error The execution context is created from a host, never constructed directly.
export const constructed = new McpExecutionContext();

export const enhancedServer: McpNestServerDefinition = {
	name: "orders",
	serverInfo: { name: "orders", version: "1.0.0" },
	enhancers: true,
};

export const invalidEnhancersOption: McpNestServerDefinition = {
	name: "orders",
	serverInfo: { name: "orders", version: "1.0.0" },
	// @ts-expect-error The option is a boolean.
	enhancers: "yes",
};
