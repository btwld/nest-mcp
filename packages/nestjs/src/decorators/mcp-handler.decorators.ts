import { SetMetadata } from "@nestjs/common";
import type {
	CacheHint,
	Icon,
	PromptCallback,
	ReadResourceCallback,
	ReadResourceTemplateCallback,
	ResourceMetadata,
	ResourceTemplate,
	StandardSchemaWithJSON,
	ToolAnnotations,
	ToolCallback,
} from "@nest-mcp/server";
import type { MaybePromise, McpAuthorizationDecision } from "@nest-mcp/core";
import type { McpServerPrincipal, ServerContext } from "@nest-mcp/server";
import type { McpCapabilityVisibility } from "../mcp-capability.types.ts";
import { MCP_HANDLER_METADATA, MCP_TARGETS_METADATA } from "../mcp.tokens.ts";

interface HandlerTarget {
	/** Runtime names receiving this handler. Omit for every configured server. */
	readonly servers?: string | readonly string[];
	/** Discovery visibility. Invocation authorization remains independently mandatory. */
	readonly visibility?: McpCapabilityVisibility;
}

/** One tool call, as the tool's `authorize` option sees it before the call runs. */
export interface McpToolAuthorizationCall<
	InputSchema extends StandardSchemaWithJSON | undefined = StandardSchemaWithJSON | undefined,
> {
	/** The registered name of the tool. */
	readonly name: string;
	/** The name of the configured server that received the call. */
	readonly serverName: string;
	/** The validated arguments; an empty object for a tool without an input schema. */
	readonly arguments: InputSchema extends StandardSchemaWithJSON
		? Parameters<ToolCallback<InputSchema>>[0]
		: Readonly<Record<string, never>>;
	/** The token-free principal of the serving unit, after `principalClaims`. */
	readonly principal: McpServerPrincipal | undefined;
	/** The SDK request context the handler would receive. */
	readonly request: ServerContext;
}

export interface ToolOptions<
	InputSchema extends StandardSchemaWithJSON | undefined = StandardSchemaWithJSON | undefined,
> extends HandlerTarget {
	readonly name: string;
	readonly title?: string;
	readonly description?: string;
	readonly inputSchema?: InputSchema;
	readonly outputSchema?: StandardSchemaWithJSON;
	readonly annotations?: ToolAnnotations;
	readonly icons?: Icon[];
	readonly _meta?: Record<string, unknown>;
	/** Searchable application labels used only by Nest MCP catalog selectors. */
	readonly tags?: readonly string[];
	/**
	 * Decides whether one call of this tool may run. It runs right after the server's
	 * `handlerAuthorization` and before handler middleware, Nest enhancers and the handler, with
	 * the validated arguments. Return `allowMcpOperation()`, `denyMcpOperation()` or, to answer the
	 * refusal as a tool result the model can read, `denyMcpToolCall()`. It fails closed: a thrown
	 * error or anything that is not a decision denies the call.
	 */
	authorize?(
		this: void,
		call: McpToolAuthorizationCall<InputSchema>,
	): MaybePromise<McpAuthorizationDecision>;
}

/** Added to the options of `@Tool()` when the method returns a value instead of a tool result. */
export interface McpToolValueResult {
	/**
	 * The method returns any value. Unless an interceptor or an exception filter already made it
	 * a tool result, it is converted with `toMcpToolResult()`: JSON text, and `structuredContent`
	 * for an object.
	 */
	readonly result: "value";
}

export interface ResourceOptions<
	Uri extends string | ResourceTemplate = string | ResourceTemplate,
> extends HandlerTarget {
	readonly name: string;
	readonly uri: Uri;
	readonly title?: string;
	readonly description?: string;
	readonly mimeType?: string;
	readonly size?: number;
	readonly icons?: Icon[];
	readonly annotations?: ResourceMetadata["annotations"];
	readonly _meta?: Record<string, unknown>;
	readonly cacheHint?: CacheHint;
}

export interface PromptOptions<
	ArgsSchema extends StandardSchemaWithJSON | undefined = StandardSchemaWithJSON | undefined,
> extends HandlerTarget {
	readonly name: string;
	readonly title?: string;
	readonly description?: string;
	readonly argsSchema?: ArgsSchema;
	readonly icons?: Icon[];
	readonly _meta?: Record<string, unknown>;
}

