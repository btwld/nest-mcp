import { createHash, randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import {
	isRegisteredRedirectUri,
	McpDeviceAuthorizationError,
	McpMemoryOAuthStore,
	McpOAuthConfigError,
	McpOAuthProxy,
	McpOAuthSecretKeyring,
	McpUpstreamAdapter,
} from "../src/index.ts";
import type {
	McpDeviceAuthorizationPollResult,
	McpDeviceAuthorizationProvider,
	McpDeviceAuthorizationStart,
	McpHostAccountCheck,
	McpOAuthClient,
} from "../src/index.ts";
import { createMcpTestKeyRing } from "../src/testing/index.ts";

const ISSUER = "https://mcp.example.com";
const RESOURCE = "https://mcp.example.com/mcp";
const HOST_ISSUER = "https://securetoken.example.com/project-1";
const SIGN_IN_PAGE = "https://console.example.com/oauth/sign-in";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const GRANT_SECONDS = 100;

const FIRST_PARTY: McpOAuthClient = {
	clientId: "desktop",
	clientName: "Desktop",
	redirectUris: ["http://127.0.0.1/oauth/callback"],
	tokenEndpointAuthMethod: "none",
	loopbackOnly: true,
	source: "registered",
	firstParty: true,
	deviceAuthorization: true,
};
const THIRD_PARTY: McpOAuthClient = {
	clientId: "partner",
	clientName: "Partner",
	redirectUris: ["http://127.0.0.1/oauth/callback", "https://partner.example.com/callback"],
	tokenEndpointAuthMethod: "none",
	loopbackOnly: false,
	source: "registered",
};
/** Claims first-party and device access, but a metadata document cannot be trusted with either. */
const SELF_ASSERTED: McpOAuthClient = {
	...FIRST_PARTY,
	clientId: "self-asserted",
	source: "cimd",
};
const CLIENTS = new Map([FIRST_PARTY, THIRD_PARTY, SELF_ASSERTED].map((c) => [c.clientId, c]));

/** An in-memory host side of the device grant, as a test double. */
class FakeDevices implements McpDeviceAuthorizationProvider {
	readonly started: McpDeviceAuthorizationStart[] = [];
	readonly records = new Map<
		string,
		{
			start: McpDeviceAuthorizationStart;
			decision?: "approved" | "denied";
			accountId?: string;
			redeemed?: boolean;
		}
	>();
	next: Exclude<McpDeviceAuthorizationPollResult["status"], "approved"> | undefined;
	refuse: Error | undefined;

	async start(input: McpDeviceAuthorizationStart) {
		if (this.refuse !== undefined) throw this.refuse;
		this.started.push(input);
		const deviceCode = randomBytes(16).toString("base64url");
		this.records.set(deviceCode, { start: input });
		return {
			deviceCode,
			userCode: "WDJB-MJHT",
			verificationUri: "https://console.example.com/device",
			verificationUriComplete: "https://console.example.com/device?user_code=WDJB-MJHT",
			expiresIn: 600,
		};
	}

	approve(deviceCode: string, accountId: string): void {
		const record = this.records.get(deviceCode);
		if (record !== undefined) Object.assign(record, { decision: "approved", accountId });
	}

	async poll({
		deviceCode,
		clientId,
	}: {
		deviceCode: string;
		clientId: string;
	}): Promise<McpDeviceAuthorizationPollResult> {
		if (this.next !== undefined) return { status: this.next };
		const record = this.records.get(deviceCode);
		if (record === undefined || record.redeemed === true || record.start.clientId !== clientId) {
			return { status: "invalid" };
		}
		if (record.decision === "denied") return { status: "denied" };
		if (record.decision !== "approved") return { status: "pending" };
		record.redeemed = true;
		return {
			status: "approved",
			accountId: record.accountId ?? "",
			signedInAt: 1_700_000_000,
			scope: record.start.scope,
			resource: record.start.resource,
		};
	}
}

interface Harness {
	readonly proxy: McpOAuthProxy;
	readonly devices: FakeDevices;
	readonly checks: McpHostAccountCheck[];
	now: number;
}

function createHarness(options: { devices?: boolean } = {}): Harness {
	const state = { now: Date.parse("2026-12-14T12:00:00Z"), checks: [] as McpHostAccountCheck[] };
	const store = new McpMemoryOAuthStore({ now: () => state.now });
	const { ring } = createMcpTestKeyRing({ issuer: ISSUER });
	const devices = new FakeDevices();
	const proxy = new McpOAuthProxy({
		issuer: ISSUER,
		resources: [RESOURCE],
		scopesSupported: ["notes:read", "notes:write"],
		signingKeys: ring,
		secrets: new McpOAuthSecretKeyring(randomBytes(32)),
		stateStore: store,
		clientResolver: { resolveClient: async (id) => CLIENTS.get(id) },
		now: () => state.now,
		ttl: { grantSeconds: GRANT_SECONDS, refreshTokenSeconds: GRANT_SECONDS },
		hostSignIn: {
			issuer: HOST_ISSUER,
			subject: "verbatim",
			signInUrl: ({ transactionId }) => `${SIGN_IN_PAGE}?transaction=${transactionId}`,
			confirmAccount: async (check) => {
				state.checks.push(check);
				return true;
			},
		},
		...(options.devices === false ? {} : { deviceAuthorization: devices }),
	});
	return Object.assign(state, { proxy, devices });
}

function pkce(): { verifier: string; challenge: string } {
	const verifier = randomBytes(32).toString("base64url");
	return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

function cookieOf(response: Response): string {
	const header = response.headers.getSetCookie()[0] ?? "";
	const match = /(__Host-nest_mcp_authz_[^=;]+)=([^;]+)/.exec(header);
	return match === null ? "" : `${match[1]}=${match[2]}`;
}

function authorizeUrl(clientId: string, redirectUri: string, challenge: string): string {
	const url = new URL(`${ISSUER}/oauth/authorize`);
	for (const [key, value] of Object.entries({
		client_id: clientId,
		redirect_uri: redirectUri,
		response_type: "code",
		code_challenge: challenge,
		code_challenge_method: "S256",
		resource: RESOURCE,
		scope: "notes:read",
		state: "client-state",
	})) {
		url.searchParams.set(key, value);
	}
	return url.href;
}

function tokenRequest(harness: Harness, fields: Record<string, string>): Promise<Response> {
	return harness.proxy.token(
		new Request(`${ISSUER}/oauth/token`, { method: "POST" }),
		new URLSearchParams(fields),
	);
}

interface Tokens {
	readonly access_token: string;
	readonly refresh_token: string;
	readonly expires_in: number;
}

/** A first-party sign-in with no consent screen: authorize, host sign-in, callback, exchange. */
async function signInFirstParty(harness: Harness, redirectUri: string, client = FIRST_PARTY) {
	const keys = pkce();
	const started = await harness.proxy.authorize(
		new Request(authorizeUrl(client.clientId, redirectUri, keys.challenge)),
	);
	expect(started.status).toBe(302);
	const page = new URL(started.headers.get("location") ?? "");
	const { redirectTo } = await harness.proxy.completeHostSignIn({
		transactionId: page.searchParams.get("transaction") ?? "",
		accountId: "uid-123",
		signedInAt: Math.floor(harness.now / 1_000),
	});
	const back = await harness.proxy.handleCallback(
		new Request(redirectTo, { headers: { cookie: cookieOf(started) } }),
	);
	const code = new URL(back.headers.get("location") ?? "").searchParams.get("code") ?? "";
	const exchanged = await tokenRequest(harness, {
		grant_type: "authorization_code",
		code,
		redirect_uri: redirectUri,
		code_verifier: keys.verifier,
		client_id: client.clientId,
	});
	expect(exchanged.status).toBe(200);
	const tokens: Tokens = await exchanged.json();
	return { started, page, tokens };
}

describe("isRegisteredRedirectUri (RFC 8252 §7.3)", () => {
	const registered = ["http://127.0.0.1/oauth/callback", "https://app.example.com/callback"];

	it("accepts any port on a registered loopback redirect", () => {
		expect(isRegisteredRedirectUri(registered, "http://127.0.0.1:53219/oauth/callback")).toBe(true);
		expect(isRegisteredRedirectUri(registered, "http://127.0.0.1/oauth/callback")).toBe(true);
		expect(isRegisteredRedirectUri(["http://[::1]:8080/cb"], "http://[::1]:9/cb")).toBe(true);
	});

	it("still matches the path, query and loopback host exactly", () => {
		expect(isRegisteredRedirectUri(registered, "http://127.0.0.1:53219/other")).toBe(false);
		expect(isRegisteredRedirectUri(registered, "http://localhost:53219/oauth/callback")).toBe(
			false,
		);
		expect(isRegisteredRedirectUri(registered, "http://127.0.0.1:1/oauth/callback?x=1")).toBe(
			false,
		);
		expect(isRegisteredRedirectUri(registered, "http://127.0.0.1:1/oauth/callback#f")).toBe(false);
		expect(isRegisteredRedirectUri(registered, "http://u@127.0.0.1:1/oauth/callback")).toBe(false);
	});

	it("matches localhost exactly, never on another port (RFC 8252 §8.3)", () => {
		const local = ["http://localhost:8080/cb", "http://localhost/cb"];
		expect(isRegisteredRedirectUri(local, "http://localhost:8080/cb")).toBe(true);
		expect(isRegisteredRedirectUri(local, "http://localhost/cb")).toBe(true);
		expect(isRegisteredRedirectUri(local, "http://localhost:9090/cb")).toBe(false);
		expect(isRegisteredRedirectUri(local, "http://localhost:1/cb")).toBe(false);
		// Nor does a loopback IP stand in for a registered localhost, or the reverse.
		expect(isRegisteredRedirectUri(local, "http://127.0.0.1:8080/cb")).toBe(false);
		expect(isRegisteredRedirectUri(["http://127.0.0.1/cb"], "http://localhost/cb")).toBe(false);
	});

	it("never relaxes the port of a non-loopback redirect", () => {
		expect(isRegisteredRedirectUri(registered, "https://app.example.com:8443/callback")).toBe(
			false,
		);
		expect(isRegisteredRedirectUri(["https://127.0.0.1/cb"], "https://127.0.0.1:8443/cb")).toBe(
			false,
		);
		expect(isRegisteredRedirectUri(["http://10.0.0.1/cb"], "http://10.0.0.1:81/cb")).toBe(false);
	});
});

describe("McpOAuthProxy first-party clients", () => {
	let harness: Harness;
	beforeEach(() => {
		harness = createHarness();
	});

	it("skips the consent screen and binds the callback to the browser's session cookie", async () => {
		const redirectUri = "http://127.0.0.1:53219/oauth/callback";
		const { started, page, tokens } = await signInFirstParty(harness, redirectUri);
		expect(`${page.origin}${page.pathname}`).toBe(SIGN_IN_PAGE);
		expect(cookieOf(started)).not.toBe("");
		const claims = JSON.parse(
			Buffer.from(tokens.access_token.split(".")[1] ?? "", "base64url").toString("utf8"),
		);
		expect(claims).toMatchObject({ sub: "uid-123", client_id: "desktop", aud: RESOURCE });
	});

	it("describes a host sign-in transaction, marking first-party ones", async () => {
		const first = await harness.proxy.authorize(
			new Request(authorizeUrl("desktop", "http://127.0.0.1:1/oauth/callback", pkce().challenge)),
		);
		const firstTx =
			new URL(first.headers.get("location") ?? "").searchParams.get("transaction") ?? "";
		expect(await harness.proxy.describeHostSignIn(firstTx)).toMatchObject({
			clientId: "desktop",
			firstParty: true,
			resource: RESOURCE,
			expiresIn: expect.any(Number),
		});

		const third = await harness.proxy.authorize(
			new Request(
				authorizeUrl("partner", "https://partner.example.com/callback", pkce().challenge),
			),
		);
		const thirdTx = /name="tx" value="([^"]+)"/.exec(await third.text())?.[1] ?? "";
		expect(await harness.proxy.describeHostSignIn(thirdTx)).toMatchObject({
			clientId: "partner",
			firstParty: false,
		});

		expect(await harness.proxy.describeHostSignIn("unknown")).toBeUndefined();
		expect(await harness.proxy.describeHostSignIn("")).toBeUndefined();
		harness.now += 3_600_000;
		expect(await harness.proxy.describeHostSignIn(firstTx)).toBeUndefined();
	});

	it("refuses the callback without the transaction's session cookie", async () => {
		const keys = pkce();
		const started = await harness.proxy.authorize(
			new Request(authorizeUrl("desktop", "http://127.0.0.1:1/oauth/callback", keys.challenge)),
		);
		const page = new URL(started.headers.get("location") ?? "");
		const { redirectTo } = await harness.proxy.completeHostSignIn({
			transactionId: page.searchParams.get("transaction") ?? "",
			accountId: "uid-123",
		});
		const back = await harness.proxy.handleCallback(new Request(redirectTo));
		expect(back.status).toBe(403);
	});

	it("shows the consent screen to third-party clients and to self-asserted metadata documents", async () => {
		for (const clientId of ["partner", "self-asserted"]) {
			const shown = await harness.proxy.authorize(
				new Request(
					authorizeUrl(clientId, "http://127.0.0.1:4000/oauth/callback", pkce().challenge),
				),
			);
			expect(shown.status).toBe(200);
			expect(shown.headers.get("content-type")).toContain("text/html");
		}
	});

	it("slides a first-party grant on every refresh", async () => {
		const { tokens } = await signInFirstParty(harness, "http://127.0.0.1:1/oauth/callback");
		let refreshToken = tokens.refresh_token;
		// Three refreshes 80 seconds apart outlast the 100-second grant twice over.
		for (let step = 0; step < 3; step += 1) {
			harness.now += 80_000;
			const refreshed = await tokenRequest(harness, {
				grant_type: "refresh_token",
				refresh_token: refreshToken,
				client_id: "desktop",
			});
			expect(refreshed.status).toBe(200);
			const body: Tokens = await refreshed.json();
			refreshToken = body.refresh_token;
		}
		// Idle for longer than the grant: the session ends.
		harness.now += (GRANT_SECONDS + 1) * 1_000;
		const idle = await tokenRequest(harness, {
			grant_type: "refresh_token",
			refresh_token: refreshToken,
			client_id: "desktop",
		});
		expect(idle.status).toBe(400);
	});

	it("keeps a third-party grant to its lifetime from consent", async () => {
		const keys = pkce();
		const redirectUri = "https://partner.example.com/callback";
		const shown = await harness.proxy.authorize(
			new Request(authorizeUrl("partner", redirectUri, keys.challenge)),
		);
		const html = await shown.text();
		const tx = /name="tx" value="([^"]+)"/.exec(html)?.[1] ?? "";
		const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";
		await harness.proxy.handleConsent(
			new Request(`${ISSUER}/oauth/authorize/consent`, {
				method: "POST",
				headers: { origin: ISSUER, cookie: cookieOf(shown) },
			}),
			new URLSearchParams({ tx, csrf, action: "approve" }),
		);
		const { redirectTo } = await harness.proxy.completeHostSignIn({
			transactionId: tx,
			accountId: "uid-123",
		});
		const back = await harness.proxy.handleCallback(
			new Request(redirectTo, { headers: { cookie: cookieOf(shown) } }),
		);
		const code = new URL(back.headers.get("location") ?? "").searchParams.get("code") ?? "";
		const first: Tokens = await (
			await tokenRequest(harness, {
				grant_type: "authorization_code",
				code,
				redirect_uri: redirectUri,
				code_verifier: keys.verifier,
				client_id: "partner",
			})
		).json();
		harness.now += 80_000;
		const second = await tokenRequest(harness, {
			grant_type: "refresh_token",
			refresh_token: first.refresh_token,
			client_id: "partner",
		});
		const body: Tokens = await second.json();
		// The access token is cut to what is left of the grant, and then nothing is.
		expect(body.expires_in).toBe(20);
		harness.now += 30_000;
		const third = await tokenRequest(harness, {
			grant_type: "refresh_token",
			refresh_token: body.refresh_token,
			client_id: "partner",
		});
		expect(third.status).toBe(400);
	});
});

