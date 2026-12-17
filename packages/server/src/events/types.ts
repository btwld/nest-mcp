import type { ServerContext } from "@modelcontextprotocol/server";
import type { MaybePromise, McpServerBuildContext } from "../mcp-server.types.ts";
import type { MCP_EVENTS_DELIVERY_MODES, McpEventsMethod } from "./constants.ts";

/** A JSON object value. */
export type McpEventsJsonObject = { readonly [key: string]: unknown };

/** How an event can reach a client. */
export type McpEventDeliveryMode = (typeof MCP_EVENTS_DELIVERY_MODES)[number];

/** One entry of `events/list`: an event a client may poll, stream or subscribe to. */
export interface McpEventDescriptor {
	readonly name: string;
	readonly title?: string;
	readonly description?: string;
	/** Non-empty. Modes the server cannot serve (webhook without a registry) are removed. */
	readonly delivery: readonly McpEventDeliveryMode[];
	/** JSON Schema of the subscription `arguments`. */
	readonly inputSchema: McpEventsJsonObject;
	/** JSON Schema of each occurrence's `data`. */
	readonly payloadSchema?: McpEventsJsonObject;
	readonly _meta?: McpEventsJsonObject;
}

/** One occurrence of an event, as delivered to clients. */
export interface McpEventOccurrence {
	/** Stable upstream identifier; clients deduplicate on it. */
	readonly eventId: string;
	readonly name: string;
	/** ISO 8601. */
	readonly timestamp: string;
	readonly data: McpEventsJsonObject;
	readonly _meta?: McpEventsJsonObject;
}

/** An occurrence with the position right after it, as an event source reads it. */
export interface McpEventsSourceOccurrence extends McpEventOccurrence {
	/** Opaque position after this occurrence; resuming from it continues with the next one. */
	readonly cursor: string;
}

/** What a client asked to read: one event with its arguments, from a position. */
export interface McpEventsReadRequest {
	readonly name: string;
	readonly arguments: McpEventsJsonObject;
	/** `null`: start from now (no events, a fresh cursor). */
	readonly cursor: string | null;
	/**
	 * Replay no further back than this, when `cursor` is not null: occurrences older than
	 * `now - maxAgeMs` are skipped, and an empty read answers the cursor at that cutoff, not the
	 * requested one.
	 */
	readonly maxAgeMs?: number;
	/** At most this many occurrences; the provider applies its own default when absent. */
	readonly maxEvents?: number;
}

/** One read from an event source. */
export interface McpEventsReadResult {
	readonly events: readonly McpEventsSourceOccurrence[];
	/**
	 * The position after the last occurrence returned. When none was: the position the read
	 * started from, which a fresh start, an expired cursor or a `maxAgeMs` lookback may have
	 * moved past the requested cursor. Clients resume from it.
	 */
	readonly cursor: string | null;
	/**
	 * The position this read started from, just before its first occurrence: reading from it
	 * returns the same occurrences without needing the lookback. Answer it whenever a `maxAgeMs`
	 * lookback or an expired cursor may have moved the start past the requested cursor.
	 * `events/stream` advertises it before the occurrences it sends, so a client that reconnects
	 * before they arrive neither loses them nor receives events older than its lookback. Absent,
	 * the stream advertises the requested cursor, which reads them again but, after a lookback,
	 * only stays within it when the client resumes with the same lookback.
	 */
	readonly startCursor?: string | null;
	/** Events were lost between the requested cursor and these (it expired or was unknown). */
	readonly truncated: boolean;
	/** More events are ready now: read again immediately. */
	readonly hasMore: boolean;
	/** When to read again, absent new information. */
	readonly nextPollMs?: number;
}

/** The request context of an Events handler: the SDK's, with the serving unit's verified principal. */
export interface McpEventsRequestContext {
	readonly request: ServerContext;
	readonly build: McpServerBuildContext;
	/**
	 * Who is asking, from `principal` (the option), else the build's verified principal subject.
	 * Webhook subscriptions require one.
	 */
	readonly principal: string | undefined;
}

/**
 * One Events request, as the `authorize` option sees it before the provider does: `events/list`,
 * or a request about one event with the arguments the client subscribed with (validated, when
 * `argumentsSchema` has a schema for the event).
 */
export type McpEventsAuthorizationRequest =
	| { readonly method: typeof McpEventsMethod.List }
	| {
			readonly method: Exclude<
				(typeof McpEventsMethod)[keyof typeof McpEventsMethod],
				typeof McpEventsMethod.List
			>;
			readonly name: string;
			readonly arguments: McpEventsJsonObject;
	  };

