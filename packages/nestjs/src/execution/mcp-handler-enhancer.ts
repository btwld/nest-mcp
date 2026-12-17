import { Injectable } from "@nestjs/common";
import {
	CUSTOM_ROUTE_ARGS_METADATA,
	EXCEPTION_FILTERS_METADATA,
	GUARDS_METADATA,
	INTERCEPTORS_METADATA,
	PARAMTYPES_METADATA,
	PIPES_METADATA,
	ROUTE_ARGS_METADATA,
} from "@nestjs/common/constants";
import { ApplicationConfig, ExternalContextCreator, ModulesContainer } from "@nestjs/core";
import type { ParamsFactory } from "@nestjs/core";
import { McpModuleError } from "../mcp.errors.ts";
import { MCP_CONTEXT_TYPE } from "./mcp-execution-context.ts";
import { McpHandlerCall } from "./mcp-handler-call.ts";
import type { McpHandlerHostArguments } from "./mcp-handler-call.ts";

/** A handler behind Nest's guards, interceptors, pipes and exception filters. */
export type McpEnhancedHandler = (...host: McpHandlerHostArguments) => Promise<unknown>;

/** What a positional handler parameter receives. */
export type McpHandlerParameter = "arguments" | "context" | "uri";

/** A decorated provider method to run through Nest's enhancers. */
export interface McpEnhancerTarget {
	readonly instance: object;
	/** The provider class Nest registered for the instance. */
	readonly metatype: object;
	readonly methodName: string;
	/**
	 * The handler's positional parameters, in order, as the SDK calls it; `"decorated"` when
	 * parameter decorators bind every one of them.
	 */
	readonly parameters: readonly McpHandlerParameter[] | "decorated";
	/** `Class.method`, for error messages. */
	readonly source: string;
}

/**
 * Parameter types of the positional layout. Nest presents every type other than its own body,
 * query and route parameters to pipes as `"custom"`, which these stay clear of.
 */
const PARAMETER_TYPE = Object.freeze({ arguments: 100, context: 101, uri: 102 });

/**
 * Metadata key of the positional layout, in the shape Nest stores route arguments. Private to
 * this package: it exists so a handler without parameter decorators is called with the
 * arguments the SDK gives it.
 */
const POSITIONAL_PARAMETERS_METADATA = "@nest-mcp/nestjs:positional-parameters";

const ENHANCER_METADATA = Object.freeze([
	["guard", GUARDS_METADATA],
	["interceptor", INTERCEPTORS_METADATA],
	["pipe", PIPES_METADATA],
	["exception filter", EXCEPTION_FILTERS_METADATA],
] as const);

const hostParameters: ParamsFactory = {
	exchangeKeyForValue(type: number, _data: unknown, host: readonly unknown[]): unknown {
		const [arguments_, context, call] = host;
		if (type === PARAMETER_TYPE.arguments) return arguments_;
		if (type === PARAMETER_TYPE.context) return context;
		if (type === PARAMETER_TYPE.uri && call instanceof McpHandlerCall) {
			return call.uri === undefined ? undefined : new URL(call.uri.href);
		}
		return undefined;
	},
};

/** The Nest enhancers a provider class or one of its methods declares, as `kind Name` labels. */
export function declaredEnhancers(metatype: object, method: object): readonly string[] {
	const labels: string[] = [];
	for (const [kind, key] of ENHANCER_METADATA) {
		for (const host of [metatype, method]) {
			const declared: unknown = Reflect.getMetadata(key, host);
			if (!Array.isArray(declared)) continue;
			for (const enhancer of declared) labels.push(`${kind} ${enhancerName(enhancer)}`);
		}
	}
	return Object.freeze(labels);
}

/**
 * The handlers that have no provider method (live registrations, catalog meta-tools) run
 * through this one, so the application's global enhancers apply to them too.
 */
@Injectable()
export class McpDynamicHandlerHost {
	readonly #terminals = new WeakMap<McpHandlerCall, () => unknown>();

	/** Makes `terminal` what {@link invoke} runs for `call`. */
	bind(call: McpHandlerCall, terminal: () => unknown): void {
		this.#terminals.set(call, terminal);
	}

	release(call: McpHandlerCall): void {
		this.#terminals.delete(call);
	}

