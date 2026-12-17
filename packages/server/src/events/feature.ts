import type { McpServer, ServerContext, StandardSchemaV1 } from "@modelcontextprotocol/server";
import type { MaybePromise, McpServerBuildContext, McpServerFeature } from "../mcp-server.types.ts";
import {
	MCP_EVENTS_DEFAULT_HEARTBEAT_MS,
	MCP_EVENTS_EXTENSION_ID,
	MCP_EVENTS_SUBSCRIPTION_ID_META_KEY,
	McpEventsErrorCode,
	McpEventsMethod,
	McpEventsNotification,
} from "./constants.ts";
import { McpEventsError, mcpEventsErrorCode } from "./errors.ts";
import {
	canonicalJson,
	McpEventsListParamsSchema,
	McpEventsPollParamsSchema,
	McpEventsStreamParamsSchema,
	McpEventsSubscribeParamsSchema,
	McpEventsUnsubscribeParamsSchema,
	type McpEventsStreamParams,
} from "./params.ts";
import type {
	McpEventDeliveryMode,
	McpEventDescriptor,
	McpEventOccurrence,
	McpEventsAuthorizationRequest,
	McpEventsJsonObject,
	McpEventsProvider,
	McpEventsReadRequest,
	McpEventsReadResult,
	McpEventsRequestContext,
} from "./types.ts";
import {
	mcpEventsSubscriptionId,
	parseMcpEventsWebhookSecret,
	verifyMcpEventsWebhookEndpoint,
	type McpEventsFetch,
} from "./webhooks.ts";

export interface McpEventsOptions {
	/** The application's events. */
	readonly provider: McpEventsProvider;
	/**
	 * Who is asking. Defaults to the serving unit's verified principal subject
	 * (`McpServerBuildContext.principal.subject`). Webhook subscriptions require one.
	 */
	readonly principal?: (
		context: McpServerBuildContext,
		request: ServerContext,
	) => string | undefined;
	/** Webhook endpoint verification. Required when the provider has `webhooks`. */
	readonly webhooks?: {
		/** Used to post the verification challenge. Pass an SSRF-guarded fetch. */
		readonly fetch: McpEventsFetch;
		/**
		 * Whether a URL may be subscribed. Defaults to `https:` only, as the extension requires;
		 * replace it to allowlist hosts or, in tests, admit loopback `http:`.
		 */
		readonly allowUrl?: (url: URL) => boolean;
		readonly verificationTimeoutMs?: number;
	};
	readonly stream?: {
		/** Heartbeat interval when the client suggests none. Default 30 s. */
		readonly heartbeatMs?: number;
		/** The smallest heartbeat interval a client may ask for. Default 5 s. */
		readonly minHeartbeatMs?: number;
		/** How often to read again without a wake-up or a `nextPollMs`. Default 10 s. */
		readonly pollIntervalMs?: number;
		/** The longest a stream stays open; it then ends and the client resumes. Default: no limit. */
		readonly maxDurationMs?: number;
		/** Occurrences read per batch. Default 100. */
		readonly batchSize?: number;
	};
	/** Lowest `nextPollMs` advertised to pollers. Default 1 s. */
	readonly minPollIntervalMs?: number;
	/**
	 * Decides whether the caller may make a request, so that the provider's methods need not
	 * repeat the check. It runs before the provider for `events/list`, `events/poll`,
	 * `events/subscribe` and `events/unsubscribe`, and for `events/stream` before the first read
	 * and before every later one, so a caller whose access is withdrawn stops receiving events:
	 * the stream ends with `terminated`. Throw to refuse, with `McpEventsError.forbidden()` for
	 * the extension's code; return to allow.
	 *
	 * It sees the arguments after `argumentsSchema` validated them. The provider still decides
	 * what exists and may refuse on its own.
	 */
	readonly authorize?: (
		request: McpEventsAuthorizationRequest,
		context: McpEventsRequestContext,
	) => MaybePromise<void>;
	/**
	 * The schema of an event's subscription `arguments`, or `undefined` for an event without one
	 * (an unknown event included: the provider answers that). The client's arguments are
	 * validated with it for poll, stream, subscribe and unsubscribe; a failure is the extension's
	 * `InvalidParams` error and nothing else runs. The provider, the webhook registry, `authorize`
	 * and `matches` receive the schema's output.
	 *
	 * A webhook subscription's id and `canonicalArguments` stay derived from the arguments as the
	 * client sent them, so changing a schema's defaults does not rename stored subscriptions.
	 */
	readonly argumentsSchema?: (
		name: string,
		context: McpEventsRequestContext,
	) => MaybePromise<StandardSchemaV1<unknown, McpEventsJsonObject> | undefined>;
	/**
	 * Whether an occurrence the provider read belongs to a subscription with these arguments.
	 * Occurrences it rejects are left out of `events/poll` and `events/stream`; cursors are the
	 * provider's and do not change, so a rejected occurrence is not read again. Use it when the
	 * provider reads a feed that is wider than one subscription;
	 * {@link mcpEventMatchesArguments} is the usual comparison. Webhook deliveries are the host's:
	 * apply the same function there.
	 */
	readonly matches?: (
		occurrence: McpEventOccurrence,
		subscription: Pick<McpEventsReadRequest, "name" | "arguments">,
		context: McpEventsRequestContext,
	) => MaybePromise<boolean>;
}

