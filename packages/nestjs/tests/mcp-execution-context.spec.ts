import type { ArgumentsHost } from "@nestjs/common";
import { ExecutionContextHost } from "@nestjs/core/helpers/execution-context-host.js";
import { describe, expect, it } from "vitest";
import { MCP_CONTEXT_TYPE, McpExecutionContext, McpModuleError } from "../src/index.ts";
import { McpHandlerCall } from "../src/execution/mcp-handler-call.ts";

function host(type: string, args: unknown[]): ArgumentsHost {
	const context = new ExecutionContextHost(args);
	context.setType(type);
	return context;
}

function request(sessionId?: string) {
	return {
		...(sessionId === undefined ? {} : { sessionId }),
		mcpReq: { id: 7, method: "tools/call", signal: new AbortController().signal },
		http: { authInfo: { token: "opaque", clientId: "agent-1", scopes: ["orders:read"] } },
	};
}

function captureFailure(task: () => unknown): unknown {
	try {
		task();
		return undefined;
	} catch (error) {
		return error;
	}
}

describe("McpExecutionContext", () => {
	it("names the context type it serves", () => {
		expect(MCP_CONTEXT_TYPE).toBe("mcp");
	});

	it("reads the call from the host arguments alone, as an exception filter's host has them", () => {
		const call = new McpHandlerCall({
			kind: "resource",
			name: "order",
			serverName: "orders",
			uri: new URL("orders://o-7"),
			principal: { clientId: "agent-1", scopes: ["orders:read"], subject: "user-1" },
		});
		const sdkContext = request("session-1");

		const mcp = McpExecutionContext.create(host("mcp", [{ id: "o-7" }, sdkContext, call]));

		expect(mcp.getKind()).toBe("resource");
		expect(mcp.getName()).toBe("order");
		expect(mcp.getServerName()).toBe("orders");
		expect(mcp.getArguments()).toEqual({ id: "o-7" });
		expect(mcp.getUri()?.href).toBe("orders://o-7");
		expect(mcp.getRequest()).toBe(sdkContext);
		expect(mcp.getAuthInfo()?.clientId).toBe("agent-1");
		expect(mcp.getPrincipal()).toEqual({
			clientId: "agent-1",
			scopes: ["orders:read"],
			subject: "user-1",
		});
		expect(mcp.getSession()).toEqual({ id: "session-1" });
	});

	it("hands out a copy of the resource URI", () => {
		const call = new McpHandlerCall({
			kind: "resource",
			name: "order",
			serverName: "orders",
			uri: new URL("orders://o-7"),
		});
		const mcp = McpExecutionContext.create(host("mcp", [{}, request(), call]));

		const uri = mcp.getUri();
		if (uri !== undefined) uri.hash = "changed";

		expect(mcp.getUri()?.href).toBe("orders://o-7");
	});

	it("has no URI, token, principal or session id where the call has none", () => {
		const call = new McpHandlerCall({ kind: "tool", name: "ping", serverName: "orders" });
		const sdkContext = { mcpReq: { id: 1, method: "tools/call", signal: AbortSignal.abort() } };

		const mcp = McpExecutionContext.create(host("mcp", [{}, sdkContext, call]));

		expect(mcp.getUri()).toBeUndefined();
		expect(mcp.getAuthInfo()).toBeUndefined();
		expect(mcp.getPrincipal()).toBeUndefined();
		expect(mcp.getSession()).toEqual({ id: undefined });
	});

	it("has empty arguments when the validated input is not an object", () => {
		const call = new McpHandlerCall({ kind: "tool", name: "ping", serverName: "orders" });

		for (const input of [undefined, null, "text", ["a"]]) {
			const mcp = McpExecutionContext.create(host("mcp", [input, request(), call]));

			expect(mcp.getArguments()).toEqual({});
		}
	});

	it("refuses a context of another type", () => {
		const failure = captureFailure(() => McpExecutionContext.create(host("http", [{}, {}, {}])));

		expect(failure).toBeInstanceOf(McpModuleError);
		if (!(failure instanceof McpModuleError)) return;
		expect(failure.code).toBe("INVALID_EXECUTION_CONTEXT");
		expect(failure.message).toContain('needs an "mcp" context and received "http"');
	});

	it("refuses an mcp host that does not carry a handler call", () => {
		const call = new McpHandlerCall({ kind: "tool", name: "ping", serverName: "orders" });

		for (const args of [[], [{}, request()], [{}, {}, call], [{}, request(), { kind: "tool" }]]) {
			const failure = captureFailure(() => McpExecutionContext.create(host("mcp", args)));

			expect(failure).toBeInstanceOf(McpModuleError);
			if (!(failure instanceof McpModuleError)) return;
			expect(failure.code).toBe("INVALID_EXECUTION_CONTEXT");
		}
	});
});