describe("McpOAuthProxy device authorization grant", () => {
	let harness: Harness;
	beforeEach(() => {
		harness = createHarness();
	});

	function start(fields: Record<string, string>): Promise<Response> {
		return harness.proxy.deviceAuthorization(
			new Request(`${ISSUER}/oauth/device_authorization`, { method: "POST" }),
			new URLSearchParams(fields),
		);
	}

	function poll(deviceCode: string, clientId = "desktop"): Promise<Response> {
		return tokenRequest(harness, {
			grant_type: DEVICE_GRANT,
			device_code: deviceCode,
			client_id: clientId,
		});
	}

	it("advertises the endpoint and the grant type", () => {
		const metadata = harness.proxy.authorizationServerMetadata as Record<string, unknown>;
		expect(metadata["device_authorization_endpoint"]).toBe(`${ISSUER}/oauth/device_authorization`);
		expect(metadata["grant_types_supported"]).toContain(DEVICE_GRANT);
		const without = createHarness({ devices: false }).proxy.authorizationServerMetadata as Record<
			string,
			unknown
		>;
		expect(without["device_authorization_endpoint"]).toBeUndefined();
		expect(without["grant_types_supported"]).not.toContain(DEVICE_GRANT);
	});

	it("issues codes, answers pending, then tokens once approved, exactly once", async () => {
		const started = await start({
			client_id: "desktop",
			resource: RESOURCE,
			scope: "notes:read",
			device_name: "Build box",
		});
		expect(started.status).toBe(200);
		const body = await started.json();
		expect(body).toMatchObject({
			user_code: "WDJB-MJHT",
			verification_uri: "https://console.example.com/device",
			verification_uri_complete: "https://console.example.com/device?user_code=WDJB-MJHT",
			expires_in: 600,
			interval: 5,
		});
		expect(harness.devices.started[0]?.parameters.get("device_name")).toBe("Build box");
		expect(harness.devices.started[0]).toMatchObject({
			clientId: "desktop",
			clientName: "Desktop",
			scope: ["notes:read"],
			resource: RESOURCE,
		});

		const pending = await poll(body.device_code);
		expect(pending.status).toBe(400);
		expect(await pending.json()).toMatchObject({ error: "authorization_pending" });

		harness.devices.approve(body.device_code, "uid-123");
		const issued = await poll(body.device_code);
		expect(issued.status).toBe(200);
		const tokens: Tokens & { scope: string } = await issued.json();
		expect(tokens.scope).toBe("notes:read");
		const claims = JSON.parse(
			Buffer.from(tokens.access_token.split(".")[1] ?? "", "base64url").toString("utf8"),
		);
		expect(claims).toMatchObject({ sub: "uid-123", client_id: "desktop", aud: RESOURCE });
		expect((await harness.proxy.verifier.verifyAccessToken(tokens.access_token)).clientId).toBe(
			"desktop",
		);

		const again = await poll(body.device_code);
		expect(await again.json()).toMatchObject({ error: "invalid_grant" });

		// The grant records the account, so refreshes re-check it like a host sign-in's.
		const refreshed = await tokenRequest(harness, {
			grant_type: "refresh_token",
			refresh_token: tokens.refresh_token,
			client_id: "desktop",
		});
		expect(refreshed.status).toBe(200);
		expect(harness.checks[0]).toMatchObject({ accountId: "uid-123", signedInAt: 1_700_000_000 });
		const grants = await harness.proxy.listGrants("uid-123");
		expect(grants.map((grant) => grant.clientName)).toEqual(["Desktop"]);
	});

	it("maps the host's answers to RFC 8628 errors", async () => {
		const cases = [
			["slow_down", "slow_down"],
			["denied", "access_denied"],
			["expired", "expired_token"],
			["invalid", "invalid_grant"],
		] as const;
		for (const [status, error] of cases) {
			harness.devices.next = status;
			const answer = await poll("any");
			expect(answer.status).toBe(400);
			expect(await answer.json()).toMatchObject({ error });
		}
	});

	it("refuses clients that are not allowed the grant", async () => {
		for (const clientId of ["partner", "self-asserted"]) {
			const refused = await start({ client_id: clientId, resource: RESOURCE });
			expect(await refused.json()).toMatchObject({ error: "unauthorized_client" });
			const polled = await poll("any", clientId);
			expect(await polled.json()).toMatchObject({ error: "unauthorized_client" });
		}
		const unknown = await start({ client_id: "nobody", resource: RESOURCE });
		expect(unknown.status).toBe(401);
		expect(harness.devices.started).toHaveLength(0);
	});

	it("validates the resource and scopes before the host sees the request", async () => {
		const noResource = await start({ client_id: "desktop" });
		expect(await noResource.json()).toMatchObject({ error: "invalid_target" });
		const otherResource = await start({
			client_id: "desktop",
			resource: "https://other.example.com/mcp",
		});
		expect(await otherResource.json()).toMatchObject({ error: "invalid_target" });
		const badScope = await start({ client_id: "desktop", resource: RESOURCE, scope: "admin" });
		expect(await badScope.json()).toMatchObject({ error: "invalid_scope" });
		expect(harness.devices.started).toHaveLength(0);
	});

	it("answers a host refusal as temporarily_unavailable, with Retry-After when given", async () => {
		harness.devices.refuse = new McpDeviceAuthorizationError(
			"TEMPORARILY_UNAVAILABLE",
			"Too many sign-ins.",
			{
				retryAfterSeconds: 42.5,
			},
		);
		const limited = await start({ client_id: "desktop", resource: RESOURCE });
		expect(limited.status).toBe(429);
		expect(limited.headers.get("retry-after")).toBe("43");
		expect(await limited.json()).toMatchObject({ error: "temporarily_unavailable" });

		harness.devices.refuse = new Error("store down");
		const failed = await start({ client_id: "desktop", resource: RESOURCE });
		expect(failed.status).toBe(503);
	});

	it("is off unless configured, and requires host sign-in", async () => {
		const off = createHarness({ devices: false });
		const started = await off.proxy.deviceAuthorization(
			new Request(`${ISSUER}/oauth/device_authorization`, { method: "POST" }),
			new URLSearchParams({ client_id: "desktop", resource: RESOURCE }),
		);
		expect(started.status).toBe(404);
		const polled = await tokenRequest(off, {
			grant_type: DEVICE_GRANT,
			device_code: "x",
			client_id: "desktop",
		});
		expect(await polled.json()).toMatchObject({ error: "unsupported_grant_type" });

		const { ring } = createMcpTestKeyRing({ issuer: ISSUER });
		expect(
			() =>
				new McpOAuthProxy({
					issuer: ISSUER,
					resources: [RESOURCE],
					signingKeys: ring,
					secrets: new McpOAuthSecretKeyring(randomBytes(32)),
					stateStore: new McpMemoryOAuthStore(),
					upstream: new McpUpstreamAdapter({
						upstream: { issuer: "https://idp.example.com", clientId: "proxy", scopes: ["openid"] },
					}),
					deviceAuthorization: new FakeDevices(),
				}),
		).toThrow(McpOAuthConfigError);
	});
});
