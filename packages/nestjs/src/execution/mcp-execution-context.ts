import type { ArgumentsHost, ContextType } from "@nestjs/common";
import type { AuthInfo, McpServerPrincipal, ServerContext } from "@nest-mcp/server";
import { McpModuleError } from "../mcp.errors.ts";
import { McpHandlerCall, NO_HANDLER_ARGUMENTS, isServerContext } from "./mcp-handler-call.ts";
import type { McpHandlerKind } from "./mcp-handler-call.ts";

/** What `context.getType()` returns while a Nest enhancer runs for an MCP handler. */
export const MCP_CONTEXT_TYPE = "mcp";

/**
 * Nest's context types plus `"mcp"`, for `context.getType<McpContextType>()`, so that a
 * comparison with `"mcp"` type-checks next to `"http"`, `"rpc"` and `"ws"`.
 */
export type McpContextType = ContextType | typeof MCP_CONTEXT_TYPE;

/** The MCP session of a call. Modern per-request servers have none. */
export interface McpSession {
	readonly id: string | undefined;
}

/**
 * The MCP view of a Nest `ExecutionContext` or `ArgumentsHost`, for guards, interceptors, pipes,
 * exception filters and parameter decorators that run for an MCP handler:
 *
 * ```ts
 * canActivate(context: ExecutionContext): boolean {
 *   if (context.getType<McpContextType>() !== "mcp") return true;
 *   const mcp = McpExecutionContext.create(context);
 *   return mcp.getKind() !== "tool" || mcp.getPrincipal()?.scopes.includes("tools:call") === true;
 * }
 * ```
 *
 * It reads the host arguments only, so it works with the host an exception filter receives,
 * which has neither `getClass()` nor `getHandler()`.
 */
export class McpExecutionContext {
	readonly #arguments: unknown;
	readonly #request: ServerContext;
	readonly #call: McpHandlerCall;

	private constructor(arguments_: unknown, request: ServerContext, call: McpHandlerCall) {
		this.#arguments = arguments_;
		this.#request = request;
		this.#call = call;
	}

	/**
	 * Builds the MCP view of `context`. Throws unless `context.getType()` is `"mcp"`: check it
	 * first in enhancers that also run for HTTP or another transport.
	 */
	static create(context: ArgumentsHost): McpExecutionContext {
		const type = context.getType<McpContextType>();
		if (type !== MCP_CONTEXT_TYPE) {
			throw new McpModuleError(
				"INVALID_EXECUTION_CONTEXT",
				`McpExecutionContext.create() needs an "${MCP_CONTEXT_TYPE}" context and received "${type}". Check context.getType() before creating it.`,
			);
		}
		const [arguments_, request, call] = context.getArgs<unknown[]>();
		if (!isServerContext(request) || !(call instanceof McpHandlerCall)) {
			throw new McpModuleError(
				"INVALID_EXECUTION_CONTEXT",
				"McpExecutionContext.create() received a host that does not carry an MCP handler call.",
			);
		}
		return new McpExecutionContext(arguments_, request, call);
	}

	/** `"tool"`, `"resource"` (fixed and templated) or `"prompt"`. */
	getKind(): McpHandlerKind {
		return this.#call.kind;
	}

	/** The registered name of the tool, resource or prompt. */
	getName(): string {
		return this.#call.name;
	}

	/** The name of the configured server that received the call. */
	getServerName(): string {
		return this.#call.serverName;
	}

	/**
	 * The validated input: a tool's or prompt's arguments, or a resource template's URI
	 * variables. An empty object when the handler declares none (no schema, a fixed URI), and
	 * when a schema transforms its output into something that is not an object.
	 */
	getArguments(): Readonly<Record<string, unknown>> {
		return isRecord(this.#arguments) ? this.#arguments : NO_HANDLER_ARGUMENTS;
	}

	/** The requested URI of a resource read; `undefined` for tools and prompts. */
	getUri(): URL | undefined {
		return this.#call.uri === undefined ? undefined : new URL(this.#call.uri.href);
	}

	/** The SDK request context: the same object a positional handler receives last. */
	getRequest(): ServerContext {
		return this.#request;
	}

	/** The verified access token of an HTTP call; `undefined` on stdio and anonymous requests. */
	getAuthInfo(): Readonly<AuthInfo> | undefined {
		return this.#request.http?.authInfo;
	}

	/** The token-free principal of the serving unit, after `principalClaims`. */
	getPrincipal(): McpServerPrincipal | undefined {
		return this.#call.principal;
	}

	getSession(): McpSession {
		return Object.freeze({ id: this.#request.sessionId });
	}
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