	/** Takes the host arguments as they are: no parameter metadata, so no pipe runs on them. */
	invoke(_arguments: unknown, _context: unknown, call: unknown): unknown {
		const terminal = call instanceof McpHandlerCall ? this.#terminals.get(call) : undefined;
		if (terminal === undefined) {
			throw new McpModuleError(
				"INVALID_HANDLER",
				"A dynamic MCP handler was invoked outside of its handler call.",
			);
		}
		return terminal();
	}
}

/**
 * Runs MCP handlers through Nest's own enhancer pipeline, for the servers that set
 * `enhancers: true`. Nest resolves the enhancers, so method, class and application level
 * registrations apply, with their injected dependencies, in Nest's order.
 */
@Injectable()
export class McpHandlerEnhancer {
	#dynamic: McpEnhancedHandler | undefined;

	constructor(
		private readonly contexts: ExternalContextCreator,
		private readonly config: ApplicationConfig,
		private readonly modules: ModulesContainer,
		private readonly dynamicHost: McpDynamicHandlerHost,
	) {}

	/**
	 * Nest instantiates request- and transient-scoped global enhancers per request context,
	 * which an MCP handler call does not have: they would be skipped. A guard that silently does
	 * not run is worse than a failed bootstrap.
	 */
	assertGlobalEnhancersApply(serverName: string): void {
		const scoped = [
			["APP_GUARD", this.config.getGlobalRequestGuards()],
			["APP_INTERCEPTOR", this.config.getGlobalRequestInterceptors()],
			["APP_PIPE", this.config.getGlobalRequestPipes()],
			["APP_FILTER", this.config.getGlobalRequestFilters()],
		] as const;
		const skipped = scoped.filter(([, wrappers]) => wrappers.length > 0).map(([token]) => token);
		if (skipped.length === 0) return;
		throw new McpModuleError(
			"INVALID_SCOPE",
			`MCP server "${serverName}" enables enhancers, but the application registers request- or transient-scoped global enhancers (${skipped.join(", ")}) that Nest cannot apply to MCP handler calls. Register them with the default scope, or leave enhancers off.`,
		);
	}

	/** Wraps one decorated provider method in its own and the application's enhancers. */
	enhance(target: McpEnhancerTarget): McpEnhancedHandler {
		const method: unknown = Reflect.get(target.instance, target.methodName);
		if (!isCallable(method)) {
			throw new McpModuleError(
				"INVALID_HANDLER",
				`Decorated MCP handler ${target.source} is not callable.`,
			);
		}
		this.#assertEnhancersResolvable(target, method);
		if (target.parameters === "decorated") {
			assertDecoratedParameters(target);
			return this.#create(target.instance, method, target.methodName, ROUTE_ARGS_METADATA);
		}
		definePositionalParameters(target, target.parameters);
		return this.#create(target.instance, method, target.methodName, POSITIONAL_PARAMETERS_METADATA);
	}

	/** Runs a handler that has no provider method through the application's global enhancers. */
	async invokeDynamic(host: McpHandlerHostArguments, terminal: () => unknown): Promise<unknown> {
		this.#dynamic ??= this.#createDynamic();
		const call = host[2];
		this.dynamicHost.bind(call, terminal);
		try {
			return await this.#dynamic(...host);
		} finally {
			this.dynamicHost.release(call);
		}
	}

	#createDynamic(): McpEnhancedHandler {
		return this.#create(
			this.dynamicHost,
			(arguments_, context, call) => this.dynamicHost.invoke(arguments_, context, call),
			"invoke",
			undefined,
		);
	}

	#create(
		instance: object,
		callback: (...arguments_: unknown[]) => unknown,
		methodName: string,
		parametersMetadata: string | undefined,
	): McpEnhancedHandler {
		const enhanced = this.contexts.create(
			instance,
			callback,
			methodName,
			parametersMetadata,
			parametersMetadata === undefined ? undefined : hostParameters,
			undefined,
			undefined,
			{ guards: true, interceptors: true, filters: true },
			MCP_CONTEXT_TYPE,
		);
		return async (...host) => {
			const output: unknown = await enhanced(...host);
			return output;
		};
	}

	/**
	 * Nest resolves an enhancer referenced by class from the injectables of the module that
	 * provides the handler's class, and drops one it does not find there without a word. Refuse
	 * the handler instead: a dropped guard is an open door.
	 */
	#assertEnhancersResolvable(target: McpEnhancerTarget, method: object): void {
		const unresolved: string[] = [];
		for (const [, key] of ENHANCER_METADATA) {
			for (const host of [target.metatype, method]) {
				const declared: unknown = Reflect.getMetadata(key, host);
				if (!Array.isArray(declared)) continue;
				for (const enhancer of declared) {
					if (typeof enhancer !== "function") continue;
					if (!this.#isInjectable(enhancer)) unresolved.push(enhancerName(enhancer));
				}
			}
		}
		if (unresolved.length === 0) return;
		throw new McpModuleError(
			"INVALID_HANDLER",
			`Nest cannot resolve the enhancers of MCP handler ${target.source} (${unresolved.join(", ")}). List the handler's class in a module's providers, or pass enhancer instances to the decorators.`,
		);
	}

	#isInjectable(enhancer: object): boolean {
		for (const moduleRef of this.modules.values()) {
			for (const token of moduleRef.injectables.keys()) {
				if (token === enhancer) return true;
			}
		}
		return false;
	}
}

