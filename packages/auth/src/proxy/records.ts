import { sha256Base64Url } from "../crypto/secrets.ts";

/** Namespaces every stored key by issuer so a shared store never collides across servers. */
export function issuerFingerprint(issuer: string): string {
	return sha256Base64Url(issuer).slice(0, 16);
}

export type McpOAuthRecordKind =
	| "authz"
	| "code"
	| "code-spent"
	| "grant"
	| "grant-used"
	| "refresh"
	| "refresh-spent"
	| "client"
	| "jti-deny"
	| "host-signin";

/** `nest-mcp.oauth.v1:{issuerFp}:{kind}:{id}` — the only key shape written to any store. */
export function recordKey(issuerFp: string, kind: McpOAuthRecordKind, id: string): string {
	return `nest-mcp.oauth.v1:${issuerFp}:${kind}:${id}`;
}

/**
 * The index tag every grant of `subject` is written with (see
 * `McpOAuthIndexedStore`): issuer-namespaced, and a hash, so a store never
 * holds the subject in an index in clear.
 */
export function grantIndexTag(issuerFp: string, subject: string): string {
	return `nest-mcp.oauth.v1:${issuerFp}:grants-of:${sha256Base64Url(subject)}`;
}

/** The authorization transaction created at `/authorize`, taken at `/callback`. */
export interface McpAuthzRecord {
	readonly txId: string;
	readonly clientId: string;
	readonly clientKind: "cimd" | "registered";
	readonly clientName: string;
	readonly redirectUri: string;
	/** The downstream client's own `state`, echoed back verbatim. */
	readonly clientState?: string;
	readonly codeChallenge: string;
	readonly resource: string;
	readonly scope: readonly string[];
	readonly upstreamIssuer: string;
	/** Tier-B (proxy↔upstream) PKCE verifier; never the client's. */
	readonly upstreamCodeVerifier: string;
	readonly upstreamAuthorizationUrl: string;
	readonly upstreamNonce: string;
	/** sha256 of the __Host session-binding cookie value. */
	readonly sessionBindingHash: string;
	/** CSRF token echoed by the consent form. */
	readonly csrf: string;
	readonly createdAt: number;
	/** Set when the user approved the consent screen (host sign-in requires it). */
	readonly consentedAt?: number;
	/** Set for a first-party client, whose transaction is consented without a consent screen. */
	readonly firstParty?: true;
}

/** A single-use authorization code, keyed by sha256(code); the code is never stored. */
export interface McpCodeRecord {
	readonly clientId: string;
	readonly redirectUri: string;
	readonly codeChallenge: string;
	readonly resource: string;
	readonly scope: readonly string[];
	readonly grantId: string;
	readonly subject: string;
	readonly tenantId?: string;
}

/** The durable grant holding upstream tokens; mutated on refresh, never taken. */
export interface McpGrantRecord {
	readonly grantId: string;
	readonly clientId: string;
	/** The client name the user saw on the consent screen; absent on older grants. */
	readonly clientName?: string;
	readonly subject: string;
	readonly tenantId?: string;
	readonly resource: string;
	readonly scope: readonly string[];
	/** The upstream IdP's tokens; absent for a host sign-in, which has none. */
	readonly upstream?: {
		readonly accessToken: string;
		readonly refreshToken?: string;
		readonly expiresAt?: number;
	};
	/** The host account behind a host sign-in, re-checked on refresh. Server-side only. */
	readonly account?: {
		readonly id: string;
		readonly signedInAt?: number;
	};
	readonly generation: number;
	readonly createdAt: number;
	/** When the grant expires (epoch ms); absent on older grants. */
	readonly expiresAt?: number;
}

/** When tokens were last issued for a grant, kept apart from the grant record. */
export interface McpGrantUsedRecord {
	readonly at: number;
}

/** A refresh handle, keyed by sha256(handle); rotated on every use. */
export interface McpRefreshRecord {
	readonly grantId: string;
	readonly generation: number;
	readonly clientId: string;
}

/** A registered (DCR or preconfigured) client record. */
export interface McpStoredClientRecord {
	readonly clientId: string;
	readonly clientName: string;
	readonly redirectUris: readonly string[];
	readonly tokenEndpointAuthMethod: "none" | "client_secret_basic" | "client_secret_post";
	readonly clientSecretHash?: string;
	readonly scope?: string;
	readonly createdAt: number;
}

export function encodeRecord(record: unknown): string {
	return JSON.stringify(record);
}

// Callers supply the record type explicitly; the single-use generic is intentional.
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters
export function decodeRecord<T>(value: string | undefined): T | undefined {
	if (value === undefined) return undefined;
	try {
		// Records are serialized by encodeRecord; the caller asserts the record shape.
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion
		return JSON.parse(value) as T;
	} catch {
		return undefined;
	}
}