/**
 * Whether an occurrence's `data` has, for every argument a subscription gave, a field of the same
 * name with an equal JSON value. Arguments that are `undefined` are not compared, and a
 * subscription without arguments matches every occurrence.
 */
export function mcpEventMatchesArguments(
	occurrence: Pick<McpEventOccurrence, "data">,
	subscription: { readonly arguments: McpEventsJsonObject },
): boolean {
	for (const [key, expected] of Object.entries(subscription.arguments)) {
		if (expected === undefined) continue;
		if (!Object.hasOwn(occurrence.data, key)) return false;
		if (canonicalJson(occurrence.data[key]) !== canonicalJson(expected)) return false;
	}
	return true;
}

const DEFAULT_MIN_HEARTBEAT_MS = 5_000;
const DEFAULT_STREAM_POLL_MS = 10_000;
const DEFAULT_BATCH = 100;
const DEFAULT_MIN_POLL_MS = 1_000;
const STREAM_ERROR_BACKOFF_MS = 5_000;

/** Declares the Events extension on an unconnected server: `capabilities.extensions[…] = {}`. */
export function advertiseMcpEvents(server: Pick<McpServer, "server">): void {
	server.server.registerCapabilities({ extensions: { [MCP_EVENTS_EXTENSION_ID]: {} } });
}

/**
 * Serves the MCP Events extension (`io.modelcontextprotocol/events`) on every server the runtime
 * builds: `events/list`, `events/poll`, `events/stream` (push over the request's SSE response),
 * and, when the provider has a webhook registry, `events/subscribe` and `events/unsubscribe`.
 *
 * The extension's protocol (parameters, cursors, the stream's notifications and heartbeats,
 * subscription ids, endpoint verification) is handled here; what events exist, who may read them
 * and where occurrences come from is the provider's. Webhook deliveries are the host's to schedule,
 * with {@link sendMcpEventsWebhook}.
 */
export function createMcpEventsFeature(options: McpEventsOptions): McpServerFeature {
	if (options.provider.webhooks !== undefined && options.webhooks === undefined) {
		throw new TypeError(
			"createMcpEventsFeature: a webhook registry needs `webhooks.fetch` to verify endpoints.",
		);
	}
	return (server, build) => attachMcpEvents(server, build, options);
}

