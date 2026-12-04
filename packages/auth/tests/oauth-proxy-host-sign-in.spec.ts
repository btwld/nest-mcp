import { createHash, randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import {
	McpHostSignInError,
	McpMemoryOAuthStore,
	McpOAuthConfigError,
	McpOAuthProxy,
	McpOAuthSecretKeyring,
	McpUpstreamAdapter,
} from "../src/index.ts";
import type { McpHostAccountCheck, McpHostSignInOptions, McpOAuthClient } from "../src/index.ts";
import { createMcpTestKeyRing } from "../src/testing/index.ts";

const ISSUER = "https://mcp.example.com";
const RESOURCE = "https://mcp.example.com/mcp";
const HOST_ISSUER = "https://securetoken.example.com/project-1";
const SIGN_IN_PAGE = "https://console.example.com/oauth/sign-in";
const CLIENT_ID = "client-1";
const REDIRECT_URI = "https://app.example.com/callback";

const CLIENT: McpOAuthClient = {
	clientId: CLIENT_ID,
	clientName: "Example App",
	redirectUris: [REDIRECT_URI],
	tokenEndpointAuthMethod: "none",
	loopbackOnly: false,
	source: "registered",
};

interface Harness {
	readonly proxy: McpOAuthProxy;
	readonly store: McpMemoryOAuthStore;
	readonly checks: McpHostAccountCheck[];
	accountState: "active" | "disabled" | "unreachable";
	now: number;
}

function createHarness(options?: Partial<McpHostSignInOptions>): Harness {
	const state = {
		checks: [] as McpHostAccountCheck[],
		accountState: "active" as Harness["accountState"],
		now: Date.parse("2026-12-04T12:00:00Z"),
	};
	const store = new McpMemoryOAuthStore({ now: () => state.now });
	const { ring } = createMcpTestKeyRing({ issuer: ISSUER });
	const proxy = new McpOAuthProxy({
		issuer: ISSUER,
		resources: [RESOURCE],
		scopesSupported: ["notes:read", "notes:write"],
		signingKeys: ring,
		secrets: new McpOAuthSecretKeyring(randomBytes(32)),
		stateStore: store,
		clientResolver: { resolveClient: async (id) => (id === CLIENT_ID ? CLIENT : undefined) },
		now: () => state.now,
		hostSignIn: {
			issuer: HOST_ISSUER,
			signInUrl: ({ transactionId }) => `${SIGN_IN_PAGE}?transaction=${transactionId}`,
			confirmAccount: async (check) => {
				state.checks.push(check);
				if (state.accountState === "unreachable") throw new Error("auth backend down");
				return state.accountState === "active";
			},
			...options,
		},
	});
	return Object.assign(state, { proxy, store });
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

function consentFields(html: string): { tx: string; csrf: string } {
	return {
		tx: /name="tx" value="([^"]+)"/.exec(html)?.[1] ?? "",
		csrf: /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? "",
	};
}

/** GET /oauth/authorize: the consent page, its session cookie and form fields. */
async function authorize(harness: Harness, challenge: string, state = "client-state") {
	const url = new URL(`${ISSUER}/oauth/authorize`);
	for (const [key, value] of Object.entries({
		client_id: CLIENT_ID,
		redirect_uri: REDIRECT_URI,
		response_type: "code",
		code_challenge: challenge,
		code_challenge_method: "S256",
		resource: RESOURCE,
		scope: "notes:read",
		state,
	})) {
		url.searchParams.set(key, value);
	}
	const response = await harness.proxy.authorize(new Request(url.href));
	expect(response.status).toBe(200);
	const csp = response.headers.get("content-security-policy") ?? "";
	return { cookie: cookieOf(response), csp, ...consentFields(await response.text()) };
}

async function consent(
	harness: Harness,
	session: { cookie: string; tx: string; csrf: string },
	action: "approve" | "deny" = "approve",
): Promise<Response> {
	return harness.proxy.handleConsent(
		new Request(`${ISSUER}/oauth/authorize/consent`, {
			method: "POST",
			headers: { origin: ISSUER, cookie: session.cookie },
		}),
		new URLSearchParams({ tx: session.tx, csrf: session.csrf, action }),
	);
}