/**
 * Added to the options of `@Tool()`, `@Resource()` or `@Prompt()` when parameter decorators
 * bind the method's parameters.
 */
export interface McpDecoratedParameters {
	/**
	 * Every parameter of the method is bound by a parameter decorator (`@McpArgs()`,
	 * `@McpPrincipal()`, one made with Nest's `createParamDecorator()`...) instead of the
	 * positional layout the SDK calls a handler with. Every server the handler targets must set
	 * `enhancers: true`.
	 */
	readonly parameters: "decorated";
}

export interface ToolHandlerDefinition {
	readonly kind: "tool";
	readonly options: ToolOptions;
	/** Present when parameter decorators bind the method's parameters. */
	readonly parameters?: "decorated";
	/** Present when the method returns a value to convert into the tool result. */
	readonly result?: "value";
}

export interface ResourceHandlerDefinition {
	readonly kind: "resource";
	readonly options: ResourceOptions;
	/** Present when parameter decorators bind the method's parameters. */
	readonly parameters?: "decorated";
}

export interface PromptHandlerDefinition {
	readonly kind: "prompt";
	readonly options: PromptOptions;
	/** Present when parameter decorators bind the method's parameters. */
	readonly parameters?: "decorated";
}

export type HandlerDefinition =
	ToolHandlerDefinition | ResourceHandlerDefinition | PromptHandlerDefinition;

/** Legacy-decorator signature that checks the decorated method without replacing it. */
export type TypedMethodDecorator<ExpectedHandler> = <Handler extends ExpectedHandler>(
	target: object,
	propertyKey: string | symbol,
	descriptor: TypedPropertyDescriptor<Handler>,
) => void;

export type ToolMethodDecorator<InputSchema extends StandardSchemaWithJSON | undefined> =
	TypedMethodDecorator<ToolCallback<InputSchema>>;

export type PromptMethodDecorator<ArgsSchema extends StandardSchemaWithJSON | undefined> =
	TypedMethodDecorator<PromptCallback<ArgsSchema>>;

export type ResourceMethodDecorator<Uri extends string | ResourceTemplate> = TypedMethodDecorator<
	Uri extends string ? ReadResourceCallback : ReadResourceTemplateCallback
>;

/**
 * Checks only what a handler returns: its parameters are bound by parameter decorators, so
 * their types are the method's own.
 */
export type McpDecoratedMethodDecorator<Callback extends (...parameters: never[]) => unknown> =
	TypedMethodDecorator<(...parameters: never[]) => ReturnType<Callback>>;

export function Tool<const InputSchema extends StandardSchemaWithJSON | undefined = undefined>(
	options: ToolOptions<InputSchema> & McpDecoratedParameters & McpToolValueResult,
): TypedMethodDecorator<(...parameters: never[]) => unknown>;
export function Tool<const InputSchema extends StandardSchemaWithJSON | undefined = undefined>(
	options: ToolOptions<InputSchema> & McpDecoratedParameters,
): McpDecoratedMethodDecorator<ToolCallback<InputSchema>>;
export function Tool<const InputSchema extends StandardSchemaWithJSON | undefined = undefined>(
	options: ToolOptions<InputSchema> & McpToolValueResult,
): TypedMethodDecorator<(...parameters: Parameters<ToolCallback<InputSchema>>) => unknown>;
export function Tool<const InputSchema extends StandardSchemaWithJSON | undefined = undefined>(
	options: ToolOptions<InputSchema>,
): ToolMethodDecorator<InputSchema>;
export function Tool(
	options: ToolOptions & Partial<McpDecoratedParameters> & Partial<McpToolValueResult>,
): MethodDecorator {
	const { parameters, result, ...toolOptions } = options;
	const definition = withParameters(freezeToolDefinition(toolOptions), parameters);
	if (result === undefined) return metadataDecorator(definition);
	if (result !== "value") {
		throw new TypeError(`MCP tool "${toolOptions.name}" result must be "value" when given.`);
	}
	return metadataDecorator(Object.freeze({ ...definition, result }));
}

export function Resource<const Uri extends string | ResourceTemplate>(
	options: ResourceOptions<Uri> & McpDecoratedParameters,
): McpDecoratedMethodDecorator<
	Uri extends string ? ReadResourceCallback : ReadResourceTemplateCallback