/** Registers the Events methods on one server. Prefer {@link createMcpEventsFeature}. */
export function attachMcpEvents(
	mcp: McpServer,
	build: McpServerBuildContext,
	options: McpEventsOptions,
): void {
	const server = mcp.server;
	const { provider } = options;
	const context = (request: ServerContext): McpEventsRequestContext => ({
		request,
		build,
		principal: options.principal?.(build, request) ?? build.principal?.subject,
	});
	const modes = supportedModes(provider);
	/** Validates the arguments, then asks `authorize`: what every request about one event does. */
	const admit = async (
		method: Exclude<McpEventsAuthorizationRequest["method"], typeof McpEventsMethod.List>,
		name: string,
		raw: McpEventsJsonObject,
		events: McpEventsRequestContext,
	): Promise<McpEventsJsonObject> => {
		const validated = await validateArguments(options, name, raw, events);
		await options.authorize?.({ method, name, arguments: validated }, events);
		return validated;
	};

	for (const method of Object.values(McpEventsMethod)) {
		if (
			!modes.has("webhook") &&
			(method === McpEventsMethod.Subscribe || method === McpEventsMethod.Unsubscribe)
		) {
			continue;
		}
		server.assertCanSetRequestHandler(method);
	}

	server.setRequestHandler(
		McpEventsMethod.List,
		{ params: McpEventsListParamsSchema },
		async (params, request) => {
			const events = context(request);
			await options.authorize?.({ method: McpEventsMethod.List }, events);
			const page = await provider.list(params, events);
			const descriptors = page.events.flatMap((descriptor) => {
				const delivery = descriptor.delivery.filter((mode) => modes.has(mode));
				return delivery.length === 0 ? [] : [{ ...descriptor, delivery }];
			}) satisfies McpEventDescriptor[];
			return {
				events: descriptors,
				...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
			};
		},
	);

	server.setRequestHandler(
		McpEventsMethod.Poll,
		{ params: McpEventsPollParamsSchema },
		async (params, request) => {
			const events = context(request);
			const subscription = {
				name: params.name,
				arguments: await admit(McpEventsMethod.Poll, params.name, params.arguments, events),
			};
			const result = await matching(
				options,
				subscription,
				events,
				await provider.read({ ...params, ...subscription }, events),
			);
			return {
				events: result.events.map(({ cursor: _cursor, ...occurrence }) => occurrence),
				cursor: result.cursor,
				truncated: result.truncated,
				hasMore: result.hasMore,
				nextPollMs: Math.max(
					options.minPollIntervalMs ?? DEFAULT_MIN_POLL_MS,
					result.nextPollMs ?? 0,
				),
			};
		},
	);

	server.setRequestHandler(
		McpEventsMethod.Stream,
		{ params: McpEventsStreamParamsSchema },
		async (params, request) => {
			const events = context(request);
			const validated = await validateArguments(options, params.name, params.arguments, events);
			return serveStream({ ...params, arguments: validated }, request, events, options);
		},
	);

	const webhooks = provider.webhooks;
	const webhookOptions = options.webhooks;
	if (webhooks !== undefined && webhookOptions !== undefined) {
		const allowUrl = webhookOptions.allowUrl ?? ((url: URL) => url.protocol === "https:");
		const requirePrincipal = (events: McpEventsRequestContext): string => {
			if (events.principal === undefined || events.principal === "") {
				throw McpEventsError.forbidden("Webhook subscriptions need an authenticated principal.");
			}
			return events.principal;
		};
		const admitUrl = (raw: string): string => {
			let url: URL;
			try {
				url = new URL(raw);
			} catch {
				throw McpEventsError.invalidParams("delivery.url must be an absolute URL.");
			}
			if (url.username !== "" || url.password !== "" || url.hash !== "" || !allowUrl(url)) {
				throw McpEventsError.invalidParams(
					"delivery.url must be an https URL this server accepts.",
				);
			}
			return url.href;
		};

		server.setRequestHandler(
			McpEventsMethod.Subscribe,
			{ params: McpEventsSubscribeParamsSchema },
			async (params, request) => {
				const events = context(request);
				const validated = await admit(
					McpEventsMethod.Subscribe,
					params.name,
					params.arguments,
					events,
				);
				const principal = requirePrincipal(events);
				const url = admitUrl(params.delivery.url);
				if (parseMcpEventsWebhookSecret(params.delivery.secret) === undefined) {
					throw McpEventsError.invalidParams(
						"delivery.secret must be whsec_ followed by base64 of 24 to 64 random bytes.",
					);
				}
				const id = mcpEventsSubscriptionId({
					principal,
					url,
					name: params.name,
					arguments: params.arguments,
				});
				let verifiedAt: Date | undefined;
				if (!(await webhooks.isVerified?.({ principal, url }, events))) {
					const verification = await verifyMcpEventsWebhookEndpoint({
						fetch: webhookOptions.fetch,
						url,
						secret: params.delivery.secret,
						subscriptionId: id,
						...(webhookOptions.verificationTimeoutMs === undefined
							? {}
							: { timeoutMs: webhookOptions.verificationTimeoutMs }),
					});
					if (!verification.ok) {
						throw McpEventsError.callbackEndpoint(
							"The webhook endpoint did not pass verification.",
							verification.reason,
						);
					}
					verifiedAt = new Date();
				}
				const result = await webhooks.subscribe(
					{
						id,
						principal,
						name: params.name,
						arguments: validated,
						canonicalArguments: canonicalJson(params.arguments),
						url,
						secret: params.delivery.secret,
						cursor: params.cursor,
						...(params.maxAgeMs === undefined ? {} : { maxAgeMs: params.maxAgeMs }),
						ttlMs: params.ttlMs,
						...(verifiedAt === undefined ? {} : { verifiedAt }),
					},
					events,
				);
				return {
					id,
					refreshBefore: result.refreshBefore,
					cursor: result.cursor,
					truncated: result.truncated,
					...(result.deliveryStatus === undefined ? {} : { deliveryStatus: result.deliveryStatus }),
				};
			},
		);

		server.setRequestHandler(
			McpEventsMethod.Unsubscribe,
			{ params: McpEventsUnsubscribeParamsSchema },
			async (params, request) => {
				const events = context(request);
				const validated = await admit(
					McpEventsMethod.Unsubscribe,
					params.name,
					params.arguments,
					events,
				);
				const principal = requirePrincipal(events);
				const url = admitUrl(params.delivery.url);
				const id = mcpEventsSubscriptionId({
					principal,
					url,
					name: params.name,
					arguments: params.arguments,
				});
				const removed = await webhooks.unsubscribe(
					{ id, principal, name: params.name, arguments: validated, url },
					events,
				);
				if (!removed) throw McpEventsError.notFound("subscription", "No such subscription.");
				return {};
			},
		);
	}

	advertiseMcpEvents(mcp);
}