/**
 * With decorated parameters Nest passes `undefined` for a parameter no decorator binds, and for
 * one bound by an HTTP decorator (`@Body()`, `@Req()`), since an MCP call has no HTTP request.
 * Both are refused here, at bootstrap.
 */
function assertDecoratedParameters(target: McpEnhancerTarget): void {
	const metadata: unknown = Reflect.getMetadata(
		ROUTE_ARGS_METADATA,
		target.instance.constructor,
		target.methodName,
	);
	const bound = new Set<number>();
	for (const key of typeof metadata === "object" && metadata !== null
		? Object.keys(metadata)
		: []) {
		const index = Number(key.slice(key.lastIndexOf(":") + 1));
		if (!key.includes(CUSTOM_ROUTE_ARGS_METADATA)) {
			throw new McpModuleError(
				"INVALID_HANDLER",
				`Parameter ${String(index)} of MCP handler ${target.source} is bound by a decorator that reads an HTTP request. Use an MCP parameter decorator, or one made with createParamDecorator().`,
			);
		}
		bound.add(index);
	}
	const declared: unknown = Reflect.getMetadata(
		PARAMTYPES_METADATA,
		target.instance,
		target.methodName,
	);
	const count = Math.max(
		Array.isArray(declared) ? declared.length : 0,
		...[...bound].map((index) => index + 1),
	);
	for (let index = 0; index < count; index += 1) {
		if (bound.has(index)) continue;
		throw new McpModuleError(
			"INVALID_HANDLER",
			`Parameter ${String(index)} of MCP handler ${target.source} has no parameter decorator. With parameters: "decorated" every parameter needs one, such as @McpArgs() or @McpRequest().`,
		);
	}
}

function definePositionalParameters(
	target: McpEnhancerTarget,
	parameters: readonly McpHandlerParameter[],
): void {
	const metadata = positionalParameters(parameters.map((parameter) => PARAMETER_TYPE[parameter]));
	// Nest reads parameter metadata from the class that declared the method, which a class
	// decorator that wraps the class does not share with the registered class.
	const prototype: unknown = Reflect.get(target.metatype, "prototype");
	const declaring: unknown =
		typeof prototype === "object" && prototype !== null
			? Reflect.get(prototype, "constructor")
			: undefined;
	for (const host of new Set([target.metatype, declaring])) {
		if (typeof host !== "function") continue;
		Reflect.defineMetadata(POSITIONAL_PARAMETERS_METADATA, metadata, host, target.methodName);
	}
}

/** The `"<type>:<index>"` records Nest keeps for route arguments. */
function positionalParameters(
	types: readonly number[],
): Record<string, { index: number; data: undefined; pipes: never[] }> {
	return Object.fromEntries(
		types.map((type, index) => [
			`${String(type)}:${String(index)}`,
			{ index, data: undefined, pipes: [] },
		]),
	);
}

function enhancerName(enhancer: unknown): string {
	if (typeof enhancer === "function") return enhancer.name || "<anonymous>";
	if (typeof enhancer === "object" && enhancer !== null) {
		return enhancer.constructor.name || "<anonymous>";
	}
	return String(enhancer);
}

function isCallable(value: unknown): value is (...arguments_: unknown[]) => unknown {
	return typeof value === "function";
}
