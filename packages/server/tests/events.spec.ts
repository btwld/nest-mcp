import type { StandardSchemaV1 } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { McpServerRuntime } from "../src/index.ts";
import {
	canonicalJson,
	createMcpEventsFeature,
	createMcpEventsWebhookSecret,
	MCP_EVENTS_EXTENSION_ID,
	MCP_EVENTS_SUBSCRIPTION_ID_HEADER,
	mcpEventMatchesArguments,
	McpEventsError,
	mcpEventsSubscriptionId,
	sendMcpEventsWebhook,
	signMcpEventsWebhook,
	verifyMcpEventsWebhook,
	type McpEventsAuthorizationRequest,
	type McpEventsFetch,
	type McpEventsJsonObject,
	type McpEventsOptions,
	type McpEventsProvider,
	type McpEventsSourceOccurrence,
	type McpEventsWebhookRegistry,
	type McpEventsWebhookSubscribeRequest,
} from "../src/events/index.ts";

const META = {
	"io.modelcontextprotocol/protocolVersion": "2026-07-28",
	"io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
	"io.modelcontextprotocol/clientCapabilities": {},
};

function bodyOf(init: RequestInit | undefined): string {
	return typeof init?.body === "string" ? init.body : "";
}

function rpc(method: string, params: Record<string, unknown>, signal?: AbortSignal): Request {
	return new Request("http://localhost/mcp", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": "2026-07-28",
			"mcp-method": method,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params: { ...params, _meta: META } }),
		...(signal === undefined ? {} : { signal }),
	});
}

async function call(
	runtime: McpServerRuntime,
	method: string,
	params: Record<string, unknown> = {},
) {
	const response = await runtime.fetch(rpc(method, params));
	const text = await response.text();
	const body = (
		response.headers.get("content-type")?.includes("text/event-stream")
			? JSON.parse(
					text
						.split("\n")
						.filter((line) => line.startsWith("data:"))
						.at(-1)!
						.slice(5),
				)
			: JSON.parse(text)
	) as {
		result?: Record<string, unknown>;
		error?: { code: number; message: string; data?: unknown };
	};
	return body;
}

/** An in-memory log of occurrences of one event, `cursor` being the index after each. */
class Log implements McpEventsProvider {
	readonly occurrences: McpEventsSourceOccurrence[] = [];
	readonly wakers = new Set<() => void>();
	refuse: McpEventsError | undefined;
	webhooks?: McpEventsWebhookRegistry;
	/** Whether reads answer `startCursor`, the position before their first occurrence. */
	answersStart = true;
	/** Cursors below this have expired: reads from them restart here, truncated. */
	expiredBelow = 0;

	add(id: string, at = new Date(0)): void {
		this.occurrences.push({
			eventId: id,
			name: "build.finished",
			timestamp: at.toISOString(),
			data: { id },
			cursor: String(this.occurrences.length + 1),
		});
		for (const wake of this.wakers) wake();
	}

	list() {
		return {
			events: [
				{
					name: "build.finished",
					description: "A build finished.",
					delivery: ["poll", "push", "webhook"] as const,
					inputSchema: { type: "object", properties: { project: { type: "string" } } },
				},
			],
		};
	}

	read(request: { name: string; cursor: string | null; maxAgeMs?: number; maxEvents?: number }) {
		if (this.refuse !== undefined) throw this.refuse;
		if (request.name !== "build.finished") throw McpEventsError.notFound("event", "No such event.");
		const end = String(this.occurrences.length);
		if (request.cursor === null)
			return { events: [], cursor: end, truncated: false, hasMore: false };
		const from = Number(request.cursor);
		const truncated =
			!Number.isSafeInteger(from) || from < this.expiredBelow || from > this.occurrences.length;
		let start = truncated ? this.expiredBelow : from;
		// The lookback moves the start past occurrences older than its cutoff.
		if (request.maxAgeMs !== undefined) {
			const cutoff = Date.now() - request.maxAgeMs;
			while (
				start < this.occurrences.length &&
				Date.parse(this.occurrences[start]!.timestamp) < cutoff
			) {
				start += 1;
			}
		}
		const events = this.occurrences.slice(start, start + (request.maxEvents ?? 100));
		return {
			events,
			cursor: events.at(-1)?.cursor ?? (truncated ? end : String(start)),
			...(this.answersStart ? { startCursor: String(start) } : {}),
			truncated,
			hasMore: start + events.length < this.occurrences.length,
			nextPollMs: 60_000,
		};
	}

	watch(_request: unknown, _context: unknown, wake: () => void) {
		this.wakers.add(wake);
		return () => this.wakers.delete(wake);
	}
}

function serve(log: Log, options: Partial<McpEventsOptions> = {}) {
	return new McpServerRuntime({
		name: "events",
		serverInfo: { name: "events", version: "1" },
		features: [createMcpEventsFeature({ provider: log, principal: () => "alice", ...options })],
	});
}

