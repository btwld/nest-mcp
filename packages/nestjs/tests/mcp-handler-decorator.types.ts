import { fromJsonSchema } from "@nest-mcp/server";
import { z } from "zod/v4";
import {
	McpArgs,
	McpAuthInfo,
	McpPrincipal,
	McpRequest,
	McpSession,
	McpUri,
	Prompt,
	Resource,
	Tool,
	allowMcpOperation,
	createMcpHandlerPassthroughMiddleware,
	denyMcpToolCall,
} from "../src/index.ts";
import type {
	AuthInfo,
	McpDecoratedMethodDecorator,
	McpDecoratedParameters,
	McpHandlerInvocationInput,
	McpToolAuthorizationCall,
	McpToolCallDenial,
	McpToolValueResult,
	McpHandlerInvocationOutputFor,
	PromptMethodDecorator,
	PromptOptions,
	ReadResourceResult,
	ResourceMethodDecorator,
	ResourceOptions,
	McpServerPrincipal,
	ServerContext,
	ToolMethodDecorator,
	ToolOptions,
} from "../src/index.ts";

type IsAssignable<Source, Target> = [Source] extends [Target] ? true : false;
type AssertFalse<Value extends false> = Value;
type ToolInvocation = McpHandlerInvocationInput & { readonly kind: "tool" };
type PublicRuntimeApi = typeof import("../src/index.ts");

/** Proves a resource result cannot cross a tool invocation discriminator. */
export type ToolInvocationRejectsResourceResult = AssertFalse<
	IsAssignable<ReadResourceResult, McpHandlerInvocationOutputFor<ToolInvocation>>
>;

/** Proves the unprefixed capability decorator types are exported by the public barrel. */
export type CapabilityDecoratorApi = {
	readonly options: ToolOptions | PromptOptions | ResourceOptions;
	readonly method:
		| ToolMethodDecorator<undefined>
		| PromptMethodDecorator<undefined>
		| ResourceMethodDecorator<string>;
};

/** Prevents the removed prefixed decorator values from returning to the public API. */
export type LegacyCapabilityDecoratorNamesAreAbsent = [
	AssertFalse<"McpTool" extends keyof PublicRuntimeApi ? true : false>,
	AssertFalse<"McpPrompt" extends keyof PublicRuntimeApi ? true : false>,
	AssertFalse<"McpResource" extends keyof PublicRuntimeApi ? true : false>,
	AssertFalse<"McpTargets" extends keyof PublicRuntimeApi ? true : false>,
];

createMcpHandlerPassthroughMiddleware(async (_operation, next) => {
	await next();
});

// @ts-expect-error Passthrough handler middleware cannot replace the SDK capability result.
createMcpHandlerPassthroughMiddleware(async () => ({ content: [] }));

const inputSchema = fromJsonSchema<{ name: string }>({
	type: "object",
	properties: { name: { type: "string" } },
	required: ["name"],
});
const zodInputSchema = z.object({ count: z.coerce.number() });

class ValidDecoratedHandlers {
	@Tool({ name: "greet", inputSchema })
	greet({ name }: { name: string }) {
		return { content: [{ type: "text" as const, text: name }] };
	}

	@Tool({ name: "count", inputSchema: zodInputSchema })
	count({ count }: z.output<typeof zodInputSchema>) {
		return { content: [{ type: "text" as const, text: String(count) }] };
	}

	@Prompt({ name: "summarize", argsSchema: inputSchema })
	summarize({ name }: { name: string }) {
		return {
			messages: [{ role: "user" as const, content: { type: "text" as const, text: name } }],
		};
	}

	@Resource({ name: "guide", uri: "docs://guide" })
	guide(uri: URL) {
		return { contents: [{ uri: uri.href, text: "guide" }] };
	}
}

class InvalidDecoratedHandlers {
	// @ts-expect-error The schema requires a string-valued name argument.
	@Tool({ name: "invalid", inputSchema })
	invalid({ name }: { name: number }) {
		return { content: [{ type: "text" as const, text: String(name) }] };
	}

