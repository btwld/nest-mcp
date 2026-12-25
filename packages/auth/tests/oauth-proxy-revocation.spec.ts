import { createHash, randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import {
	createMcpOAuthRouter,
	hashClientSecret,
	McpMemoryOAuthStore,
	McpOAuthConfigError,
	McpOAuthGrantReader,
	McpOAuthProxy,
	McpOAuthSecretKeyring,
} from "../src/index.ts";
import type { McpOAuthClient, McpOAuthStore } from "../src/index.ts";
import { createMcpTestKeyRing } from "../src/testing/index.ts";

const ISSUER = "https://mcp.example.com";
const RESOURCE = "https://mcp.example.com/mcp";
const REDIRECT_URI = "https://app.example.com/callback";
const CONFIDENTIAL_SECRET = "confidential-secret-value";

const CLIENTS: Record<string, McpOAuthClient> = {
	"client-1": {
		clientId: "client-1",
		clientName: "Example App",
		redirectUris: [REDIRECT_URI],
		tokenEndpointAuthMethod: "none",
		loopbackOnly: false,
		source: "registered",
	},
	"client-2": {
		clientId: "client-2",
		clientName: "Other App",
		redirectUris: [REDIRECT_URI],
		tokenEndpointAuthMethod: "none",
		loopbackOnly: false,
		source: "registered",
	},
	"client-secret": {
		clientId: "client-secret",
		clientName: "Confidential App",
		redirectUris: [REDIRECT_URI],
		tokenEndpointAuthMethod: "client_secret_post",
		clientSecretHash: hashClientSecret(CONFIDENTIAL_SECRET),
		loopbackOnly: false,
		source: "registered",
	},
};

interface Harness {
	readonly proxy: McpOAuthProxy;
	now: number;
}

function createHarness(store?: (now: () => number) => McpOAuthStore): Harness {
	const state = { now: Date.parse("2026-12-04T12:00:00Z") };
	const clock = (): number => state.now;
	const { ring } = createMcpTestKeyRing({ issuer: ISSUER });
	const proxy = new McpOAuthProxy({
		issuer: ISSUER,
		resources: [RESOURCE],
		scopesSupported: ["notes:read", "notes:write"],
		signingKeys: ring,
		secrets: new McpOAuthSecretKeyring(randomBytes(32)),
		stateStore: store?.(clock) ?? new McpMemoryOAuthStore({ now: clock }),
		clientResolver: { resolveClient: async (id) => CLIENTS[id] },
		now: clock,
		ttl: { accessTokenSeconds: 900, grantSeconds: 86_400 },
		hostSignIn: {
			issuer: "https://accounts.example.com",
			subject: "verbatim",
			signInUrl: ({ transactionId }) =>
				`https://console.example.com/sign-in?transaction=${transactionId}`,
		},
	});
	return Object.assign(state, { proxy });
}

interface Tokens {
	readonly access_token: string;
	readonly refresh_token: string;
}

/** The whole flow for one client and account: authorize, consent, sign-in, callback, exchange. */
async function signIn(
	harness: Harness,
	accountId: string,
	clientId = "client-1",
	scope = "notes:read",
): Promise<Tokens> {
	const verifier = randomBytes(32).toString("base64url");
	const url = new URL(`${ISSUER}/oauth/authorize`);
	for (const [key, value] of Object.entries({
		client_id: clientId,
		redirect_uri: REDIRECT_URI,
		response_type: "code",
		code_challenge: createHash("sha256").update(verifier).digest("base64url"),
		code_challenge_method: "S256",
		resource: RESOURCE,
		scope,
	})) {
		url.searchParams.set(key, value);
	}
	const page = await harness.proxy.authorize(new Request(url.href));
	const html = await page.text();
	const cookieMatch = /(__Host-nest_mcp_authz_[^=;]+)=([^;]+)/.exec(
		page.headers.getSetCookie()[0] ?? "",
	);
	const cookie = cookieMatch === null ? "" : `${cookieMatch[1]}=${cookieMatch[2]}`;
	const tx = /name="tx" value="([^"]+)"/.exec(html)?.[1] ?? "";
	const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "";
	await harness.proxy.handleConsent(
		new Request(`${ISSUER}/oauth/authorize/consent`, {
			method: "POST",
			headers: { origin: ISSUER, cookie },
		}),
		new URLSearchParams({ tx, csrf, action: "approve" }),
	);
	const { redirectTo } = await harness.proxy.completeHostSignIn({ transactionId: tx, accountId });
	const back = await harness.proxy.handleCallback(new Request(redirectTo, { headers: { cookie } }));
	const code = new URL(back.headers.get("location") ?? "").searchParams.get("code") ?? "";
	const exchanged = await harness.proxy.token(
		new Request(`${ISSUER}/oauth/token`, { method: "POST" }),
		new URLSearchParams({
			grant_type: "authorization_code",
			code,
			redirect_uri: REDIRECT_URI,
			code_verifier: verifier,
			client_id: clientId,
			...(clientId === "client-secret" ? { client_secret: CONFIDENTIAL_SECRET } : {}),
		}),
	);
	expect(exchanged.status).toBe(200);
	const tokens: Tokens = await exchanged.json();
	return tokens;
}