function callback(harness: Harness, redirectTo: string, cookie?: string): Promise<Response> {
	return harness.proxy.handleCallback(
		new Request(redirectTo, cookie === undefined ? {} : { headers: { cookie } }),
	);
}

function exchange(harness: Harness, code: string, verifier: string): Promise<Response> {
	return harness.proxy.token(
		new Request(`${ISSUER}/oauth/token`, { method: "POST" }),
		new URLSearchParams({
			grant_type: "authorization_code",
			code,
			redirect_uri: REDIRECT_URI,
			code_verifier: verifier,
			client_id: CLIENT_ID,
		}),
	);
}

function refresh(harness: Harness, refreshToken: string): Promise<Response> {
	return harness.proxy.token(
		new Request(`${ISSUER}/oauth/token`, { method: "POST" }),
		new URLSearchParams({
			grant_type: "refresh_token",
			refresh_token: refreshToken,
			client_id: CLIENT_ID,
		}),
	);
}

interface Tokens {
	readonly access_token: string;
	readonly refresh_token: string;
}

async function readTokens(response: Response): Promise<Tokens> {
	const body: Tokens = await response.json();
	return body;
}

/** The whole flow: authorize, consent, host sign-in, callback, code exchange. */
async function signIn(harness: Harness, accountId = "uid-123") {
	const keys = pkce();
	const session = await authorize(harness, keys.challenge);
	await consent(harness, session);
	const { redirectTo } = await harness.proxy.completeHostSignIn({
		transactionId: session.tx,
		accountId,
		signedInAt: Math.floor(harness.now / 1000),
	});
	const back = await callback(harness, redirectTo, session.cookie);
	const location = new URL(back.headers.get("location") ?? "");
	const code = location.searchParams.get("code") ?? "";
	const tokens = await readTokens(await exchange(harness, code, keys.verifier));
	return { session, location, tokens };
}