	// @ts-expect-error Zod coercion produces a number for the handler.
	@Tool({ name: "invalid-zod", inputSchema: zodInputSchema })
	invalidZod({ count }: { count: string }) {
		return { content: [{ type: "text" as const, text: count }] };
	}
}

void ValidDecoratedHandlers;
void InvalidDecoratedHandlers;

/** With decorated parameters the method's own parameter types stand; its result is still checked. */
class DecoratedParameterHandlers {
	@Tool({ name: "decorated-greet", inputSchema, parameters: "decorated" })
	greet(
		@McpArgs("name") name: string,
		@McpPrincipal() principal: McpServerPrincipal | undefined,
		@McpAuthInfo() authInfo: Readonly<AuthInfo> | undefined,
		@McpSession() session: McpSession,
		@McpRequest() request: ServerContext,
	) {
		const who = principal?.subject ?? authInfo?.clientId ?? session.id ?? request.mcpReq.method;
		return { content: [{ type: "text" as const, text: `${name}:${who}` }] };
	}

	@Resource({ name: "decorated-guide", uri: "docs://decorated", parameters: "decorated" })
	guide(@McpUri() uri: URL | undefined) {
		return { contents: [{ uri: uri?.href ?? "docs://decorated", text: "guide" }] };
	}

	@Prompt({ name: "decorated-summarize", argsSchema: inputSchema, parameters: "decorated" })
	summarize(@McpArgs() input: { name: string }) {
		return {
			messages: [{ role: "user" as const, content: { type: "text" as const, text: input.name } }],
		};
	}

	// @ts-expect-error A tool with decorated parameters must still return a tool result.
	@Tool({ name: "decorated-wrong-result", parameters: "decorated" })
	wrongResult(@McpArgs() input: object) {
		return { contents: [{ uri: "docs://x", text: JSON.stringify(input) }] };
	}

	// @ts-expect-error Without the option a tool keeps the positional signature.
	@Tool({ name: "positional-wrong-parameters", inputSchema })
	wrongParameters(@McpArgs("name") name: number) {
		return { content: [{ type: "text" as const, text: String(name) }] };
	}
}

// @ts-expect-error The only value of the option is "decorated".
Tool({ name: "positional-option", parameters: "positional" });

export type DecoratedParameterApi = [
	typeof DecoratedParameterHandlers,
	McpDecoratedParameters,
	McpDecoratedMethodDecorator<() => ReadResourceResult>,
];

/** A tool that returns a value keeps its parameter typing and may return anything. */
class ValueResultHandlers {
	@Tool({ name: "value-greet", inputSchema, result: "value" })
	greet({ name }: { name: string }) {
		return { greeting: name };
	}

	@Tool({ name: "value-decorated", inputSchema, parameters: "decorated", result: "value" })
	decorated(@McpArgs("name") name: string) {
		return name.length;
	}

	// @ts-expect-error A value result keeps the positional parameter types.
	@Tool({ name: "value-wrong-parameters", inputSchema, result: "value" })
	wrongParameters(input: { name: number }) {
		return input.name;
	}

	// @ts-expect-error Without the option a tool returns a tool result.
	@Tool({ name: "plain-value", inputSchema })
	plain({ name }: { name: string }) {
		return { greeting: name };
	}
}

/** A tool's authorize option sees the validated arguments with the schema's output type. */
Tool({
	name: "authorized",
	inputSchema,
	authorize: (call) => {
		const name: string = call.arguments.name;
		return name === call.principal?.subject ? allowMcpOperation() : denyMcpToolCall("Not yours.");
	},
});

const unschematizedCall: McpToolAuthorizationCall<undefined>["arguments"] = {};

// @ts-expect-error The option returns an authorization decision, not a boolean.
Tool({ name: "boolean-authorize", authorize: () => true });

// @ts-expect-error The only value of the option is "value".
Tool({ name: "json-result", result: "json" });

export type ToolResultApi = [
	typeof ValueResultHandlers,
	typeof unschematizedCall,
	McpToolValueResult,
	McpToolCallDenial,
];