function refresh(harness: Harness, refreshToken: string, clientId = "client-1"): Promise<Response> {
	return harness.proxy.token(
		new Request(`${ISSUER}/oauth/token`, { method: "POST" }),
		new URLSearchParams({
			grant_type: "refresh_token",
			refresh_token: refreshToken,
			client_id: clientId,
		}),
	);
}

function revoke(harness: Harness, fields: Record<string, string>): Promise<Response> {
	return harness.proxy.revoke(
		new Request(`${ISSUER}/oauth/revoke`, { method: "POST" }),
		new URLSearchParams(fields),
	);
}

async function isAccepted(harness: Harness, accessToken: string): Promise<boolean> {
	try {
		await harness.proxy.verifier.verifyAccessToken(accessToken);
		return true;
	} catch {
		return false;
	}
}

describe("McpOAuthProxy token revocation (RFC 7009)", () => {
	let harness: Harness;
	beforeEach(() => {
		harness = createHarness();
	});

	it("advertises the revocation endpoint", () => {
		expect(harness.proxy.authorizationServerMetadata).toMatchObject({
			revocation_endpoint: `${ISSUER}/oauth/revoke`,
			revocation_endpoint_auth_methods_supported: [
				"none",
				"client_secret_basic",
				"client_secret_post",
			],
		});
	});

	it("ends the grant when its refresh token is revoked", async () => {
		const tokens = await signIn(harness, "user-1");
		const response = await revoke(harness, {
			token: tokens.refresh_token,
			token_type_hint: "refresh_token",
			client_id: "client-1",
		});
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("");
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(await isAccepted(harness, tokens.access_token)).toBe(false);
		const refused = await refresh(harness, tokens.refresh_token);
		expect(refused.status).toBe(400);
		expect(await refused.json()).toMatchObject({ error: "invalid_grant" });
		expect(await harness.proxy.listGrants("user-1")).toEqual([]);
	});

	it("ends the grant when one of its access tokens is revoked", async () => {
		const tokens = await signIn(harness, "user-1");
		const response = await revoke(harness, { token: tokens.access_token, client_id: "client-1" });
		expect(response.status).toBe(200);
		expect(await isAccepted(harness, tokens.access_token)).toBe(false);
		expect((await refresh(harness, tokens.refresh_token)).status).toBe(400);
	});

	it("answers 200 for unknown, malformed and already-revoked tokens", async () => {
		const tokens = await signIn(harness, "user-1");
		for (const token of ["not-a-token", "a.b.c", tokens.refresh_token, tokens.refresh_token]) {
			expect((await revoke(harness, { token, client_id: "client-1" })).status).toBe(200);
		}
		expect(
			(await revoke(harness, { token: tokens.access_token, client_id: "client-1" })).status,
		).toBe(200);
	});

	it("refuses a token issued to another client and leaves its grant alone", async () => {
		const tokens = await signIn(harness, "user-1");
		for (const token of [tokens.refresh_token, tokens.access_token]) {
			const response = await revoke(harness, { token, client_id: "client-2" });
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({ error: "unauthorized_client" });
		}
		expect(await isAccepted(harness, tokens.access_token)).toBe(true);
		expect((await refresh(harness, tokens.refresh_token)).status).toBe(200);
	});

	it("validates the request and authenticates confidential clients", async () => {
		const missingClient = await revoke(harness, { token: "x" });
		expect(missingClient.status).toBe(400);
		expect(await missingClient.json()).toMatchObject({ error: "invalid_client" });
		const missingToken = await revoke(harness, { client_id: "client-1" });
		expect(missingToken.status).toBe(400);
		expect(await missingToken.json()).toMatchObject({ error: "invalid_request" });
		const unknownClient = await revoke(harness, { token: "x", client_id: "nobody" });
		expect(unknownClient.status).toBe(401);
		expect(await unknownClient.json()).toMatchObject({ error: "invalid_client" });

		const tokens = await signIn(harness, "user-1", "client-secret");
		const unauthenticated = await revoke(harness, {
			token: tokens.refresh_token,
			client_id: "client-secret",
		});
		expect(unauthenticated.status).toBe(401);
		expect((await refresh(harness, tokens.refresh_token, "client-secret")).status).toBe(401);
		const authenticated = await revoke(harness, {
			token: tokens.access_token,
			client_id: "client-secret",
			client_secret: CONFIDENTIAL_SECRET,
		});
		expect(authenticated.status).toBe(200);
		expect(await isAccepted(harness, tokens.access_token)).toBe(false);
	});

	it("answers temporarily_unavailable, not success, when the store fails the revocation lookup", async () => {
		let failDenyLookups = false;
		harness = createHarness((now) => {
			const inner = new McpMemoryOAuthStore({ now });
			return {
				get: async (key) => {
					if (failDenyLookups && key.includes(":jti-deny:")) throw new Error("store down");
					return inner.get(key);
				},
				set: async (key, value, options) => inner.set(key, value, options),
				setIfAbsent: async (key, value, options) => inner.setIfAbsent(key, value, options),
				take: async (key) => inner.take(key),
				delete: async (key) => inner.delete(key),
			};
		});
		const tokens = await signIn(harness, "user-1");
		failDenyLookups = true;
		const failed = await revoke(harness, { token: tokens.access_token, client_id: "client-1" });
		expect(failed.status).toBe(503);
		expect(await failed.json()).toMatchObject({ error: "temporarily_unavailable" });
		// Nothing was revoked; once the store recovers the client retries and it takes effect.
		failDenyLookups = false;
		expect(await isAccepted(harness, tokens.access_token)).toBe(true);
		expect(
			(await revoke(harness, { token: tokens.access_token, client_id: "client-1" })).status,
		).toBe(200);
		expect(await isAccepted(harness, tokens.access_token)).toBe(false);
	});

	it("caps access tokens at their grant's expiry, and revokes one whose grant is already gone", async () => {
		const tokens = await signIn(harness, "user-1");
		const [grant] = await harness.proxy.listGrants("user-1");
		const grantExpiry = grant?.expiresAt ?? 0;
		// A refresh 100 seconds before the grant ends gets a 100-second token, not a full one.
		harness.now = grantExpiry - 100_000;
		const refreshed = await refresh(harness, tokens.refresh_token);
		expect(refreshed.status).toBe(200);
		const late: Tokens & { expires_in: number } = await refreshed.json();
		expect(late.expires_in).toBe(100);
		const claims: unknown = JSON.parse(
			Buffer.from(late.access_token.split(".")[1] ?? "", "base64url").toString("utf8"),
		);
		expect(claims).toMatchObject({ exp: grantExpiry / 1_000 });

		// Just past the grant's expiry the record is gone, but the token still verifies within
		// the verifier's clock skew. Revoking it must deny it, not report a no-op as success.
		harness.now = grantExpiry + 10_000;
		expect(await harness.proxy.listGrants("user-1")).toEqual([]);
		expect(await isAccepted(harness, late.access_token)).toBe(true);
		const response = await revoke(harness, { token: late.access_token, client_id: "client-1" });
		expect(response.status).toBe(200);
		expect(await isAccepted(harness, late.access_token)).toBe(false);
		// And the grant cannot be refreshed back to life.
		expect((await refresh(harness, late.refresh_token)).status).toBe(400);
	});

	it("is served by the router at POST /oauth/revoke", async () => {
		const tokens = await signIn(harness, "user-1");
		const router = createMcpOAuthRouter({ proxy: harness.proxy });
		const wrongMethod = await router(new Request(`${ISSUER}/oauth/revoke`));
		expect(wrongMethod?.status).toBe(405);
		const response = await router(
			new Request(`${ISSUER}/oauth/revoke`, {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({ token: tokens.refresh_token, client_id: "client-1" }),
			}),
		);
		expect(response?.status).toBe(200);
		expect(await isAccepted(harness, tokens.access_token)).toBe(false);
	});
});

