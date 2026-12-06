/** The MCP Events extension identifier (SEP-3415). */
export const MCP_EVENTS_EXTENSION_ID = "io.modelcontextprotocol/events";

/** JSON-RPC methods of the Events extension. */
export const McpEventsMethod = Object.freeze({
	List: "events/list",
	Poll: "events/poll",
	Stream: "events/stream",
	Subscribe: "events/subscribe",
	Unsubscribe: "events/unsubscribe",
} as const);

/** Notifications an `events/stream` request emits while it is open. */
export const McpEventsNotification = Object.freeze({
	Active: "notifications/events/active",
	Event: "notifications/events/event",
	Error: "notifications/events/error",
	Heartbeat: "notifications/events/heartbeat",
	Terminated: "notifications/events/terminated",
	ListChanged: "notifications/events/list_changed",
} as const);

/** `_meta` key every stream notification carries: the `events/stream` request id. */
export const MCP_EVENTS_SUBSCRIPTION_ID_META_KEY = "io.modelcontextprotocol/subscriptionId";

/** Header naming the webhook subscription a delivery belongs to. */
export const MCP_EVENTS_SUBSCRIPTION_ID_HEADER = "X-MCP-Subscription-Id";

/** JSON-RPC error codes the extension defines (`-32020` to `-32099` are reserved for it). */
export const McpEventsErrorCode = Object.freeze({
	InvalidParams: -32_602,
	HeaderMismatch: -32_020,
	NotFound: -32_023,
	Forbidden: -32_024,
	ResourceExhausted: -32_025,
	Unsupported: -32_026,
	CallbackEndpointError: -32_027,
} as const);

export type McpEventsErrorCode = (typeof McpEventsErrorCode)[keyof typeof McpEventsErrorCode];

/** Delivery modes an event may offer. */
export const MCP_EVENTS_DELIVERY_MODES = Object.freeze(["poll", "push", "webhook"] as const);

/** Default heartbeat interval of an `events/stream` (30 seconds, as recommended). */
export const MCP_EVENTS_DEFAULT_HEARTBEAT_MS = 30_000;

/** Bodies above this size should not be delivered to webhooks (256 KiB). */
export const MCP_EVENTS_MAX_WEBHOOK_BODY_BYTES = 256 * 1_024;

/** Receivers should reject deliveries whose timestamp is further off than this (5 minutes). */
export const MCP_EVENTS_WEBHOOK_TOLERANCE_SECONDS = 300;
