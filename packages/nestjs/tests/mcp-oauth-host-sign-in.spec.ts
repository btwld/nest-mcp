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
import type {
	McpNestOAuthProxyOptions,
	McpOAuthDeviceAuthorizationProvider,
	McpOAuthHostSignInProvider,
} from "../src/index.ts";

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
	deviceAuthorization: true,
};

const SIGNING = Symbol("SIGNING");
const SECRET = Symbol("SECRET");
const HOST = Symbol("HOST");
const STORE = Symbol("STORE");
const CLIENTS = Symbol("CLIENTS");
const UPSTREAM = Symbol("UPSTREAM");
const DEVICES = Symbol("DEVICES");

/** The host's device sign-ins: one authorization, approved for account-7 as soon as it starts. */
const devices: McpOAuthDeviceAuthorizationProvider & { redeemed: boolean } = {
	redeemed: false,
	start: async ({ scope, resource }) => {
		devices.redeemed = false;
		Object.assign(devices, { scope, resource });
		return {
			deviceCode: "device-code-1",
			userCode: "BCDF-GHJK",
			verificationUri: "https://console.example.com/device",
			expiresIn: 600,
		};
	},
	poll: async ({ deviceCode }) => {
		if (deviceCode !== "device-code-1" || devices.redeemed) return { status: "invalid" };
		devices.redeemed = true;
		return {
			status: "approved",
			accountId: "account-7",
			scope: ["mcp:invoke"],
			resource: RESOURCE,
		};
	},
};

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
						{ provide: DEVICES, useValue: devices },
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

interface IssuedTokens {
	readonly access_token: string;
	readonly refresh_token: string;
}

/** Authorize, consent, host sign-in through McpOAuthService, callback and code exchange. */
async function authorizeThroughHost(
	application: INestApplication,
	baseUrl: string,
	accountId = "account-7",
): Promise<IssuedTokens> {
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

	// The host's sign-in page can see who is asking: a third-party client, consented above.
	expect(
		await application.get(McpOAuthService).describeHostSignIn("host-server", tx),
	).toMatchObject({
		firstParty: false,
	});
	expect(
		await application.get(McpOAuthService).describeHostSignIn("host-server", "unknown"),
	).toBeUndefined();

	// The host's sign-in endpoint authenticated the user, then:
	const { redirectTo } = await application
		.get(McpOAuthService)
		.completeHostSignIn("host-server", { transactionId: tx, accountId });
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
	const body: IssuedTokens = await tokens.json();
	return body;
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
		const body = await authorizeThroughHost(application, baseUrl);
		const payload: unknown = JSON.parse(
			Buffer.from(body.access_token.split(".")[1] ?? "", "base64url").toString("utf8"),
		);
		const claims = payload;
		expect(claims).toMatchObject({ sub: "account-7", aud: RESOURCE, scope: "mcp:invoke" });
	});

	it("lists and revokes grants through McpOAuthService and POST /oauth/revoke", async () => {
		application = (await moduleFor({ hostSignIn: HOST })).createNestApplication(
			new ExpressAdapter(),
		);
		await application.listen(0, "127.0.0.1");
		const baseUrl = await application.getUrl();
		const oauth = application.get(McpOAuthService);

		const metadata: Record<string, unknown> = await (
			await fetch(`${baseUrl}/.well-known/oauth-authorization-server`)
		).json();
		expect(metadata["revocation_endpoint"]).toBe("http://127.0.0.1/oauth/revoke");

		const first = await authorizeThroughHost(application, baseUrl);
		const second = await authorizeThroughHost(application, baseUrl);
		const grants = await oauth.listGrants("host-server", "account-7");
		expect(grants).toHaveLength(2);
		expect(grants[0]).toMatchObject({
			clientId: CLIENT_ID,
			clientName: "Host Sign-in App",
			subject: "account-7",
			scope: ["mcp:invoke"],
		});
		expect(await oauth.listGrants("host-server", "someone-else")).toEqual([]);

		const revoked = await fetch(`${baseUrl}/oauth/revoke`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ token: first.refresh_token, client_id: CLIENT_ID }).toString(),
		});
		expect(revoked.status).toBe(200);
		const remaining = await oauth.listGrants("host-server", "account-7");
		expect(remaining).toHaveLength(1);

		const grantId = remaining[0]?.grantId ?? "";
		expect(await oauth.revokeGrant("host-server", grantId, { subject: "someone-else" })).toBe(
			false,
		);
		expect(await oauth.revokeGrant("host-server", grantId, { subject: "account-7" })).toBe(true);
		expect(await oauth.listGrants("host-server", "account-7")).toEqual([]);
		const refused = await fetch(`${baseUrl}/oauth/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				refresh_token: second.refresh_token,
				client_id: CLIENT_ID,
			}).toString(),
		});
		expect(refused.status).toBe(400);
		await expect(oauth.listGrants("missing-server", "account-7")).rejects.toThrow(
			/no oauth.proxy configured/,
		);
	});

	it("serves the device authorization grant and verifies the proxy's tokens for the host", async () => {
		application = (
			await moduleFor({ hostSignIn: HOST, deviceAuthorization: DEVICES })
		).createNestApplication(new ExpressAdapter());
		await application.listen(0, "127.0.0.1");
		const baseUrl = await application.getUrl();
		const oauth = application.get(McpOAuthService);

		const metadata: Record<string, unknown> = await (
			await fetch(`${baseUrl}/.well-known/oauth-authorization-server`)
		).json();
		expect(metadata["device_authorization_endpoint"]).toBe(
			"http://127.0.0.1/oauth/device_authorization",
		);
		const started = await fetch(`${baseUrl}/oauth/device_authorization`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				client_id: CLIENT_ID,
				resource: RESOURCE,
				scope: "mcp:invoke",
			}).toString(),
		});
		expect(started.status).toBe(200);
		expect(await started.json()).toMatchObject({ user_code: "BCDF-GHJK", interval: 5 });

		const tokens = await fetch(`${baseUrl}/oauth/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "urn:ietf:params:oauth:grant-type:device_code",
				device_code: "device-code-1",
				client_id: CLIENT_ID,
			}).toString(),
		});
		expect(tokens.status).toBe(200);
		const body: IssuedTokens = await tokens.json();
		const info = await oauth.verifyAccessToken("host-server", body.access_token);
		expect(info).toMatchObject({ clientId: CLIENT_ID, scopes: ["mcp:invoke"] });
		await expect(oauth.verifyAccessToken("host-server", "not-a-token")).rejects.toThrow();
	});

	it("refuses deviceAuthorization without hostSignIn", async () => {
		await expect(
			moduleFor({ upstream: UPSTREAM, deviceAuthorization: DEVICES }).then((compiled) =>
				compiled.init(),
			),
		).rejects.toThrow(/deviceAuthorization requires hostSignIn/);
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