describe("McpOAuthProxy host sign-in", () => {
	let harness: Harness;
	beforeEach(() => {
		harness = createHarness();
	});

	it("sends the approved consent to the host's sign-in page, then issues tokens", async () => {
		const keys = pkce();
		const session = await authorize(harness, keys.challenge);
		// form-action admits the sign-in page and the client's redirect (deny).
		expect(session.csp).toContain(
			"form-action 'self' https://console.example.com https://app.example.com;",
		);

		const approved = await consent(harness, session);
		expect(approved.status).toBe(302);
		const page = new URL(approved.headers.get("location") ?? "");
		expect(`${page.origin}${page.pathname}`).toBe(SIGN_IN_PAGE);
		expect(page.searchParams.get("transaction")).toBe(session.tx);

		const { redirectTo } = await harness.proxy.completeHostSignIn({
			transactionId: session.tx,
			accountId: "uid-123",
		});
		const target = new URL(redirectTo);
		expect(`${target.origin}${target.pathname}`).toBe(`${ISSUER}/oauth/callback`);
		expect(target.searchParams.get("state")).toBe(session.tx);

		const back = await callback(harness, redirectTo, session.cookie);
		expect(back.status).toBe(302);
		const location = new URL(back.headers.get("location") ?? "");
		expect(`${location.origin}${location.pathname}`).toBe(REDIRECT_URI);
		expect(location.searchParams.get("state")).toBe("client-state");
		expect(location.searchParams.get("iss")).toBe(ISSUER);

		const tokens = await readTokens(
			await exchange(harness, location.searchParams.get("code") ?? "", keys.verifier),
		);
		const info = await harness.proxy.verifier.verifyAccessToken(tokens.access_token);
		expect(info.scopes).toEqual(["notes:read"]);
		expect(info.resource?.href).toBe(RESOURCE);
		// Pseudonymous by default: the account id never appears in the token.
		expect(info.extra?.["claims"]).toMatchObject({ sub: expect.any(String) });
		expect(Reflect.get(info.extra?.["claims"] ?? {}, "sub")).not.toBe("uid-123");
		expect(
			await harness.proxy.loadUpstreamTokens(
				String(Reflect.get(info.extra?.["claims"] ?? {}, "gid")),
			),
		).toBeUndefined();
	});

	it("puts the account id in sub when the host asks for verbatim subjects", async () => {
		harness = createHarness({ subject: "verbatim" });
		const { tokens } = await signIn(harness, "uid-123");
		const info = await harness.proxy.verifier.verifyAccessToken(tokens.access_token);
		expect(Reflect.get(info.extra?.["claims"] ?? {}, "sub")).toBe("uid-123");
	});

	it("refuses to complete a transaction before consent or after denial", async () => {
		const session = await authorize(harness, pkce().challenge);
		await expect(
			harness.proxy.completeHostSignIn({ transactionId: session.tx, accountId: "uid-123" }),
		).rejects.toMatchObject({ code: "CONSENT_REQUIRED" });

		const denied = await consent(harness, session, "deny");
		expect(new URL(denied.headers.get("location") ?? "").searchParams.get("error")).toBe(
			"access_denied",
		);
		await expect(
			harness.proxy.completeHostSignIn({ transactionId: session.tx, accountId: "uid-123" }),
		).rejects.toMatchObject({ code: "UNKNOWN_TRANSACTION" });
	});

	it("refuses unknown or expired transactions and empty account ids", async () => {
		await expect(
			harness.proxy.completeHostSignIn({ transactionId: "nope", accountId: "uid-123" }),
		).rejects.toBeInstanceOf(McpHostSignInError);
		const session = await authorize(harness, pkce().challenge);
		await consent(harness, session);
		await expect(
			harness.proxy.completeHostSignIn({ transactionId: session.tx, accountId: "" }),
		).rejects.toMatchObject({ code: "INVALID_INPUT" });
		harness.now += 601_000;
		await expect(
			harness.proxy.completeHostSignIn({ transactionId: session.tx, accountId: "uid-123" }),
		).rejects.toMatchObject({ code: "UNKNOWN_TRANSACTION" });
	});

	it("completes only in the browser holding the transaction's session cookie", async () => {
		const session = await authorize(harness, pkce().challenge);
		await consent(harness, session);
		const { redirectTo } = await harness.proxy.completeHostSignIn({
			transactionId: session.tx,
			accountId: "uid-attacker",
		});
		// Another browser (no cookie, or another transaction's cookie) cannot use it.
		expect((await callback(harness, redirectTo)).status).toBe(403);
		const other = await authorize(harness, pkce().challenge);
		expect((await callback(harness, redirectTo, other.cookie)).status).toBe(403);
		// The transaction survived the refused attempts.
		expect((await callback(harness, redirectTo, session.cookie)).status).toBe(302);
	});

	it("uses each sign-in code once, and only for its own transaction", async () => {
		const first = await authorize(harness, pkce().challenge);
		await consent(harness, first);
		const second = await authorize(harness, pkce().challenge);
		await consent(harness, second);
		const firstCompletion = await harness.proxy.completeHostSignIn({
			transactionId: first.tx,
			accountId: "uid-1",
		});
		// The first transaction's code presented on the second transaction.
		const swapped = new URL(firstCompletion.redirectTo);
		swapped.searchParams.set("state", second.tx);
		const refused = await callback(harness, swapped.href, second.cookie);
		expect(new URL(refused.headers.get("location") ?? "").searchParams.get("error")).toBe(
			"access_denied",
		);
		// The code was consumed by that attempt and cannot complete its own transaction either.
		const replayed = await callback(harness, firstCompletion.redirectTo, first.cookie);
		expect(new URL(replayed.headers.get("location") ?? "").searchParams.get("error")).toBe(
			"access_denied",
		);
	});

	it("re-checks the account on refresh and revokes the grant once it is gone", async () => {
		const { tokens } = await signIn(harness);
		const rotated = await refresh(harness, tokens.refresh_token);
		expect(rotated.status).toBe(200);
		expect(harness.checks).toEqual([
			expect.objectContaining({
				accountId: "uid-123",
				clientId: CLIENT_ID,
				signedInAt: Math.floor(harness.now / 1000),
			}),
		]);
		const next = await readTokens(rotated);

		harness.accountState = "disabled";
		const refused = await refresh(harness, next.refresh_token);
		expect(refused.status).toBe(400);
		expect(await refused.json()).toMatchObject({ error: "invalid_grant" });
		// The grant is gone: its live access tokens are denied as well.
		await expect(harness.proxy.verifier.verifyAccessToken(next.access_token)).rejects.toThrow();
	});

	it("keeps the refresh token usable when the account cannot be checked", async () => {
		const { tokens } = await signIn(harness);
		harness.accountState = "unreachable";
		const failed = await refresh(harness, tokens.refresh_token);
		expect(failed.status).toBe(503);
		expect(await failed.json()).toMatchObject({ error: "temporarily_unavailable" });
		harness.accountState = "active";
		expect((await refresh(harness, tokens.refresh_token)).status).toBe(200);
	});

	it("validates its options", () => {
		const { ring } = createMcpTestKeyRing({ issuer: ISSUER });
		const base = {
			issuer: ISSUER,
			resources: [RESOURCE],
			signingKeys: ring,
			secrets: new McpOAuthSecretKeyring(randomBytes(32)),
			stateStore: new McpMemoryOAuthStore(),
		};
		const hostSignIn: McpHostSignInOptions = {
			issuer: HOST_ISSUER,
			signInUrl: () => SIGN_IN_PAGE,
		};
		const upstream = new McpUpstreamAdapter({
			upstream: { issuer: "https://idp.example.com", clientId: "proxy", scopes: ["openid"] },
		});
		expect(() => new McpOAuthProxy(base)).toThrow(McpOAuthConfigError);
		expect(() => new McpOAuthProxy({ ...base, upstream, hostSignIn })).toThrow(McpOAuthConfigError);
		expect(() => new McpOAuthProxy({ ...base, hostSignIn: { ...hostSignIn, issuer: "" } })).toThrow(
			McpOAuthConfigError,
		);
		expect(() => new McpOAuthProxy({ ...base, upstream })).not.toThrow();
	});

	it("refuses a plain-http sign-in page off loopback", async () => {
		harness = createHarness({ signInUrl: () => "http://console.example.com/sign-in" });
		const url = new URL(`${ISSUER}/oauth/authorize`);
		for (const [key, value] of Object.entries({
			client_id: CLIENT_ID,
			redirect_uri: REDIRECT_URI,
			response_type: "code",
			code_challenge: pkce().challenge,
			code_challenge_method: "S256",
			resource: RESOURCE,
		})) {
			url.searchParams.set(key, value);
		}
		const response = await harness.proxy.authorize(new Request(url.href));
		expect(new URL(response.headers.get("location") ?? "").searchParams.get("error")).toBe(
			"server_error",
		);
	});

	it("is unavailable on a proxy with an upstream IdP", async () => {
		const { ring } = createMcpTestKeyRing({ issuer: ISSUER });
		const proxy = new McpOAuthProxy({
			issuer: ISSUER,
			resources: [RESOURCE],
			signingKeys: ring,
			secrets: new McpOAuthSecretKeyring(randomBytes(32)),
			stateStore: new McpMemoryOAuthStore(),
			upstream: new McpUpstreamAdapter({
				upstream: { issuer: "https://idp.example.com", clientId: "proxy", scopes: ["openid"] },
			}),
		});
		await expect(
			proxy.completeHostSignIn({ transactionId: "tx", accountId: "uid" }),
		).rejects.toMatchObject({ code: "NOT_HOST_SIGN_IN" });
	});
});
