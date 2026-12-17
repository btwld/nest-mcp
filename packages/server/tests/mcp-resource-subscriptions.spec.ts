import { McpAuthorizationError, allowMcpOperation, denyMcpOperation } from "@nest-mcp/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { McpServerRuntime } from "../src/index.ts";
import type {
	McpResourceSubscriptionAuthorizationPolicy,
	McpServerDefinition,
	McpServerRuntimeEvent,
} from "../src/index.ts";

const META = {
	"io.modelcontextprotocol/protocolVersion": "2026-07-28",
	"io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
	"io.modelcontextprotocol/clientCapabilities": {},
};

const OWN = "inbox://alice";
const OTHER = "inbox://bob";

interface ListenInit {
	/** The `Mcp-Method` header; `null` leaves it out. */
	readonly header?: string | null;
	/** The method in the body. */
	readonly method?: string;
	readonly notifications?: Record<string, unknown>;
}

function listenBody(uris: readonly unknown[], init: ListenInit = {}): Record<string, unknown> {
	return {
		jsonrpc: "2.0",
		id: 7,
		method: init.method ?? "subscriptions/listen",
		params: {
			notifications: init.notifications ?? { resourceSubscriptions: uris },
			_meta: META,
		},
	};
}

function listen(uris: readonly unknown[], init: ListenInit = {}): Request {
	const header = init.header === undefined ? "subscriptions/listen" : init.header;
	return new Request("http://localhost/mcp", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": "2026-07-28",
			...(header === null ? {} : { "mcp-method": header }),
		},
		body: JSON.stringify(listenBody(uris, init)),
	});
}