/** Reads SSE frames from a streaming response as they arrive. */
function frames(response: Response) {
	const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = "";
	const next = async function next(): Promise<{
		method?: string;
		params?: Record<string, unknown>;
		result?: unknown;
	}> {
		for (;;) {
			const end = buffer.indexOf("\n\n");
			if (end !== -1) {
				const frame = buffer.slice(0, end);
				buffer = buffer.slice(end + 2);
				const data = frame
					.split("\n")
					.filter((line) => line.startsWith("data:"))
					.map((line) => line.slice(5).trim())
					.join("");
				if (data !== "") return JSON.parse(data);
				continue;
			}
			const { value, done } = await reader.read();
			if (done) throw new Error("stream ended");
			buffer += value;
		}
	};
	return Object.assign(next, { cancel: () => reader.cancel().catch(() => undefined) });
}

describe("the Events extension", () => {
	it("is advertised and lists only the delivery modes the server serves", async () => {
		const runtime = serve(new Log());
		const discover = await call(runtime, "server/discover");
		expect(discover.result?.["capabilities"]).toEqual({
			extensions: { [MCP_EVENTS_EXTENSION_ID]: {} },
		});
		const list = await call(runtime, "events/list");
		expect(list.result?.["events"]).toEqual([
			expect.objectContaining({ name: "build.finished", delivery: ["poll", "push"] }),
		]);
		// Without a registry there is no events/subscribe.
		expect((await call(runtime, "events/subscribe", { name: "build.finished" })).error?.code).toBe(
			-32_601,
		);
	});

	it("polls from a cursor without per-event cursors, and starts from now with null", async () => {
		const log = new Log();
		log.add("a");
		log.add("b");
		const runtime = serve(log, { minPollIntervalMs: 2_000 });
		const fresh = await call(runtime, "events/poll", {
			name: "build.finished",
			arguments: {},
			cursor: null,
		});
		expect(fresh.result).toMatchObject({
			events: [],
			cursor: "2",
			truncated: false,
			hasMore: false,
		});
		const page = await call(runtime, "events/poll", {
			name: "build.finished",
			cursor: "0",
			maxEvents: 1,
		});
		expect(page.result).toMatchObject({
			events: [{ eventId: "a", name: "build.finished", data: { id: "a" } }],
			cursor: "1",
			hasMore: true,
			nextPollMs: 60_000,
		});
		const [first] = (page.result?.["events"] ?? []) as object[];
		expect(first).not.toHaveProperty("cursor");
		const expired = await call(runtime, "events/poll", { name: "build.finished", cursor: "99" });
		expect(expired.result).toMatchObject({ truncated: true, cursor: "2" });
	});

	it("answers bad parameters and refusals with the extension's codes", async () => {
		const log = new Log();
		const runtime = serve(log);
		expect((await call(runtime, "events/poll", { cursor: null })).error?.code).toBe(-32_602);
		expect((await call(runtime, "events/poll", { name: "x", maxEvents: 0 })).error?.code).toBe(
			-32_602,
		);
		const unknown = await call(runtime, "events/poll", { name: "nope", cursor: null });
		expect(unknown.error).toMatchObject({ code: -32_023, data: { kind: "event" } });
		log.refuse = McpEventsError.forbidden("No.");
		expect(
			(await call(runtime, "events/poll", { name: "build.finished", cursor: null })).error?.code,
		).toBe(-32_024);
	});

	it("streams active, events, wake-ups and heartbeats until the client aborts", async () => {
		const log = new Log();
		log.add("a");
		const runtime = serve(log, { stream: { minHeartbeatMs: 1, pollIntervalMs: 60_000 } });
		const abort = new AbortController();
		const response = await runtime.fetch(
			rpc("events/stream", { name: "build.finished", cursor: "0", heartbeatMs: 150 }, abort.signal),
		);
		expect(response.headers.get("content-type")).toContain("text/event-stream");
		const next = frames(response);
		const active = await next();
		expect(active).toMatchObject({
			method: "notifications/events/active",
			params: {
				cursor: "0",
				truncated: false,
				heartbeatMs: 150,
				_meta: { "io.modelcontextprotocol/subscriptionId": 7 },
			},
		});
		expect(await next()).toMatchObject({
			method: "notifications/events/event",
			params: { eventId: "a", cursor: "1" },
		});
		expect(await next()).toMatchObject({
			method: "notifications/events/heartbeat",
			params: { cursor: "1" },
		});
		log.add("b");
		expect(await next()).toMatchObject({
			method: "notifications/events/event",
			params: { eventId: "b", cursor: "2" },
		});
		expect(log.wakers.size).toBe(1);
		// A client going away aborts its request and drops the response; either ends the stream.
		abort.abort();
		await next.cancel();
		await vi.waitFor(() => expect(log.wakers.size).toBe(0), { timeout: 3_000 });
	});

	it("keeps an occurrence's own _meta in stream notifications, beside the subscription id", async () => {
		const log = new Log();
		log.add("a");
		const original = log.occurrences[0]!;
		log.occurrences[0] = {
			...original,
			_meta: { "example/trace": "t-1", "io.modelcontextprotocol/subscriptionId": "forged" },
		};
		const runtime = serve(log, { stream: { maxDurationMs: 200 } });
		const next = frames(
			await runtime.fetch(rpc("events/stream", { name: "build.finished", cursor: "0" })),
		);
		expect(await next()).toMatchObject({ method: "notifications/events/active" });
		expect(await next()).toMatchObject({
			method: "notifications/events/event",
			params: {
				eventId: "a",
				_meta: { "example/trace": "t-1", "io.modelcontextprotocol/subscriptionId": 7 },
			},
		});
	});

	it("refuses a stream with a JSON-RPC error, and terminates one refused later", async () => {
		const log = new Log();
		const runtime = serve(log, { stream: { minHeartbeatMs: 1 } });
		const refused = await call(runtime, "events/stream", { name: "nope", cursor: null });
		expect(refused.error?.code).toBe(-32_023);

		const response = await runtime.fetch(
			rpc("events/stream", { name: "build.finished", cursor: null }),
		);
		const next = frames(response);
		expect(await next()).toMatchObject({
			method: "notifications/events/active",
			params: { cursor: "0" },
		});
		log.refuse = McpEventsError.forbidden("Access revoked.");
		log.add("a");
		expect(await next()).toMatchObject({
			method: "notifications/events/terminated",
			params: { error: { code: -32_024, message: "Access revoked." } },
		});
		expect(await next()).toMatchObject({ result: {} });
		expect(log.wakers.size).toBe(0);
	});

	it("ends a stream after its maximum duration", async () => {
		const runtime = serve(new Log(), { stream: { maxDurationMs: 50 } });
		const response = await runtime.fetch(
			rpc("events/stream", { name: "build.finished", cursor: null }),
		);
		const next = frames(response);
		expect(await next()).toMatchObject({ method: "notifications/events/active" });
		expect(await next()).toMatchObject({ result: {} });
	});

	it("polls from the lookback's cutoff, not from the older cursor", async () => {
		const log = new Log();
		log.add("a");
		log.add("b");
		const runtime = serve(log);
		const skipped = await call(runtime, "events/poll", {
			name: "build.finished",
			cursor: "0",
			maxAgeMs: 60_000,
		});
		expect(skipped.result).toMatchObject({ events: [], cursor: "2", truncated: false });
		log.add("c", new Date());
		const recent = await call(runtime, "events/poll", {
			name: "build.finished",
			cursor: "0",
			maxAgeMs: 60_000,
		});
		expect(recent.result).toMatchObject({ events: [{ eventId: "c" }], cursor: "3" });
		expect(recent.result).not.toHaveProperty("startCursor");
	});

	it("opens a stream at the lookback's cutoff when the lookback skipped every event", async () => {
		const log = new Log();
		log.add("a");
		log.add("b");
		const runtime = serve(log, { stream: { minHeartbeatMs: 1, pollIntervalMs: 60_000 } });
		const abort = new AbortController();
		const next = frames(
			await runtime.fetch(
				rpc(
					"events/stream",
					{ name: "build.finished", cursor: "0", maxAgeMs: 60_000, heartbeatMs: 100 },
					abort.signal,
				),
			),
		);
		const active = await next();
		expect(active).toMatchObject({
			method: "notifications/events/active",
			params: { cursor: "2", truncated: false },
		});
		expect(await next()).toMatchObject({
			method: "notifications/events/heartbeat",
			params: { cursor: "2" },
		});
		// Reconnecting from the first cursor, without the lookback, brings back nothing older.
		const resumed = await call(runtime, "events/poll", {
			name: "build.finished",
			cursor: active.params?.["cursor"],
		});
		expect(resumed.result).toMatchObject({ events: [], cursor: "2" });
		log.add("c", new Date());
		expect(await next()).toMatchObject({
			method: "notifications/events/event",
			params: { eventId: "c", cursor: "3" },
		});
		abort.abort();
		await next.cancel();
		await vi.waitFor(() => expect(log.wakers.size).toBe(0), { timeout: 3_000 });
	});

	/** Opens a stream and collects what it sends until it ends after `maxDurationMs`. */
	async function streamOnce(log: Log, params: Record<string, unknown>) {
		const runtime = serve(log, { stream: { maxDurationMs: 100 } });
		const next = frames(
			await runtime.fetch(rpc("events/stream", { name: "build.finished", ...params })),
		);
		const active = await next();
		const events: { eventId: string; cursor: string }[] = [];
		for (let frame = await next(); frame.result === undefined; frame = await next()) {
			if (frame.method === "notifications/events/event") {
				events.push({
					eventId: String(frame.params?.["eventId"]),
					cursor: String(frame.params?.["cursor"]),
				});
			}
		}
		return { runtime, active: active.params ?? {}, events };
	}

	it.each([
		{
			case: "a cursor, no lookback, events",
			ages: ["old", "old"],
			cursor: "0",
			sent: ["e0", "e1"],
		},
		{ case: "a cursor, no lookback, no events", ages: ["old", "old"], cursor: "2", sent: [] },
		{
			case: "a lookback that excludes nothing, events",
			ages: ["new", "new"],
			cursor: "0",
			maxAgeMs: 60_000,
			sent: ["e0", "e1"],
		},
		{
			case: "a lookback that excludes some, events",
			ages: ["old", "new"],
			cursor: "0",
			maxAgeMs: 60_000,
			sent: ["e1"],
		},
		{
			case: "a lookback that excludes everything",
			ages: ["old", "old"],
			cursor: "0",
			maxAgeMs: 60_000,
			sent: [],
		},
		{ case: "an expired cursor, events", ages: ["old"], cursor: "99", sent: ["e0"] },
		{ case: "a null cursor", ages: ["old"], cursor: null, sent: [] },
	])(
		"advertises a cursor that resumes without loss or repeats: $case",
		async ({ ages, cursor, maxAgeMs, sent }) => {
			const log = new Log();
			for (const [index, age] of ages.entries()) {
				log.add(`e${index}`, age === "old" ? new Date(0) : new Date());
			}
			const stream = await streamOnce(log, {
				cursor,
				...(maxAgeMs === undefined ? {} : { maxAgeMs }),
			});
			expect(stream.events.map((event) => event.eventId)).toEqual(sent);
			// Dropped before the first event: resuming from `active`, without the lookback, reads
			// exactly the events the stream was about to send.
			const resumed = await call(stream.runtime, "events/poll", {
				name: "build.finished",
				cursor: stream.active["cursor"],
			});
			expect(resumed.result?.["events"]).toEqual(
				sent.map((eventId) => expect.objectContaining({ eventId })),
			);
			// Dropped after them: the last cursor received resumes with nothing repeated.
			const after = await call(stream.runtime, "events/poll", {
				name: "build.finished",
				cursor: stream.events.at(-1)?.cursor ?? stream.active["cursor"],
			});
			expect(after.result).toMatchObject({ events: [], truncated: false });
		},
	);

	it("advertises where a truncated later read restarts, before its events", async () => {
		const log = new Log();
		log.add("a");
		const runtime = serve(log, { stream: { minHeartbeatMs: 1, pollIntervalMs: 60_000 } });
		const abort = new AbortController();
		const next = frames(
			await runtime.fetch(
				rpc(
					"events/stream",
					{ name: "build.finished", cursor: "1", heartbeatMs: 60_000 },
					abort.signal,
				),
			),
		);
		expect(await next()).toMatchObject({ params: { cursor: "1", truncated: false } });
		// The stream's position expires while b is added; the source restarts at c.
		log.expiredBelow = 2;
		log.add("b");
		log.add("c");
		const active = await next();
		expect(active).toMatchObject({
			method: "notifications/events/active",
			params: { cursor: "2", truncated: true },
		});
		expect(await next()).toMatchObject({ params: { eventId: "c", cursor: "3" } });
		const resumed = await call(runtime, "events/poll", {
			name: "build.finished",
			cursor: active.params?.["cursor"],
		});
		expect(resumed.result).toMatchObject({ events: [{ eventId: "c" }], truncated: false });
		abort.abort();
		await next.cancel();
	});

	it("advertises the requested cursor before a lookback's events when the provider has no start", async () => {
		const log = new Log();
		log.answersStart = false;
		log.add("a");
		log.add("b", new Date());
		const stream = await streamOnce(log, { cursor: "0", maxAgeMs: 60_000 });
		expect(stream.active).toMatchObject({ cursor: "0", truncated: false });
		expect(stream.events.map((event) => event.eventId)).toEqual(["b"]);
		// It reads the batch again; with the same lookback, nothing older comes with it.
		const resumed = await call(stream.runtime, "events/poll", {
			name: "build.finished",
			cursor: "0",
			maxAgeMs: 60_000,
		});
		expect(resumed.result).toMatchObject({ events: [{ eventId: "b" }], cursor: "2" });
	});
});

