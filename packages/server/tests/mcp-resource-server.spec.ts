import type { AuthInfo } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { McpResourceServer } from "../src/auth/index.ts";
import { McpServerRuntime } from "../src/index.ts";

describe("McpResourceServer", () => {
	it("rejects missing tokens before dispatch", async () => {
		const handler = createHandler();
		const fetch = vi.spyOn(handler, "fetch");
		const resourceServer = new McpResourceServer(handler, {
			bearerAuth: {
				verifier: { verifyAccessToken: vi.fn<() => Promise<AuthInfo>>() },
				requiredScopes: ["mcp"],
			},
		});

		try {
			const response = await resourceServer.fetch(new Request("https://api.example.com/mcp"));

			expect(response.status).toBe(401);
			expect(response.headers.get("www-authenticate")).toBe('Bearer scope="mcp"');
			expect(await response.text()).toBe("");
			expect(fetch).not.toHaveBeenCalled();
		} finally {
			await resourceServer.close();
		}
	});

	it("distinguishes discovery from rejected credentials and preserves anonymous policy", async () => {
		const handler = createHandler();
		const dispatch = vi.spyOn(handler, "fetch");
		const anonymous = vi.fn(() => undefined);
		const verifyAccessToken = vi.fn(async (token: string) => ({
			token,
			clientId: "test",
			scopes: ["read", "list"],
			expiresAt: 1,
		}));
		const server = new McpResourceServer(handler, {
			bearerAuth: {
				verifier: { verifyAccessToken },
				resourceMetadataUrl: "https://api.example.com/.well-known/oauth-protected-resource/mcp",
				requiredScopes: ["read", "list"],
			},
			anonymous,
		});
		const url = "https://api.example.com/mcp";
		try {
			for (const headers of [new Headers(), new Headers({ authorization: "Basic example" })]) {
				const response = await server.fetch(new Request(url, { method: "POST", headers }));
				expect(response.status).toBe(401);
				expect(response.headers.get("www-authenticate")).toBe(
					'Bearer resource_metadata="https://api.example.com/.well-known/oauth-protected-resource/mcp", scope="read list"',
				);
				expect(await response.text()).toBe("");
			}
			expect(verifyAccessToken).not.toHaveBeenCalled();
			const expired = await server.fetch(
				new Request(url, { headers: { authorization: "bearer expired" } }),
			);
			expect(expired.status).toBe(401);
			expect(expired.headers.get("www-authenticate")).toContain('error="invalid_token"');
			expect(verifyAccessToken).toHaveBeenCalledWith("expired");
			expect(anonymous).toHaveBeenCalledTimes(3);
			expect(dispatch).not.toHaveBeenCalled();
		} finally {
			await server.close();
		}
	});

	it("passes verified identity into the MCP handler", async () => {
		const authInfo: AuthInfo = {
			token: "secret",
			clientId: "artifact-agent",
			scopes: ["mcp"],
			expiresAt: Date.now() / 1000 + 60,
		};
		const handler = createHandler();
		const fetch = vi.spyOn(handler, "fetch");
		const resourceServer = new McpResourceServer(handler, {
			bearerAuth: {
				verifier: { verifyAccessToken: async () => authInfo },
				requiredScopes: ["mcp"],
			},
		});

		try {
			await resourceServer.fetch(
				new Request("https://api.example.com/mcp", {
					headers: { authorization: "Bearer secret" },
				}),
			);

			expect(fetch).toHaveBeenCalledWith(
				expect.any(Request),
				expect.objectContaining({ authInfo }),
			);
		} finally {
			await resourceServer.close();
		}
	});
});

function createHandler(): McpServerRuntime {
	return new McpServerRuntime({
		name: "auth-test",
		serverInfo: { name: "auth-test", version: "1.0.0" },
		middleware: [async () => new Response("ok")],
	});
}
