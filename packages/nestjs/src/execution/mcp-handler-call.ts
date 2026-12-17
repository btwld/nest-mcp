import type { McpServerPrincipal, ServerContext } from "@nest-mcp/server";

export type McpHandlerKind = "tool" | "resource" | "prompt";

/** The arguments of a handler that declares no input: a schemaless tool or prompt, a fixed URI. */
export const NO_HANDLER_ARGUMENTS: Readonly<Record<string, never>> = Object.freeze({});

interface McpHandlerCallInit {
	readonly kind: McpHandlerKind;
	readonly name: string;
	readonly serverName: string;
	readonly uri?: URL;
	readonly principal?: McpServerPrincipal;
}

/**
 * What one handler call is: its kind, name, server, resource URI and principal.
 *
 * It travels as the last element of the Nest host arguments, after the validated arguments and
 * the SDK context. An exception filter's host carries the arguments only (no class, no handler),
 * so the call must be readable from them; nothing is kept in ambient state.
 */
export class McpHandlerCall {
	readonly kind: McpHandlerKind;
	readonly name: string;
	readonly serverName: string;
	readonly uri: URL | undefined;
	readonly principal: McpServerPrincipal | undefined;

	constructor(init: McpHandlerCallInit) {
		this.kind = init.kind;
		this.name = init.name;
		this.serverName = init.serverName;
		this.uri = init.uri;
		this.principal = init.principal;
		Object.freeze(this);
	}
}

/** The host arguments of an MCP handler call, as Nest enhancers receive them from `getArgs()`. */
export type McpHandlerHostArguments = readonly [
	arguments_: unknown,
	context: ServerContext,
	call: McpHandlerCall,
];

export function isServerContext(value: unknown): value is ServerContext {
	if (typeof value !== "object" || value === null || !("mcpReq" in value)) return false;
	const request = value.mcpReq;
	return (
		typeof request === "object" &&
		request !== null &&
		"id" in request &&
		"method" in request &&
		typeof request.method === "string" &&
		"signal" in request &&
		request.signal instanceof AbortSignal
	);
}