/** A registry that applies the lookback once, as the subscribe request asks, and delivers. */
/** Arguments `{ project }`: a non-empty string, lower-cased, with the default branch added. */
const projectArguments: StandardSchemaV1<unknown, McpEventsJsonObject> = {
	"~standard": {
		version: 1,
		vendor: "test",
		validate(value) {
			const project =
				typeof value === "object" && value !== null && "project" in value
					? value.project
					: undefined;
			return typeof project === "string" && project !== ""
				? { value: { project: project.toLowerCase(), branch: "main" } }
				: { issues: [{ message: "must be a non-empty string", path: ["project"] }] };
		},
	},
};

describe("authorizing, validating and matching subscriptions", () => {
	it("asks authorize before the provider, with the request and the caller", async () => {
		const log = new Log();
		log.add("a");
		const list = vi.spyOn(log, "list");
		const read = vi.spyOn(log, "read");
		const seen: (McpEventsAuthorizationRequest & { principal: string | undefined })[] = [];
		let allowed = true;
		const runtime = serve(log, {
			authorize: (request, context) => {
				seen.push({ ...request, principal: context.principal });
				if (!allowed) throw McpEventsError.forbidden("Reading events needs events:read.");
			},
		});
		const poll = { name: "build.finished", arguments: { project: "p" }, cursor: "0" };

		expect((await call(runtime, "events/list")).result?.["events"]).toHaveLength(1);
		expect((await call(runtime, "events/poll", poll)).result?.["events"]).toHaveLength(1);
		expect(seen).toEqual([
			{ method: "events/list", principal: "alice" },
			{
				method: "events/poll",
				name: "build.finished",
				arguments: { project: "p" },
				principal: "alice",
			},
		]);

		allowed = false;
		list.mockClear();
		read.mockClear();
		expect((await call(runtime, "events/list")).error).toMatchObject({
			code: -32_024,
			message: "Reading events needs events:read.",
		});
		expect((await call(runtime, "events/poll", poll)).error?.code).toBe(-32_024);
		expect((await call(runtime, "events/stream", poll)).error?.code).toBe(-32_024);
		expect(list).not.toHaveBeenCalled();
		expect(read).not.toHaveBeenCalled();
	});

	it("ends an open stream with terminated once authorize refuses", async () => {
		const log = new Log();
		let allowed = true;
		const runtime = serve(log, {
			stream: { minHeartbeatMs: 1 },
			authorize: () => {
				if (!allowed) throw McpEventsError.forbidden("Access revoked.");
			},
		});
		const response = await runtime.fetch(
			rpc("events/stream", { name: "build.finished", cursor: null }),
		);
		const next = frames(response);
		expect(await next()).toMatchObject({ method: "notifications/events/active" });

		allowed = false;
		log.add("a");

		expect(await next()).toMatchObject({
			method: "notifications/events/terminated",
			params: { error: { code: -32_024, message: "Access revoked." } },
		});
		expect(await next()).toMatchObject({ result: {} });
		expect(log.wakers.size).toBe(0);
	});

	it("validates arguments with the event's schema and passes its output on", async () => {
		const log = new Log();
		log.add("a");
		const read = vi.spyOn(log, "read");
		const authorized: unknown[] = [];
		const runtime = serve(log, {
			argumentsSchema: (name) => (name === "build.finished" ? projectArguments : undefined),
			authorize: (request) => {
				authorized.push("arguments" in request ? request.arguments : request.method);
			},
		});

		const invalid = await call(runtime, "events/poll", {
			name: "build.finished",
			arguments: { project: 7 },
			cursor: "0",
		});
		expect(invalid.error).toEqual({
			code: -32_602,
			message: 'Invalid arguments for event "build.finished": project: must be a non-empty string',
			data: { issues: [{ message: "must be a non-empty string", path: ["project"] }] },
		});
		expect(authorized).toEqual([]);
		expect(read).not.toHaveBeenCalled();

		const valid = await call(runtime, "events/poll", {
			name: "build.finished",
			arguments: { project: "Web" },
			cursor: "0",
		});
		expect(valid.result?.["events"]).toHaveLength(1);
		expect(authorized).toEqual([{ project: "web", branch: "main" }]);
		expect(read).toHaveBeenCalledWith(
			expect.objectContaining({ arguments: { project: "web", branch: "main" } }),
			expect.anything(),
		);

		// An event without a schema keeps its arguments, and the provider answers for it.
		const unknown = await call(runtime, "events/poll", {
			name: "nope",
			arguments: { anything: true },
			cursor: null,
		});
		expect(unknown.error).toMatchObject({ code: -32_023, data: { kind: "event" } });
	});

	it("refuses a stream whose arguments are not valid, before it opens", async () => {
		const runtime = serve(new Log(), { argumentsSchema: () => projectArguments });

		const refused = await call(runtime, "events/stream", { name: "build.finished", cursor: null });

		expect(refused.error?.code).toBe(-32_602);
	});

	it("leaves out the occurrences that do not match the subscription, keeping the cursors", async () => {
		const log = new Log();
		for (const [id, project] of [
			["a", "web"],
			["b", "api"],
			["c", "web"],
		] as const) {
			log.add(id);
			Object.assign(log.occurrences.at(-1)!.data, { project });
		}
		const runtime = serve(log, { matches: mcpEventMatchesArguments });
		const poll = (project: string | undefined, cursor: string) =>
			call(runtime, "events/poll", {
				name: "build.finished",
				arguments: project === undefined ? {} : { project },
				cursor,
			});

		const web = await poll("web", "0");
		expect(web.result).toMatchObject({
			events: [{ eventId: "a" }, { eventId: "c" }],
			cursor: "3",
			hasMore: false,
		});
		// Nothing matched, and the cursor still moves past what was read.
		expect((await poll("docs", "0")).result).toMatchObject({ events: [], cursor: "3" });
		expect((await poll(undefined, "1")).result).toMatchObject({
			events: [{ eventId: "b" }, { eventId: "c" }],
		});
	});

	it("streams only matching occurrences", async () => {
		const log = new Log();
		const runtime = serve(log, {
			stream: { minHeartbeatMs: 1 },
			matches: (occurrence, subscription, context) =>
				context.principal === "alice" && mcpEventMatchesArguments(occurrence, subscription),
		});
		const response = await runtime.fetch(
			rpc("events/stream", { name: "build.finished", arguments: { id: "b" }, cursor: null }),
		);
		const next = frames(response);
		expect(await next()).toMatchObject({ method: "notifications/events/active" });

		log.add("a");
		log.add("b");

		expect(await next()).toMatchObject({
			method: "notifications/events/event",
			params: { eventId: "b" },
		});
		await next.cancel();
	});

	it("compares arguments with occurrence data by JSON value", () => {
		const occurrence = { data: { orgId: "o-1", labels: ["a", "b"], flow: { id: 1, on: true } } };

		expect(mcpEventMatchesArguments(occurrence, { arguments: {} })).toBe(true);
		expect(mcpEventMatchesArguments(occurrence, { arguments: { orgId: "o-1" } })).toBe(true);
		expect(
			mcpEventMatchesArguments(occurrence, {
				arguments: { flow: { on: true, id: 1 }, labels: ["a", "b"], skipped: undefined },
			}),
		).toBe(true);
		expect(mcpEventMatchesArguments(occurrence, { arguments: { orgId: "o-2" } })).toBe(false);
		expect(mcpEventMatchesArguments(occurrence, { arguments: { labels: ["b", "a"] } })).toBe(false);
		expect(mcpEventMatchesArguments(occurrence, { arguments: { missing: null } })).toBe(false);
	});
});