/** The arguments as the event's schema gives them, or as sent when the event has no schema. */
async function validateArguments(
	options: McpEventsOptions,
	name: string,
	raw: McpEventsJsonObject,
	events: McpEventsRequestContext,
): Promise<McpEventsJsonObject> {
	const schema = await options.argumentsSchema?.(name, events);
	if (schema === undefined) return raw;
	const result = await schema["~standard"].validate(raw);
	if (result.issues !== undefined) {
		const issues = result.issues.map((issue) => ({
			message: issue.message,
			path: (issue.path ?? []).map((segment) =>
				typeof segment === "object" ? String(segment.key) : String(segment),
			),
		}));
		const summary = issues
			.map((issue) =>
				issue.path.length === 0 ? issue.message : `${issue.path.join(".")}: ${issue.message}`,
			)
			.join("; ");
		throw McpEventsError.invalidParams(`Invalid arguments for event "${name}": ${summary}`, {
			issues,
		});
	}
	const value: unknown = result.value;
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new TypeError(`The arguments schema of event "${name}" must produce an object.`);
	}
	return { ...value };
}

/** The read without the occurrences `matches` rejects. Cursors and flags are the provider's. */
async function matching(
	options: McpEventsOptions,
	subscription: Pick<McpEventsReadRequest, "name" | "arguments">,
	events: McpEventsRequestContext,
	result: McpEventsReadResult,
): Promise<McpEventsReadResult> {
	const { matches } = options;
	if (matches === undefined || result.events.length === 0) return result;
	const kept = [];
	for (const occurrence of result.events) {
		if (await matches(occurrence, subscription, events)) kept.push(occurrence);
	}
	return kept.length === result.events.length ? result : { ...result, events: kept };
}

