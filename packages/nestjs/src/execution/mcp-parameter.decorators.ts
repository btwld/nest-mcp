import { createParamDecorator } from "@nestjs/common";
import type { ExecutionContext, PipeTransform, Type } from "@nestjs/common";
import { McpExecutionContext } from "./mcp-execution-context.ts";

/**
 * Marks the parameters this package's decorators bind, per handler method. Nest keeps custom
 * parameter decorators under generated keys, so the mark is how the explorer tells a handler
 * that asks for decorated parameters from one that only carries another library's metadata.
 */
export const MCP_PARAMETERS_METADATA = "@nest-mcp/nestjs:decorated-parameters";

function mcp(context: ExecutionContext): McpExecutionContext {
	return McpExecutionContext.create(context);
}

const argumentsParameter = createParamDecorator(
	(property: string | undefined, context: ExecutionContext): unknown => {
		const values = mcp(context).getArguments();
		return property === undefined ? values : values[property];
	},
	[markParameter],
);

const uriParameter = createParamDecorator(
	(_data: unknown, context: ExecutionContext) => mcp(context).getUri(),
	[markParameter],
);

const principalParameter = createParamDecorator(
	(_data: unknown, context: ExecutionContext) => mcp(context).getPrincipal(),
	[markParameter],
);

const authInfoParameter = createParamDecorator(
	(_data: unknown, context: ExecutionContext) => mcp(context).getAuthInfo(),
	[markParameter],
);

const sessionParameter = createParamDecorator(
	(_data: unknown, context: ExecutionContext) => mcp(context).getSession(),
	[markParameter],
);

const requestParameter = createParamDecorator(
	(_data: unknown, context: ExecutionContext) => mcp(context).getRequest(),
	[markParameter],
);

/**
 * Binds a handler parameter to the validated arguments of the call: a tool's or prompt's
 * arguments, or a resource template's URI variables.
 *
 * - `@McpArgs()` binds the whole object.
 * - `@McpArgs("orderId")` binds one argument by name.
 *
 * Pipes given after the name (or in its place) run on the bound value, after the handler's
 * method, class and global pipes.
 */
export function McpArgs(...pipes: (Type<PipeTransform> | PipeTransform)[]): ParameterDecorator;
export function McpArgs(
	property: string,
	...pipes: (Type<PipeTransform> | PipeTransform)[]
): ParameterDecorator;
export function McpArgs(
	...propertyOrPipes: (string | (Type<PipeTransform> | PipeTransform))[]
): ParameterDecorator {
	const [first, ...rest] = propertyOrPipes;
	return typeof first === "string"
		? argumentsParameter(first, ...pipesOf(rest))
		: argumentsParameter(undefined, ...pipesOf(propertyOrPipes));
}

/** Binds a resource handler parameter to the requested URI, as a `URL`. */
export function McpUri(): ParameterDecorator {
	return uriParameter();
}

/** Binds a handler parameter to the token-free principal of the call, or `undefined`. */
export function McpPrincipal(): ParameterDecorator {
	return principalParameter();
}

/** Binds a handler parameter to the verified access token of an HTTP call, or `undefined`. */
export function McpAuthInfo(): ParameterDecorator {
	return authInfoParameter();
}

/** The MCP session of a call. Modern per-request servers have none. */
export interface McpSession {
	readonly id: string | undefined;
}

/** Binds a handler parameter to the {@link McpSession} of the call. */
export function McpSession(): ParameterDecorator {
	return sessionParameter();
}

/** Binds a handler parameter to the SDK request context a positional handler receives last. */
export function McpRequest(): ParameterDecorator {
	return requestParameter();
}

/** The indexes of a handler method's parameters that this package's decorators bind. */
export function decoratedParameters(prototype: object, methodName: string): readonly number[] {
	const marked: unknown = Reflect.getMetadata(MCP_PARAMETERS_METADATA, prototype, methodName);
	return Array.isArray(marked)
		? marked.filter((index): index is number => typeof index === "number")
		: [];
}

function markParameter(
	target: object,
	propertyKey: string | symbol | undefined,
	parameterIndex: number,
): void {
	if (typeof propertyKey !== "string") {
		throw new TypeError("MCP parameter decorators bind the parameters of a handler method.");
	}
	Reflect.defineMetadata(
		MCP_PARAMETERS_METADATA,
		[...decoratedParameters(target, propertyKey), parameterIndex],
		target,
		propertyKey,
	);
}

function pipesOf(
	values: readonly (string | (Type<PipeTransform> | PipeTransform))[],
): (Type<PipeTransform> | PipeTransform)[] {
	return values.filter(
		(value): value is Type<PipeTransform> | PipeTransform => typeof value !== "string",
	);
}