function lookbackRegistry(log: Log) {
	const requests: McpEventsWebhookSubscribeRequest[] = [];
	const stored = new Map<string, { cursor: string | null; queue: McpEventsSourceOccurrence[] }>();
	const webhooks: McpEventsWebhookRegistry = {
		subscribe(request) {
			requests.push(request);
			// A refresh keeps the subscription's position and queue.
			const current = stored.get(request.id);
			if (current !== undefined) {
				return { refreshBefore: null, cursor: current.cursor, truncated: false };
			}
			const first = log.read(request);
			// The first read's occurrences are queued before its cursor (after them) is kept.
			stored.set(request.id, { cursor: first.cursor, queue: [...first.events] });
			return { refreshBefore: null, cursor: first.cursor, truncated: first.truncated };
		},
		unsubscribe: (request) => stored.delete(request.id),
	};
	/** One delivery round: the queue, then a read from the kept cursor without the lookback. */
	const deliver = (id: string): string[] => {
		const subscription = stored.get(id)!;
		const next = log.read({ name: "build.finished", cursor: subscription.cursor });
		const delivered = [...subscription.queue, ...next.events].map((event) => event.eventId);
		stored.set(id, { cursor: next.cursor, queue: [] });
		return delivered;
	};
	return { requests, webhooks, deliver };
}