>;
export function Resource<const Uri extends string | ResourceTemplate>(
	options: ResourceOptions<Uri>,
): ResourceMethodDecorator<Uri>;
export function Resource(
	options: ResourceOptions & Partial<McpDecoratedParameters>,
): MethodDecorator {
	const { parameters, ...resourceOptions } = options;
	return metadataDecorator(withParameters(freezeResourceDefinition(resourceOptions), parameters));
}

export function Prompt<const ArgsSchema extends StandardSchemaWithJSON | undefined = undefined>(
	options: PromptOptions<ArgsSchema> & McpDecoratedParameters,
): McpDecoratedMethodDecorator<PromptCallback<ArgsSchema>>;
export function Prompt<const ArgsSchema extends StandardSchemaWithJSON | undefined = undefined>(
	options: PromptOptions<ArgsSchema>,
): PromptMethodDecorator<ArgsSchema>;
export function Prompt(options: PromptOptions & Partial<McpDecoratedParameters>): MethodDecorator {
	const { parameters, ...promptOptions } = options;
	return metadataDecorator(withParameters(freezePromptDefinition(promptOptions), parameters));
}

/** Supplies a default server target for every MCP handler declared by a provider class. */
export function Targets(...serverNames: readonly [string, ...string[]]): ClassDecorator {
	const normalized = normalizeTargets(serverNames);
	return SetMetadata(MCP_TARGETS_METADATA, normalized);
}

function metadataDecorator(definition: HandlerDefinition): MethodDecorator {
	const decorator = SetMetadata(MCP_HANDLER_METADATA, definition);
	return (target, propertyKey, descriptor) => {
		decorator(target, propertyKey, descriptor);
	};
}

function withParameters(definition: HandlerDefinition, parameters: unknown): HandlerDefinition {
	if (parameters === undefined) return definition;
	if (parameters !== "decorated") {
		throw new TypeError(
			`MCP ${definition.kind} "${definition.options.name}" parameters must be "decorated" when given.`,
		);
	}
	return Object.freeze({ ...definition, parameters });
}

function freezeToolDefinition(options: ToolOptions): ToolHandlerDefinition {
	const { tags, ...sdkOptions } = options;
	const normalizedTags = normalizeTags(tags);
	return Object.freeze({
		kind: "tool",
		options: freezeOptions({
			...sdkOptions,
			...(normalizedTags === undefined ? {} : { tags: normalizedTags }),
		}),
	});
}

function freezeResourceDefinition(options: ResourceOptions): ResourceHandlerDefinition {
	return Object.freeze({ kind: "resource", options: freezeOptions(options) });
}

function freezePromptDefinition(options: PromptOptions): PromptHandlerDefinition {
	return Object.freeze({ kind: "prompt", options: freezeOptions(options) });
}

function freezeOptions<Options extends HandlerTarget>(options: Options): Options {
	const servers = options.servers;
	const normalizedServers =
		servers === undefined
			? undefined
			: typeof servers === "string"
				? normalizeTargets([servers])[0]
				: normalizeTargets(servers);
	return Object.freeze({
		...options,
		...(normalizedServers === undefined ? {} : { servers: normalizedServers }),
	});
}

function normalizeTargets(serverNames: readonly string[]): readonly string[] {
	if (serverNames.length === 0) {
		throw new TypeError("At least one MCP server target is required.");
	}
	const normalized = serverNames.map((serverName, index) => {
		if (typeof serverName !== "string" || serverName.trim().length === 0) {
			throw new TypeError(`MCP target at index ${String(index)} must be a non-empty string.`);
		}
		return serverName.trim();
	});
	if (new Set(normalized).size !== normalized.length) {
		throw new TypeError("MCP class-level targets must not contain duplicates.");
	}
	return Object.freeze(normalized);
}

function normalizeTags(tags: readonly string[] | undefined): readonly string[] | undefined {
	if (tags === undefined) return undefined;
	if (!Array.isArray(tags) || tags.length > 32) {
		throw new TypeError("MCP tool tags must be an array containing at most 32 entries.");
	}
	const normalized = tags.map((tag, index) => {
		if (typeof tag !== "string" || tag.trim().length === 0 || tag.trim().length > 64) {
			throw new TypeError(
				`MCP tool tag at index ${String(index)} must contain between 1 and 64 characters.`,
			);
		}
		return tag.trim();
	});
	if (new Set(normalized).size !== normalized.length) {
		throw new TypeError("MCP tool tags must not contain duplicates.");
	}
	return Object.freeze(normalized);
}