function supportedModes(provider: McpEventsProvider): ReadonlySet<McpEventDeliveryMode> {
	return new Set<McpEventDeliveryMode>(
		provider.webhooks === undefined ? ["poll", "push"] : ["poll", "push", "webhook"],
	);
}

/**
 * One `events/stream`: reads from the cursor, sends `active` first, then each occurrence, and
 * keeps the request open, reading again when the provider wakes it (or every `nextPollMs`),
 * with a heartbeat whenever nothing else was sent for `heartbeatMs`. It ends when the client
 * aborts the request, after `maxDurationMs`, or with `terminated` when the provider refuses the
 * subscription (forbidden, not found). A refusal on the first read is a JSON-RPC error instead,
 * and no stream opens.
 */
async function serveStream(
	params: McpEventsStreamParams,
	request: ServerContext,
	events: McpEventsRequestContext,
	options: McpEventsOptions,
): Promise<Record<string, never>> {
	const { provider } = options;
	const settings = options.stream ?? {};
	const signal = request.mcpReq.signal;
	const meta = { [MCP_EVENTS_SUBSCRIPTION_ID_META_KEY]: request.mcpReq.id };
	const heartbeatMs = Math.max(
		settings.minHeartbeatMs ?? DEFAULT_MIN_HEARTBEAT_MS,
		params.heartbeatMs ?? settings.heartbeatMs ?? MCP_EVENTS_DEFAULT_HEARTBEAT_MS,
	);
	const batch = settings.batchSize ?? DEFAULT_BATCH;
	const subject = { name: params.name, arguments: params.arguments };
	// Every read asks `authorize` again: access withdrawn while the stream is open ends it.
	const read = async (cursor: string | null, maxAgeMs?: number) => {
		await options.authorize?.({ method: McpEventsMethod.Stream, ...subject }, events);
		return matching(
			options,
			subject,
			events,
			await provider.read(
				{ ...subject, cursor, maxEvents: batch, ...(maxAgeMs === undefined ? {} : { maxAgeMs }) },
				events,
			),
		);
	};

	// The first read validates the subscription: a refusal is the request's JSON-RPC error.
	let result: McpEventsReadResult = await read(params.cursor, params.maxAgeMs);

	let lastSent = Date.now();
	// The client went away: the request was aborted, or a notification could not be written.
	let closed = false;
	const stopped = () => closed || signal.aborted;
	const send = async (method: string, payload: Record<string, unknown>) => {
		if (stopped()) return;
		// The provider's `_meta` is kept; the subscription id is the server's and wins.
		const own = payload["_meta"];
		const merged =
			typeof own === "object" && own !== null && !Array.isArray(own) ? { ...own, ...meta } : meta;
		try {
			await request.mcpReq.notify({ method, params: { ...payload, _meta: merged } });
			lastSent = Date.now();
		} catch {
			closed = true;
		}
	};

	let wakeUp: (() => void) | undefined;
	let woken = false;
	const wake = () => {
		woken = true;
		wakeUp?.();
	};
	const stopWatching =
		provider.watch === undefined ? undefined : await provider.watch(subject, events, wake);
	const startedAt = Date.now();
	try {
		await send(McpEventsNotification.Active, {
			cursor: resumeCursor(params.cursor, params.maxAgeMs !== undefined, result),
			truncated: result.truncated,
			heartbeatMs,
		});
		let cursor = result.cursor;
		for (;;) {
			for (const occurrence of result.events) {
				await send(McpEventsNotification.Event, { ...occurrence });
				cursor = occurrence.cursor;
			}
			cursor = result.cursor ?? cursor;
			if (stopped()) break;
			if (!result.hasMore) {
				const pollMs = Math.max(
					options.minPollIntervalMs ?? DEFAULT_MIN_POLL_MS,
					result.nextPollMs ?? settings.pollIntervalMs ?? DEFAULT_STREAM_POLL_MS,
				);
				const readAt = Date.now() + pollMs;
				for (;;) {
					if (stopped() || woken || Date.now() >= readAt) break;
					if (
						settings.maxDurationMs !== undefined &&
						Date.now() - startedAt >= settings.maxDurationMs
					)
						break;
					const heartbeatAt = lastSent + heartbeatMs;
					const deadline = Math.min(
						readAt,
						heartbeatAt,
						settings.maxDurationMs === undefined
							? Number.POSITIVE_INFINITY
							: startedAt + settings.maxDurationMs,
					);
					await sleep(deadline - Date.now(), signal, (resolve) => {
						wakeUp = resolve;
					});
					wakeUp = undefined;
					if (!stopped() && !woken && Date.now() >= lastSent + heartbeatMs) {
						await send(McpEventsNotification.Heartbeat, { cursor });
					}
				}
			}
			if (signal.aborted) break;
			if (settings.maxDurationMs !== undefined && Date.now() - startedAt >= settings.maxDurationMs)
				break;
			woken = false;
			try {
				result = await read(cursor);
			} catch (error) {
				const code = mcpEventsErrorCode(error);
				if (code === McpEventsErrorCode.Forbidden || code === McpEventsErrorCode.NotFound) {
					await send(McpEventsNotification.Terminated, { error: errorBody(error, code) });
					break;
				}
				await send(McpEventsNotification.Error, {
					error: errorBody(error, code ?? -32_603),
				});
				result = {
					events: [],
					cursor,
					truncated: false,
					hasMore: false,
					nextPollMs: STREAM_ERROR_BACKOFF_MS,
				};
				continue;
			}
			if (result.truncated) {
				// `cursor` is still the position this read started from.
				await send(McpEventsNotification.Active, {
					cursor: resumeCursor(cursor, false, result),
					truncated: true,
					heartbeatMs,
				});
			}
		}
	} finally {
		stopWatching?.();
	}
	return {};
}

