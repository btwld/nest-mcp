import { Injectable } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { afterEach, describe, expect, it } from "vitest";
import { McpModule, McpRuntimeService, allowMcpOperation, denyMcpOperation } from "../src/index.ts";
import type { McpResourceSubscriptionAuthorizationPolicy } from "../src/index.ts";

/** What the policy was asked, shared with the test through injection. */
@Injectable()
class Asked {
	readonly uris: (readonly string[])[] = [];
}

/** Admits a caller to its own inbox only, and needs a collaborator from the MCP root. */
@Injectable()
class OwnInboxPolicy implements McpResourceSubscriptionAuthorizationPolicy {
	constructor(private readonly asked: Asked) {}

	authorize: McpResourceSubscriptionAuthorizationPolicy["authorize"] = (operation) => {
		this.asked.uris.push(operation.input.uris);
		const own = `inbox://${operation.context.principal?.clientId}`;
		return operation.input.uris.every((uri) => uri === own)
			? allowMcpOperation()
			: denyMcpOperation("A caller listens to its own inbox only.");
	};
}

function listen(uri: string): Request {
	return new Request("http://localhost/mcp", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": "2026-07-28",
			"mcp-method": "subscriptions/listen",
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: "listen-1",
			method: "subscriptions/listen",
			params: {
				notifications: { resourceSubscriptions: [uri] },
				_meta: {
					"io.modelcontextprotocol/protocolVersion": "2026-07-28",
					"io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
					"io.modelcontextprotocol/clientCapabilities": {},
				},
			},
		}),
	});
}

describe("resource subscription authorization on a Nest server", () => {
	let application: INestApplication | undefined;

	afterEach(async () => {
		await application?.close();
		application = undefined;
	});

	it("asks the injected policy before a listen stream opens", async () => {
		const asked = new Asked();
		const testingModule = await Test.createTestingModule({
			imports: [
				McpModule.forRoot({
					collaborators: {
						providers: [{ provide: Asked, useValue: asked }, OwnInboxPolicy],
					},
					servers: [
						{
							name: "inbox",
							serverInfo: { name: "inbox", version: "1.0.0" },
							resourceSubscriptionAuthorization: OwnInboxPolicy,
						},
					],
				}),
			],
		}).compile();
		application = testingModule.createNestApplication();
		await application.init();
		const runtime = application.get(McpRuntimeService).server("inbox");
		const alice = { authInfo: { token: "opaque", clientId: "alice", scopes: [] } };

		const refused = await runtime.fetch(listen("inbox://bob"), alice);
		const opened = await runtime.fetch(listen("inbox://alice"), alice);

		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({ id: "listen-1", error: { code: -32_002 } });
		expect(opened.status).toBe(200);
		expect(opened.headers.get("content-type")).toContain("text/event-stream");
		await opened.body?.cancel();
		expect(asked.uris).toEqual([["inbox://bob"], ["inbox://alice"]]);
	});
});
