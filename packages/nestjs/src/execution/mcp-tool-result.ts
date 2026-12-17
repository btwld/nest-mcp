import { isCallToolResult } from "@modelcontextprotocol/server";
import { denyMcpOperation } from "@nest-mcp/core";
import type { McpAuthorizationDecisionInit, McpAuthorizationDenyDecision } from "@nest-mcp/core";
import type { CallToolResult } from "@nest-mcp/server";

/**
 * A value as a tool result.
 *
 * - A value that already is a tool result is returned as it is.
 * - A string becomes one text block.
 * - `undefined` becomes a result without content.
 * - Anything else becomes its JSON as one text block, for clients that read only `content`, and
 *   `structuredContent` when that JSON is an object.
 *
 * Throws what `JSON.stringify()` throws for a value JSON cannot represent.
 */
export function toMcpToolResult(value: unknown): CallToolResult {
	if (isCallToolResult(value)) return value;
	if (value === undefined) return { content: [] };
	if (typeof value === "string") return { content: [{ type: "text", text: value }] };
	const text: string | undefined = JSON.stringify(value);
	if (text === undefined) return { content: [] };
	const json: unknown = JSON.parse(text);
	return {
		content: [{ type: "text", text }],
		...(isJsonObject(json) ? { structuredContent: json } : {}),
	};
}

/** A denial that answers a tool call with a tool result instead of the authorization error. */
export interface McpToolCallDenial extends McpAuthorizationDenyDecision {
	/** What the client receives as the tool's answer. Always `isError: true`. */
	readonly result: CallToolResult;
}

/**
 * Denies a tool call and answers it with a tool result the model can read, where
 * `denyMcpOperation()` answers with the fixed authorization error.
 *
 * Return it from a tool's `authorize` option or from the server's `handlerAuthorization` policy.
 * Pass the text of the answer, or a tool result (content blocks, `structuredContent`, `_meta`);
 * the answer is always marked `isError: true`. For a resource or a prompt it is an ordinary
 * denial.
 *
 * `init.reason` is what lifecycle observers record; it defaults to the text of the answer.
 */
export function denyMcpToolCall(
	answer: string | CallToolResult,
	init: McpAuthorizationDecisionInit = {},
): McpToolCallDenial {
	if (typeof answer !== "string" && !isCallToolResult(answer)) {
		throw new TypeError("denyMcpToolCall() needs the text of the answer or a tool result.");
	}
	const result: CallToolResult =
		typeof answer === "string"
			? { isError: true, content: [{ type: "text", text: answer }] }
			: { ...answer, isError: true };
	const { reason = firstText(result) ?? "The tool call was refused.", ...rest } = init;
	return Object.freeze({ ...denyMcpOperation(reason, rest), result: Object.freeze(result) });
}

/** The tool result a decision carries, when it is a denial made with {@link denyMcpToolCall}. */
export function toolCallDenialResult(decision: unknown): CallToolResult | undefined {
	if (typeof decision !== "object" || decision === null) return undefined;
	if (!("effect" in decision) || decision.effect !== "deny" || !("result" in decision)) {
		return undefined;
	}
	return isCallToolResult(decision.result) ? { ...decision.result, isError: true } : undefined;
}

function firstText(result: CallToolResult): string | undefined {
	for (const block of result.content) {
		if (block.type === "text" && block.text.trim().length > 0) return block.text;
	}
	return undefined;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
