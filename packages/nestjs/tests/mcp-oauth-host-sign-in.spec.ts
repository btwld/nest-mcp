import { createHash, randomBytes } from "node:crypto";
import { Controller, type INestApplication } from "@nestjs/common";
import { ExpressAdapter } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { McpMemoryOAuthStore, createMcpTokenKeyRing, generateMcpSigningKey } from "@nest-mcp/auth";
import type { McpHostSignInOptions, McpOAuthClient } from "@nest-mcp/auth";
import { afterEach, describe, expect, it } from "vitest";
import { McpModule } from "../src/mcp.module.ts";
import { McpHttpControllerFor } from "../src/mcp-http.controller.ts";
import { McpOAuthControllerFor } from "../src/oauth/mcp-oauth.controller.ts";
import { McpOAuthService } from "../src/oauth/mcp-oauth.service.ts";
import type { McpNestOAuthProxyOptions, McpOAuthHostSignInProvider } from "../src/index.ts";

const RESOURCE = "https://mcp.example.com/mcp";
const CLIENT_ID = "host-client";
const REDIRECT_URI = "https://app.example.com/callback";
const SIGN_IN_PAGE = "https://console.example.com/oauth/sign-in";

const CLIENT: McpOAuthClient = {
	clientId: CLIENT_ID,
	clientName: "Host Sign-in App",
	redirectUris: [REDIRECT_URI],
	tokenEndpointAuthMethod: "none",
	loopbackOnly: false,
	source: "registered",
};

const SIGNING = Symbol("SIGNING");
const SECRET = Symbol("SECRET");
const HOST = Symbol("HOST");
const STORE = Symbol("STORE");
const CLIENTS = Symbol("CLIENTS");
const UPSTREAM = Symbol("UPSTREAM");

function moduleFor(proxy: Partial<McpNestOAuthProxyOptions>) {
	const ring = createMcpTokenKeyRing({ keys: [generateMcpSigningKey("EdDSA")] });
	const hostSignIn: McpHostSignInOptions = {
		issuer: "https://accounts.example.com",
		subject: "verbatim",
		signInUrl: ({ transactionId }) => `${SIGN_IN_PAGE}?transaction=${transactionId}`,
		confirmAccount: async () => true,
	};
	const McpBase = McpHttpControllerFor("host-server");
	@Controller("mcp")
	class HostMcpController extends McpBase {}
	const OAuthBase = McpOAuthControllerFor("host-server");
	@Controller()
	class HostOAuthController extends OAuthBase {}

	return Test.createTestingModule({
		imports: [
			McpModule.forRoot({
				autoDiscover: false,
				collaborators: {
					providers: [
						{ provide: SIGNING, useValue: { getSigningKeys: () => ring } },
						{ provide: SECRET, useValue: { getMasterSecret: () => randomBytes(32) } },
						{
							provide: HOST,
							useValue: { getHostSignIn: () => hostSignIn } satisfies McpOAuthHostSignInProvider,
						},
						{ provide: UPSTREAM, useValue: { getUpstream: () => ({}) } },
						{ provide: STORE, useValue: new McpMemoryOAuthStore() },
						{
							provide: CLIENTS,
							useValue: {
								resolveClient: async (id: string) => (id === CLIENT_ID ? CLIENT : undefined),
							},
						},
					],
				},
				servers: [
					{
						name: "host-server",
						serverInfo: { name: "host-server", version: "1.0.0" },
						httpSecurity: { allowedOriginHostnames: ["127.0.0.1"] },
						oauth: {
							proxy: {
								issuer: "http://127.0.0.1",
								resources: [RESOURCE],
								scopesSupported: ["mcp:invoke"],
								signingKeys: SIGNING,
								secret: SECRET,
								stateStore: STORE,
								clientResolver: CLIENTS,
								...proxy,
							},
						},
					},
				],
			}),
		],
		controllers: [HostMcpController, HostOAuthController],
	}).compile();
}

describe("oauth.proxy.hostSignIn", () => {
	let application: INestApplication | undefined;
	afterEach(async () => {
		await application?.close();
		application = undefined;
	});

	it("authorizes through the host's sign-in page and McpOAuthService", async () => {
		application = (await moduleFor({ hostSignIn: HOST })).createNestApplication(
			new ExpressAdapter(),
		);
		await application.listen(0, "127.0.0.1");
		const baseUrl = await application.getUrl();

		const verifier = randomBytes(32).toString("base64url");
		const authorizeUrl = new URL(`${baseUrl}/oauth/authorize`);
		for (const [key, value] of Object.entries({
			client_id: CLIENT_ID,
			redirect_uri: REDIRECT_URI,
			response_type: "code",
			code_challenge: createHash("sha256").update(verifier).digest("base64url"),
			code_challenge_method: "S256",
			resource: RESOURCE,
			scope: "mcp:invoke",
		})) {
			authorizeUrl.searchParams.set(key, value);
		}
		const consentPage = await fetch(authorizeUrl, { redirect: "manual" });
		const cookie = /(__Host-nest_mcp_authz_[^=;]+=[^;]+)/.exec(
			consentPage.headers.get("set-cookie") ?? "",
		)?.[1];
		const html = await consentPage.text();
		const tx = /name="tx" value="([^"]+)"/.exec(html)?.[1] ?? "";
		const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";

		const approved = await fetch(`${baseUrl}/oauth/authorize/consent`, {
			method: "POST",
			redirect: "manual",
			headers: {
				"content-type": "application/x-www-form-urlencoded",
				origin: new URL(baseUrl).origin,
				cookie: cookie ?? "",
			},
			body: new URLSearchParams({ tx, csrf, action: "approve" }).toString(),
		});
		expect(approved.status).toBe(302);
		expect(approved.headers.get("location")).toBe(`${SIGN_IN_PAGE}?transaction=${tx}`);

		// The host's sign-in endpoint authenticated the user, then:
		const { redirectTo } = await application
			.get(McpOAuthService)
			.completeHostSignIn("host-server", { transactionId: tx, accountId: "account-7" });
		const callback = new URL(redirectTo);
		const back = await fetch(`${baseUrl}${callback.pathname}${callback.search}`, {
			redirect: "manual",
			headers: { cookie: cookie ?? "" },
		});
		const code = new URL(back.headers.get("location") ?? "").searchParams.get("code") ?? "";

		const tokens = await fetch(`${baseUrl}/oauth/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "authorization_code",
				code,
				redirect_uri: REDIRECT_URI,
				code_verifier: verifier,
				client_id: CLIENT_ID,
			}).toString(),
		});
		expect(tokens.status).toBe(200);
		const body: { access_token: string } = await tokens.json();
		const payload: unknown = JSON.parse(
			Buffer.from(body.access_token.split(".")[1] ?? "", "base64url").toString("utf8"),
		);
		const claims = payload;
		expect(claims).toMatchObject({ sub: "account-7", aud: RESOURCE, scope: "mcp:invoke" });
	});

	it.each([
		["neither upstream nor hostSignIn", {}],
		["both upstream and hostSignIn", { hostSignIn: HOST, upstream: UPSTREAM }],
	])("refuses %s", async (_label, proxy) => {
		await expect(moduleFor(proxy).then((compiled) => compiled.init())).rejects.toThrow(
			/exactly one of upstream and hostSignIn/,
		);
	});
});