describe("webhook subscriptions", () => {
	function registry() {
		const stored = new Map<string, Record<string, unknown>>();
		const verified = new Set<string>();
		const webhooks: McpEventsWebhookRegistry = {
			isVerified: ({ principal, url }) => verified.has(`${principal} ${url}`),
			subscribe(request) {
				if (request.verifiedAt !== undefined) verified.add(`${request.principal} ${request.url}`);
				stored.set(request.id, { ...request });
				return {
					refreshBefore: "2030-01-01T00:00:00.000Z",
					cursor: request.cursor ?? "0",
					truncated: false,
				};
			},
			unsubscribe: (request) => stored.delete(request.id),
		};
		return { stored, webhooks };
	}

	function echoingEndpoint(
		answer: (challenge: string) => Response = (challenge) => Response.json({ challenge }),
	) {
		const calls: { url: string; init: RequestInit }[] = [];
		const fetch: McpEventsFetch = async (url, init) => {
			calls.push({ url: String(url), init: init! });
			const { challenge } = JSON.parse(bodyOf(init)) as { challenge: string };
			return answer(challenge);
		};
		return { calls, fetch };
	}

	it("verifies the endpoint once, then upserts by a derived id", async () => {
		const log = new Log();
		const { stored, webhooks } = registry();
		log.webhooks = webhooks;
		const endpoint = echoingEndpoint();
		const runtime = serve(log, { webhooks: { fetch: endpoint.fetch } });
		const secret = createMcpEventsWebhookSecret();
		const params = {
			name: "build.finished",
			arguments: { project: "p", branch: "main" },
			delivery: { mode: "webhook", url: "https://hooks.example/in", secret },
		};
		const first = await call(runtime, "events/subscribe", params);
		const id = mcpEventsSubscriptionId({
			principal: "alice",
			url: "https://hooks.example/in",
			name: "build.finished",
			arguments: { branch: "main", project: "p" },
		});
		expect(first.result).toMatchObject({
			id,
			refreshBefore: "2030-01-01T00:00:00.000Z",
			cursor: "0",
		});
		expect(endpoint.calls).toHaveLength(1);
		const verification = endpoint.calls[0]!;
		const headers = new Headers(verification.init.headers);
		expect(headers.get(MCP_EVENTS_SUBSCRIPTION_ID_HEADER)).toBe(id);
		expect(verification.init.redirect).toBe("manual");
		expect(verifyMcpEventsWebhook({ secret, headers, body: bodyOf(verification.init) })).toBe(true);
		expect(stored.get(id)).toMatchObject({
			secret,
			canonicalArguments: canonicalJson(params.arguments),
		});

		// The same key again: no second verification, the same subscription.
		const again = await call(runtime, "events/subscribe", {
			...params,
			arguments: { branch: "main", project: "p" },
		});
		expect(again.result?.["id"]).toBe(id);
		expect(endpoint.calls).toHaveLength(1);
		expect(stored.size).toBe(1);

		const removed = await call(runtime, "events/unsubscribe", {
			name: "build.finished",
			arguments: params.arguments,
			delivery: { url: "https://hooks.example/in" },
		});
		expect(removed.result).toEqual(expect.objectContaining({}));
		const missing = await call(runtime, "events/unsubscribe", {
			name: "build.finished",
			arguments: params.arguments,
			delivery: { url: "https://hooks.example/in" },
		});
		expect(missing.error).toMatchObject({ code: -32_023, data: { kind: "subscription" } });
	});

	async function subscribeWithLookback(log: Log) {
		const lookback = lookbackRegistry(log);
		log.webhooks = lookback.webhooks;
		const runtime = serve(log, { webhooks: { fetch: echoingEndpoint().fetch } });
		const secret = createMcpEventsWebhookSecret();
		const subscribe = (cursor: string | null) =>
			call(runtime, "events/subscribe", {
				name: "build.finished",
				cursor,
				maxAgeMs: 60_000,
				delivery: { mode: "webhook", url: "https://hooks.example/in", secret },
			});
		const subscribed = await subscribe("0");
		return { ...lookback, subscribe, subscribed, id: String(subscribed.result?.["id"]) };
	}

	it("hands the lookback to the registry and answers the cutoff after an empty first read", async () => {
		const log = new Log();
		log.add("a");
		log.add("b");
		const { requests, subscribed, deliver, id } = await subscribeWithLookback(log);
		expect(requests).toEqual([expect.objectContaining({ cursor: "0", maxAgeMs: 60_000 })]);
		expect(subscribed.result).toMatchObject({ cursor: "2", truncated: false });
		log.add("c", new Date());
		expect(deliver(id)).toEqual(["c"]);
	});

	it("delivers a lookback's first events once, and nothing older, when the first read returns some", async () => {
		const log = new Log();
		log.add("a");
		log.add("b", new Date());
		log.add("c", new Date());
		const { subscribed, deliver, id } = await subscribeWithLookback(log);
		// The watermark is after the queued first batch: subscribing again from it repeats nothing.
		expect(subscribed.result).toMatchObject({ cursor: "3", truncated: false });
		log.add("d", new Date());
		expect(deliver(id)).toEqual(["b", "c", "d"]);
		expect(deliver(id)).toEqual([]);
	});

	it("keeps a subscription's position and queue when it is refreshed", async () => {
		const log = new Log();
		log.add("a");
		log.add("b", new Date());
		const { subscribe, subscribed, deliver, id } = await subscribeWithLookback(log);
		expect(subscribed.result).toMatchObject({ cursor: "2" });
		// Refreshed with the original cursor and lookback before the first delivery: the queued
		// event is neither dropped nor queued twice.
		expect((await subscribe("0")).result).toMatchObject({ id, cursor: "2" });
		log.add("c", new Date());
		expect(deliver(id)).toEqual(["b", "c"]);
		// Refreshed with its watermark after deliveries: nothing is delivered again.
		expect((await subscribe("2")).result).toMatchObject({ id, cursor: "3" });
		expect(deliver(id)).toEqual([]);
	});

	it("refuses insecure URLs, bad secrets, failed challenges and anonymous callers", async () => {
		const log = new Log();
		log.webhooks = registry().webhooks;
		const wrong = echoingEndpoint(() => Response.json({ challenge: "nope" }));
		const runtime = serve(log, { webhooks: { fetch: wrong.fetch } });
		const secret = createMcpEventsWebhookSecret();
		const subscribe = (delivery: Record<string, unknown>) =>
			call(runtime, "events/subscribe", {
				name: "build.finished",
				delivery: { mode: "webhook", ...delivery },
			});
		expect((await subscribe({ url: "http://hooks.example/in", secret })).error?.code).toBe(-32_602);
		expect(
			(await subscribe({ url: "https://hooks.example/in", secret: "whsec_c2hvcnQ=" })).error?.code,
		).toBe(-32_602);
		expect((await subscribe({ url: "https://hooks.example/in", secret })).error).toMatchObject({
			code: -32_027,
			data: { reason: "challenge_failed" },
		});

		const anonymous = serve(log, { principal: () => undefined, webhooks: { fetch: wrong.fetch } });
		const refused = await call(anonymous, "events/subscribe", {
			name: "build.finished",
			delivery: { mode: "webhook", url: "https://hooks.example/in", secret },
		});
		expect(refused.error?.code).toBe(-32_024);
	});

	it("reports an endpoint whose answer breaks off as failing verification", async () => {
		const log = new Log();
		log.webhooks = registry().webhooks;
		const broken = echoingEndpoint(
			() =>
				new Response(
					new ReadableStream({
						start(controller) {
							controller.error(new Error("socket hang up"));
						},
					}),
					{ status: 200 },
				),
		);
		const runtime = serve(log, { webhooks: { fetch: broken.fetch } });
		const answer = await call(runtime, "events/subscribe", {
			name: "build.finished",
			delivery: {
				mode: "webhook",
				url: "https://hooks.example/in",
				secret: createMcpEventsWebhookSecret(),
			},
		});
		expect(answer.error).toMatchObject({ code: -32_027, data: { reason: "connection_refused" } });
	});

	it("stores validated arguments under the id of the arguments as sent, after authorize", async () => {
		const log = new Log();
		const { stored, webhooks } = registry();
		log.webhooks = webhooks;
		const endpoint = echoingEndpoint();
		let allowed = false;
		const runtime = serve(log, {
			webhooks: { fetch: endpoint.fetch },
			argumentsSchema: () => projectArguments,
			authorize: (request) => {
				if (!allowed) throw McpEventsError.forbidden(`No ${request.method} for you.`);
			},
		});
		const params = {
			name: "build.finished",
			arguments: { project: "Web" },
			delivery: {
				mode: "webhook",
				url: "https://hooks.example/in",
				secret: createMcpEventsWebhookSecret(),
			},
		};

		const refused = await call(runtime, "events/subscribe", params);
		expect(refused.error).toMatchObject({ code: -32_024, message: "No events/subscribe for you." });
		expect(endpoint.calls).toHaveLength(0);
		expect(stored.size).toBe(0);

		allowed = true;
		const subscribed = await call(runtime, "events/subscribe", params);
		const id = mcpEventsSubscriptionId({
			principal: "alice",
			url: "https://hooks.example/in",
			name: "build.finished",
			arguments: { project: "Web" },
		});
		expect(subscribed.result?.["id"]).toBe(id);
		expect(stored.get(id)).toMatchObject({
			arguments: { project: "web", branch: "main" },
			canonicalArguments: canonicalJson({ project: "Web" }),
		});

		const invalid = await call(runtime, "events/unsubscribe", {
			name: "build.finished",
			arguments: {},
			delivery: { url: "https://hooks.example/in" },
		});
		expect(invalid.error?.code).toBe(-32_602);
		const removed = await call(runtime, "events/unsubscribe", {
			name: "build.finished",
			arguments: { project: "Web" },
			delivery: { url: "https://hooks.example/in" },
		});
		expect(removed.error).toBeUndefined();
		expect(stored.size).toBe(0);
	});

	it("needs a fetch to verify endpoints", () => {
		const log = new Log();
		log.webhooks = registry().webhooks;
		expect(() => createMcpEventsFeature({ provider: log })).toThrow(TypeError);
	});
});