describe("McpOAuthProxy grant listing and revocation by subject", () => {
	let harness: Harness;
	beforeEach(() => {
		harness = createHarness();
	});

	it("lists the same grants through a reader that has only the issuer and a readable store", async () => {
		const store = new McpMemoryOAuthStore({ now: () => harness.now });
		harness = createHarness(() => store);
		await signIn(harness, "user-1", "client-1", "notes:read");
		const tokens = await signIn(harness, "user-1", "client-2", "notes:read notes:write");
		await signIn(harness, "user-2");
		const reader = new McpOAuthGrantReader({
			issuer: ISSUER,
			tokenStore: {
				get: (key) => store.get(key),
				listByIndex: (index) => store.listByIndex(index),
			},
			now: () => harness.now,
		});
		expect(await reader.listGrants("user-1")).toHaveLength(2);
		expect(await reader.listGrants("user-1")).toEqual(await harness.proxy.listGrants("user-1"));

		await revoke(harness, { token: tokens.refresh_token, client_id: "client-2" });
		expect((await reader.listGrants("user-1")).map((grant) => grant.clientId)).toEqual([
			"client-1",
		]);
		harness.now += 86_400_001;
		expect(await reader.listGrants("user-1")).toEqual([]);
	});

	it("reads only the grants of its own issuer", async () => {
		const store = new McpMemoryOAuthStore({ now: () => harness.now });
		harness = createHarness(() => store);
		await signIn(harness, "user-1");
		const options = { tokenStore: store, now: () => harness.now };
		const other = new McpOAuthGrantReader({ issuer: "https://other.example.com", ...options });
		expect(await other.listGrants("user-1")).toEqual([]);
		// The proxy drops a trailing slash from its issuer, and so does the reader.
		const slashed = new McpOAuthGrantReader({ issuer: `${ISSUER}/`, ...options });
		expect(await slashed.listGrants("user-1")).toHaveLength(1);
	});

	it("lists a subject's live grants, newest first, without token material", async () => {
		const first = await signIn(harness, "user-1", "client-1", "notes:read");
		harness.now += 60_000;
		await signIn(harness, "user-1", "client-2", "notes:read notes:write");
		await signIn(harness, "user-2");

		const grants = await harness.proxy.listGrants("user-1");
		expect(grants).toHaveLength(2);
		expect(grants[0]).toEqual({
			grantId: expect.any(String),
			clientId: "client-2",
			clientName: "Other App",
			subject: "user-1",
			resource: RESOURCE,
			scope: ["notes:read", "notes:write"],
			createdAt: harness.now,
			expiresAt: harness.now + 86_400_000,
			lastUsedAt: harness.now,
		});
		expect(grants[1]).toMatchObject({ clientId: "client-1", clientName: "Example App" });
		expect(JSON.stringify(grants)).not.toContain(first.refresh_token);

		// A refresh records when the client last obtained tokens; it does not extend the grant.
		const createdAt = grants[1]?.createdAt ?? 0;
		harness.now += 3_600_000;
		expect((await refresh(harness, first.refresh_token)).status).toBe(200);
		const refreshed = (await harness.proxy.listGrants("user-1")).find(
			(grant) => grant.clientId === "client-1",
		);
		expect(refreshed).toMatchObject({
			createdAt,
			expiresAt: createdAt + 86_400_000,
			lastUsedAt: harness.now,
		});

		// Expired grants are not listed.
		harness.now = createdAt + 86_400_001;
		expect((await harness.proxy.listGrants("user-1")).map((grant) => grant.clientId)).toEqual([
			"client-2",
		]);
	});

	it("revokes a grant only for its own subject, ending its tokens at once", async () => {
		const tokens = await signIn(harness, "user-1");
		const [grant] = await harness.proxy.listGrants("user-1");
		const grantId = grant?.grantId ?? "";

		expect(await harness.proxy.revokeGrant(grantId, { subject: "user-2" })).toBe(false);
		expect(await isAccepted(harness, tokens.access_token)).toBe(true);

		expect(await harness.proxy.revokeGrant(grantId, { subject: "user-1" })).toBe(true);
		expect(await isAccepted(harness, tokens.access_token)).toBe(false);
		expect((await refresh(harness, tokens.refresh_token)).status).toBe(400);
		expect(await harness.proxy.listGrants("user-1")).toEqual([]);
		expect(await harness.proxy.revokeGrant(grantId)).toBe(false);
		expect(await harness.proxy.revokeGrant("")).toBe(false);
	});

	it("keeps refused access tokens refused until they no longer verify anyway", async () => {
		const tokens = await signIn(harness, "user-1");
		const [grant] = await harness.proxy.listGrants("user-1");
		await harness.proxy.revokeGrant(grant?.grantId ?? "");
		// Past the token's expiry, but within the verifier's 30-second clock skew.
		harness.now += 925_000;
		expect(await isAccepted(harness, tokens.access_token)).toBe(false);
	});

	it("requires an indexed token store to list grants", async () => {
		harness = createHarness((now) => {
			const inner = new McpMemoryOAuthStore({ now });
			return {
				get: async (key) => inner.get(key),
				set: async (key, value, options) => inner.set(key, value, options),
				setIfAbsent: async (key, value, options) => inner.setIfAbsent(key, value, options),
				take: async (key) => inner.take(key),
				delete: async (key) => inner.delete(key),
			};
		});
		const tokens = await signIn(harness, "user-1");
		await expect(harness.proxy.listGrants("user-1")).rejects.toBeInstanceOf(McpOAuthConfigError);
		// Revocation works with any store.
		expect(
			(await revoke(harness, { token: tokens.refresh_token, client_id: "client-1" })).status,
		).toBe(200);
		expect(await isAccepted(harness, tokens.access_token)).toBe(false);
	});
});