/**
 * The cursor an `active` advertises: where a client resumes if it reconnects before the events
 * of the read that follows arrive, so that it neither loses nor repeats any of them.
 *
 * - With events to follow, the position just before the first of them: the provider's
 *   `startCursor`. Without one, the cursor the read was asked for, which reads them again; after
 *   a lookback that skipped older events, only a client that resumes with the same lookback
 *   avoids receiving those too, so providers that apply lookbacks should answer `startCursor`.
 * - With none, the requested cursor when the read started there. A null cursor, an expired one
 *   or a lookback lets the provider move the start, and its cursor names the moved position.
 */
function resumeCursor(
	requested: string | null,
	lookback: boolean,
	result: McpEventsReadResult,
): string | null {
	if (result.events.length > 0) return result.startCursor ?? requested;
	return result.truncated || requested === null || lookback ? result.cursor : requested;
}

function errorBody(
	error: unknown,
	code: number,
): { code: number; message: string; data?: unknown } {
	const message = error instanceof Error ? error.message : "The event source failed.";
	const data = (error as { data?: unknown } | null)?.data;
	return { code, message, ...(data === undefined ? {} : { data }) };
}

function sleep(
	ms: number,
	signal: AbortSignal,
	register: (resolve: () => void) => void,
): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted || ms <= 0) {
			resolve();
			return;
		}
		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal.addEventListener("abort", done, { once: true });
		register(done);
	});
}
