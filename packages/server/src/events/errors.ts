import { ProtocolError } from "@modelcontextprotocol/server";
import { McpEventsErrorCode } from "./constants.ts";
import type { McpEventsWebhookErrorReason } from "./types.ts";

/**
 * A JSON-RPC error of the Events extension. Throw one from an {@link McpEventsProvider} method to
 * refuse a request with the extension's codes; the SDK answers it as the JSON-RPC error.
 */
export class McpEventsError extends ProtocolError {
	constructor(code: McpEventsErrorCode, message: string, data?: unknown) {
		super(code, message, data);
		this.name = "McpEventsError";
	}

	/** An unknown event (`kind: "event"`) or no matching subscription (`kind: "subscription"`). */
	static notFound(kind: "event" | "subscription", message: string): McpEventsError {
		return new McpEventsError(McpEventsErrorCode.NotFound, message, { kind });
	}

	/** Not permitted, or access was revoked. */
	static forbidden(message: string): McpEventsError {
		return new McpEventsError(McpEventsErrorCode.Forbidden, message);
	}

	static invalidParams(message: string, data?: unknown): McpEventsError {
		return new McpEventsError(McpEventsErrorCode.InvalidParams, message, data);
	}

	/** A quota is exhausted (`data.limit`, optionally `data.max`). */
	static resourceExhausted(message: string, limit: string, max?: number): McpEventsError {
		return new McpEventsError(McpEventsErrorCode.ResourceExhausted, message, {
			limit,
			...(max === undefined ? {} : { max }),
		});
	}

	/** A feature this server does not offer, such as a delivery mode. */
	static unsupported(message: string, feature: string, value?: string): McpEventsError {
		return new McpEventsError(McpEventsErrorCode.Unsupported, message, {
			feature,
			...(value === undefined ? {} : { value }),
		});
	}

	/** The webhook endpoint failed (verification, or a delivery the server reports synchronously). */
	static callbackEndpoint(message: string, reason: McpEventsWebhookErrorReason): McpEventsError {
		return new McpEventsError(McpEventsErrorCode.CallbackEndpointError, message, { reason });
	}
}

/** The Events error code a thrown value carries, when it is one of the extension's errors. */
export function mcpEventsErrorCode(error: unknown): number | undefined {
	if (error instanceof ProtocolError && typeof error.code === "number") return error.code;
	return undefined;
}