/** A webhook subscription as the extension derived it, for a registry to store. */
export interface McpEventsWebhookSubscribeRequest {
	/** `sub_…`, derived from the principal, URL, event name and canonical arguments. */
	readonly id: string;
	readonly principal: string;
	readonly name: string;
	readonly arguments: McpEventsJsonObject;
	/** The canonical JSON of `arguments`, as the id was derived from it. */
	readonly canonicalArguments: string;
	readonly url: string;
	/** `whsec_…`, as the client supplied it. Store it encrypted. */
	readonly secret: string;
	/**
	 * Where deliveries start, as the client asked: `null` for now. It and `maxAgeMs` start a new
	 * subscription only. A subscribe for an id that is still stored refreshes it: keep its
	 * delivery position and anything queued, and answer its current watermark, so that a refresh
	 * neither repeats deliveries nor skips pending ones.
	 */
	readonly cursor: string | null;
	/**
	 * The client's lookback for `cursor`. It applies once, to the subscription's first read:
	 * read from `cursor` with it when subscribing. The occurrences that read returns are the
	 * subscription's first deliveries: queue them durably, then persist the read's cursor, which
	 * is the position after them (or, after an empty read, the lookback's cutoff). A provider
	 * that answers `startCursor` allows the alternative of persisting that instead (the read's
	 * cursor when it returned nothing) and delivering from it, without a queue. Later deliveries
	 * read from the persisted position without the lookback. Persisting the read's cursor
	 * without queuing its occurrences would lose them; replaying from `cursor` without the
	 * lookback would deliver events older than it; applying it again would skip events that
	 * were still waiting for delivery.
	 */
	readonly maxAgeMs?: number;
	/** Requested lifetime: absent for the server's default, `null` for no expiry. */
	readonly ttlMs: number | null | undefined;
	/** When the endpoint passed verification in this call, or `undefined` when it was already verified. */
	readonly verifiedAt?: Date;
}

/** Health of a webhook subscription's deliveries. */
export interface McpEventsDeliveryStatus {
	readonly active: boolean;
	readonly lastDeliveryAt?: string | null;
	readonly lastError?: McpEventsWebhookErrorReason | null;
	readonly failedSince?: string | null;
	readonly throttled?: boolean;
	readonly retryAfterMs?: number;
}

/** Why a webhook delivery or verification failed. */
export type McpEventsWebhookErrorReason =
	"connection_refused" | "timeout" | "tls_error" | "http_4xx" | "http_5xx" | "challenge_failed";

export interface McpEventsWebhookSubscribeResult {
	/** ISO 8601, or `null` when the subscription does not expire. */
	readonly refreshBefore: string | null;
	/**
	 * A watermark safe to persist: the position after every occurrence the subscription has
	 * delivered or durably queued, which the persisted delivery position is. When `maxAgeMs` or
	 * an expired cursor moved the start, a position past the cutoff, never the requested cursor.
	 */
	readonly cursor: string | null;
	readonly truncated: boolean;
	readonly deliveryStatus?: McpEventsDeliveryStatus;
}

export interface McpEventsWebhookUnsubscribeRequest {
	readonly id: string;
	readonly principal: string;
	readonly name: string;
	readonly arguments: McpEventsJsonObject;
	readonly url: string;
}

/**
 * Where webhook subscriptions live. The extension validates, derives the id and verifies the
 * endpoint; the registry stores the subscription (an idempotent upsert keyed by `id`) and its host
 * delivers occurrences with {@link sendMcpEventsWebhook}.
 */
export interface McpEventsWebhookRegistry {
	/**
	 * Whether the principal already verified this URL (verification is cached per principal and
	 * URL). Absent: every subscribe verifies the endpoint.
	 */
	isVerified?(
		input: { readonly principal: string; readonly url: string },
		context: McpEventsRequestContext,
	): MaybePromise<boolean>;
	subscribe(
		request: McpEventsWebhookSubscribeRequest,
		context: McpEventsRequestContext,
	): MaybePromise<McpEventsWebhookSubscribeResult>;
	/** `false` when no such subscription exists. */
	unsubscribe(
		request: McpEventsWebhookUnsubscribeRequest,
		context: McpEventsRequestContext,
	): MaybePromise<boolean>;
}

/**
 * The application's events. Every method decides authorization for the principal itself and
 * throws {@link McpEventsError} (`notFound`, `forbidden`, `invalidParams`…) to refuse.
 */
export interface McpEventsProvider {
	/** The events this principal may use. One page; `nextCursor` when there are more. */
	list(
		params: { readonly cursor?: string },
		context: McpEventsRequestContext,
	): MaybePromise<{ readonly events: readonly McpEventDescriptor[]; readonly nextCursor?: string }>;
	/**
	 * Reads occurrences after a cursor. Backs `events/poll`, `events/stream` and webhook cursors.
	 * An expired or unknown cursor is not an error: answer with a fresh one and `truncated: true`.
	 */
	read(
		request: McpEventsReadRequest,
		context: McpEventsRequestContext,
	): MaybePromise<McpEventsReadResult>;
	/**
	 * Optional wake-up while an `events/stream` is open: call `wake` when new occurrences may be
	 * ready, and return how to stop. Without it the stream reads again every `nextPollMs`.
	 */
	watch?(
		request: Pick<McpEventsReadRequest, "name" | "arguments">,
		context: McpEventsRequestContext,
		wake: () => void,
	): MaybePromise<() => void>;
	/** Webhook subscriptions. Without it, no event offers webhook delivery. */
	readonly webhooks?: McpEventsWebhookRegistry;
}