describe("webhook delivery", () => {
	it("signs like Standard Webhooks", () => {
		// The Standard Webhooks reference vector.
		expect(
			signMcpEventsWebhook({
				secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
				webhookId: "msg_p5jXN8AQM9LWM0D4loKWxJek",
				timestamp: 1_614_265_330,
				body: '{"test": 2432232314}',
			}),
		).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
	});

	it("posts a signed occurrence and classifies the answer", async () => {
		const secret = createMcpEventsWebhookSecret();
		const occurrence = {
			eventId: "e1",
			name: "n",
			timestamp: "2026-01-01T00:00:00.000Z",
			data: {},
			cursor: "1",
		};
		let answer = new Response(null, { status: 204 });
		let seen: RequestInit | undefined;
		const fetch: McpEventsFetch = async (_url, init) => {
			seen = init;
			return answer;
		};
		const base = {
			fetch,
			url: "https://hooks.example/in",
			secret,
			subscriptionId: "sub_x",
			message: occurrence,
		};
		const delivered = await sendMcpEventsWebhook({ ...base, webhookId: "msg_fixed" });
		expect(delivered).toMatchObject({ ok: true, status: 204, webhookId: "msg_fixed" });
		const headers = new Headers(seen!.headers);
		expect(headers.get("webhook-id")).toBe("msg_fixed");
		expect(verifyMcpEventsWebhook({ secret, headers, body: bodyOf(seen) })).toBe(true);
		expect(JSON.parse(bodyOf(seen))).toEqual(occurrence);

		answer = new Response(null, { status: 410 });
		expect(await sendMcpEventsWebhook(base)).toMatchObject({
			ok: false,
			retryable: false,
			status: 410,
		});
		answer = new Response(null, { status: 503, headers: { "retry-after": "3" } });
		expect(await sendMcpEventsWebhook(base)).toMatchObject({
			ok: false,
			retryable: true,
			reason: "http_5xx",
			retryAfterMs: 3_000,
		});
		const refused = await sendMcpEventsWebhook({
			...base,
			fetch: async () => {
				throw new TypeError("fetch failed", {
					cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
				});
			},
		});
		expect(refused).toMatchObject({ ok: false, retryable: true, reason: "connection_refused" });
		const large = await sendMcpEventsWebhook({
			...base,
			message: { ...occurrence, data: { blob: "x".repeat(300_000) } },
		});
		expect(large).toMatchObject({ ok: false, retryable: false, status: 413 });
	});

	it("rejects stale or forged deliveries on the receiving side", () => {
		const secret = createMcpEventsWebhookSecret();
		const body = "{}";
		const timestamp = Math.floor(Date.now() / 1_000) - 3_600;
		const headers = new Headers({
			"webhook-id": "msg_1",
			"webhook-timestamp": String(timestamp),
			"webhook-signature": signMcpEventsWebhook({ secret, webhookId: "msg_1", timestamp, body }),
		});
		expect(verifyMcpEventsWebhook({ secret, headers, body })).toBe(false);
		expect(verifyMcpEventsWebhook({ secret, headers, body, now: timestamp * 1_000 })).toBe(true);
		expect(
			verifyMcpEventsWebhook({
				secret: createMcpEventsWebhookSecret(),
				headers,
				body,
				now: timestamp * 1_000,
			}),
		).toBe(false);
	});
});