/** Reads SSE messages from a streaming response as they arrive. */
function messages(response: Response) {
	const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = "";
	const next = async (): Promise<{ method?: string; params?: Record<string, unknown> }> => {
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

function isEventStream(response: Response): boolean {
	return response.headers.get("content-type")?.includes("text/event-stream") === true;
}

/** Admits a caller to the inbox named after its subject, and to nothing else. */
const ownInbox: McpResourceSubscriptionAuthorizationPolicy["authorize"] = (operation) =>
	operation.input.uris.every((uri) => uri === `inbox://${operation.context.principal?.subject}`)
		? allowMcpOperation()
		: denyMcpOperation("Not the caller's inbox.");

const alice = { authInfo: { token: "opaque", clientId: "alice", scopes: ["inbox:read"] } };

describe("resource subscription authorization", () => {
	let serving: McpServerRuntime | undefined;

	afterEach(async () => {
		await serving?.close();
		serving = undefined;
	});

	/** A server that advertises resource subscriptions and admits a caller to its own inbox. */
	function serve(
		authorize: McpResourceSubscriptionAuthorizationPolicy["authorize"],
		definition: Partial<McpServerDefinition> = {},
	) {
		const policy = vi.fn(authorize);
		const events: McpServerRuntimeEvent[] = [];
		const runtime = new McpServerRuntime({
			name: "inbox",
			serverInfo: { name: "inbox", version: "1" },
			features: [
				(server) => {
					server.server.registerCapabilities({ resources: { subscribe: true } });
				},
			],
			principalClaims: (authInfo) => ({ subject: authInfo.clientId }),
			resourceSubscriptionAuthorization: { authorize: policy },
			observer: (event) => {
				events.push(event);
			},
			...definition,
		});
		serving = runtime;
		return { runtime, policy, events };
	}

	it("opens the stream for the URIs the policy allows", async () => {
		const { runtime, policy } = serve(ownInbox);

		const response = await runtime.fetch(listen([OWN]), alice);

		expect(response.status).toBe(200);
		const next = messages(response);
		expect(await next()).toMatchObject({
			method: "notifications/subscriptions/acknowledged",
			params: { notifications: { resourceSubscriptions: [OWN] } },
		});
		runtime.notify.resourceUpdated(OTHER);
		runtime.notify.resourceUpdated(OWN);
		expect(await next()).toMatchObject({
			method: "notifications/resources/updated",
			params: { uri: OWN },
		});
		await next.cancel();
		expect(policy).toHaveBeenCalledTimes(1);
		const [operation] = policy.mock.calls[0]!;
		expect(operation.input).toMatchObject({
			runtimeName: "inbox",
			uris: [OWN],
			authInfo: alice.authInfo,
		});
		expect(operation.input.request.headers.get("mcp-method")).toBe("subscriptions/listen");
		expect(operation.context.principal).toMatchObject({ subject: "alice", scopes: ["inbox:read"] });
	});

	it("answers 403 with a JSON-RPC error, and opens nothing, when the policy denies", async () => {
		const { runtime, policy, events } = serve(ownInbox);

		const response = await runtime.fetch(listen([OWN, OTHER]), alice);

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({
			jsonrpc: "2.0",
			id: 7,
			error: { code: -32_002, message: "The requested resource subscriptions are not available." },
		});
		expect(policy.mock.calls[0]![0].input.uris).toEqual([OWN, OTHER]);
		expect(events.map((event) => event.phase)).toEqual(["request:rejected"]);
		expect(events[0]).toMatchObject({ status: 403 });
	});

	it("refuses an anonymous caller the same way", async () => {
		const { runtime } = serve(ownInbox);

		const response = await runtime.fetch(listen([OWN]));

		expect(response.status).toBe(403);
	});

	it.each([
		[
			"throws",
			() => {
				throw new Error("policy backend is down");
			},
		],
		[
			"answers a decision that is not valid",
			() => ({ effect: "deny", reason: "", attributes: {} }),
		],
	] satisfies [string, McpResourceSubscriptionAuthorizationPolicy["authorize"]][])(
		"fails closed and reports it when the policy %s",
		async (_case, authorize) => {
			const onError = vi.fn();
			const { runtime } = serve(authorize, { onError });

			const response = await runtime.fetch(listen([OWN]), alice);

			expect(response.status).toBe(403);
			expect(isEventStream(response)).toBe(false);
			expect(onError).toHaveBeenCalledTimes(1);
			expect(onError.mock.calls[0]![0]).toBeInstanceOf(McpAuthorizationError);
		},
	);

	it("reads the URIs from a body the host already parsed", async () => {
		const { runtime, policy } = serve(ownInbox);
		const request = listen([OTHER]);

		const response = await runtime.fetch(request, { ...alice, parsedBody: listenBody([OTHER]) });

		expect(response.status).toBe(403);
		expect(policy.mock.calls[0]![0].input.uris).toEqual([OTHER]);
	});

	it("does not ask about a listen that names no resource", async () => {
		const { runtime, policy } = serve(ownInbox);

		const response = await runtime.fetch(
			listen([], { notifications: { toolsListChanged: true, resourceSubscriptions: [] } }),
			alice,
		);

		expect(response.status).toBe(200);
		expect(isEventStream(response)).toBe(true);
		await response.body?.cancel();
		expect(policy).not.toHaveBeenCalled();
	});

	it("does not ask about other requests", async () => {
		const { runtime, policy } = serve(ownInbox);

		const response = await runtime.fetch(
			listen([OTHER], { header: "tools/list", method: "tools/list" }),
			alice,
		);

		expect(policy).not.toHaveBeenCalled();
		expect(response.status).not.toBe(403);
	});

	// The policy looks at requests whose Mcp-Method header says subscriptions/listen. A request
	// that hides the method from the header must never be served as one.
	it.each([
		["names another method in the header", "tools/list"],
		["has no method header", null],
	] as const)("is not served as a listen when it %s", async (_case, header) => {
		const { runtime, policy } = serve(ownInbox);

		const response = await runtime.fetch(listen([OTHER], { header }), alice);

		expect(policy).not.toHaveBeenCalled();
		expect(response.status).toBeGreaterThanOrEqual(400);
		expect(isEventStream(response)).toBe(false);
	});

	it("leaves a body it cannot read as a listen to the SDK", async () => {
		const { runtime, policy } = serve(ownInbox);

		const response = await runtime.fetch(listen([OTHER], { method: "tools/list" }), alice);

		expect(policy).not.toHaveBeenCalled();
		expect(response.status).toBeGreaterThanOrEqual(400);
		expect(isEventStream(response)).toBe(false);
	});

	it("serves every listen when no policy is configured", async () => {
		const runtime = new McpServerRuntime({
			name: "open",
			serverInfo: { name: "open", version: "1" },
			features: [
				(server) => {
					server.server.registerCapabilities({ resources: { subscribe: true } });
				},
			],
		});

		serving = runtime;

		const response = await runtime.fetch(listen([OTHER]));

		expect(response.status).toBe(200);
		expect(isEventStream(response)).toBe(true);
		await response.body?.cancel();
	});
});
