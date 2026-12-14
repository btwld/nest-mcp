import { checkResourceAllowed, OAuthError, OAuthErrorCode } from "@modelcontextprotocol/server";
import type { OAuthTokens } from "@modelcontextprotocol/client";
import type { OAuthMetadata, OAuthTokenVerifier } from "@modelcontextprotocol/server";
import { McpOAuthConfigError } from "../mcp-oauth.errors.ts";
import {
	constantTimeEquals,
	McpOAuthSecretKeyring,
	randomToken,
	sha256Base64Url,
} from "../crypto/secrets.ts";
import { signMcpAccessToken } from "../jwt/issuer.ts";
import type { McpTokenKeyRing } from "../jwt/issuer.ts";
import { createMcpProxyTokenVerifier } from "../mcp-oauth-verifier.ts";
import { buildMcpAuthorizationServerMetadata } from "../mcp-oauth-metadata.ts";
import { isClientIdMetadataUrl } from "../cimd/client-id-metadata.ts";
import type { McpClientIdMetadataResolver } from "../cimd/client-id-metadata.ts";
import { isMcpOAuthIndexedStore } from "../stores/store.types.ts";
import type { McpOAuthStore } from "../stores/store.types.ts";
import type { McpUpstreamAdapter } from "../upstream/mcp-oauth-upstream.ts";
import { renderDefaultConsent } from "./consent.ts";
import type { McpConsentRenderer } from "./consent.ts";
import { McpDeviceAuthorizationError } from "./device-authorization.ts";
import type {
	McpDeviceAuthorizationIssued,
	McpDeviceAuthorizationProvider,
} from "./device-authorization.ts";
import { McpHostSignInError } from "./host-sign-in.ts";
import type {
	McpHostSignInCompletion,
	McpHostSignInTransaction,
	McpHostSignInOptions,
	McpHostSignInRecord,
} from "./host-sign-in.ts";
import { isS256Method, isValidS256Challenge, verifyPkceS256 } from "./pkce.ts";
import { isRegisteredRedirectUri } from "./redirect-uri.ts";
import { verifyClientSecret } from "./client-secret.ts";
import {
	decodeRecord,
	encodeRecord,
	grantIndexTag,
	issuerFingerprint,
	recordKey,
} from "./records.ts";
import type {
	McpAuthzRecord,
	McpCodeRecord,
	McpGrantRecord,
	McpGrantUsedRecord,
	McpRefreshRecord,
} from "./records.ts";
import {
	allowsDeviceAuthorization,
	isFirstPartyClient,
	isSameOriginRequest,
	jsonResponse,
	oauthErrorResponse,
	parseCookies,
	redirectErrorResponse,
	redirectResponse,
	renderErrorResponse,
	setCookieHeader,
	withSetCookie,
} from "./http.ts";
import type { McpOAuthClient, McpOAuthClientResolver } from "./http.ts";

const COOKIE_AUTHZ_PREFIX = "__Host-nest_mcp_authz_";
const TOKEN_EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
const ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";
const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
/** RFC 8628 §3.2: the polling interval when the host gives none. */
const DEFAULT_DEVICE_POLL_INTERVAL_SECONDS = 5;
/**
 * How much longer than an access token a revocation marker lives: the
 * verifier's largest clock skew (120 s), so an access token cannot verify
 * after its marker is gone, plus a minute for a refresh that raced the
 * revocation and minted a token just after the marker was written.
 */
const REVOCATION_MARGIN_SECONDS = 180;

/** Token-endpoint auth methods the proxy can actually enforce at `/token`. */
const SUPPORTED_CLIENT_AUTH_METHODS = new Set<McpOAuthClient["tokenEndpointAuthMethod"]>([
	"none",
	"client_secret_basic",
	"client_secret_post",
]);

/** Per-transaction session cookie name, so parallel authorizations don't clobber each other. */
function authzCookieName(txId: string): string {
	return `${COOKIE_AUTHZ_PREFIX}${txId}`;
}

export interface McpOAuthProxyTtl {
	readonly authorizationRequestSeconds?: number;
	readonly authorizationCodeSeconds?: number;
	readonly refreshTokenSeconds?: number;
	readonly grantSeconds?: number;
	readonly accessTokenSeconds?: number;
}

/** Validation context passed to a subject resolver so it can bind claims to the upstream. */
export interface McpUpstreamSubjectContext {
	readonly upstreamIssuer: string;
	readonly upstreamClientId: string;
	readonly now: () => number;
}

/** Extracts a stable subject (and optional tenant) from the upstream token set. */
export type McpUpstreamSubjectResolver = (
	tokens: OAuthTokens,
	context: McpUpstreamSubjectContext,
) => {
	readonly subject: string;
	readonly tenantId?: string;
};

/** A live grant, as {@link McpOAuthProxy.listGrants} returns it. Never carries token material. */
export interface McpOAuthGrantSummary {
	readonly grantId: string;
	readonly clientId: string;
	/** The client name shown on the consent screen; absent for grants made before it was recorded. */
	readonly clientName?: string;
	/** The access-token subject (`sub`). */
	readonly subject: string;
	readonly tenantId?: string;
	readonly resource: string;
	readonly scope: readonly string[];
	/** When the user approved the client (epoch ms). */
	readonly createdAt: number;
	/** When the grant ends unless revoked first (epoch ms). */
	readonly expiresAt: number;
	/** When tokens were last issued for the grant (code exchange or refresh), epoch ms. */
	readonly lastUsedAt?: number;
}

/** Options of {@link McpOAuthProxy.revokeGrant}. */
export interface McpOAuthRevokeGrantOptions {
	/** Revoke only if the grant belongs to this subject (`sub`); otherwise it is left alone. */
	readonly subject?: string;
}

export interface McpOAuthProxyOptions {
	/** This server's own issuer (origin, no trailing slash). */
	readonly issuer: string;
	readonly basePath?: string;
	/** Canonical resource URL(s) this proxy issues tokens for (RFC 8707). */
	readonly resources: readonly (URL | string)[];
	readonly scopesSupported?: readonly string[];
	readonly signingKeys: McpTokenKeyRing;
	readonly secrets: McpOAuthSecretKeyring;
	/** The upstream OAuth/OIDC IdP the browser is redirected to. Exactly one of `upstream` and `hostSignIn`. */
	readonly upstream?: McpUpstreamAdapter;
	/** Host-managed sign-in on the host's own page, for hosts without a redirectable IdP. */
	readonly hostSignIn?: McpHostSignInOptions;
	/**
	 * The device authorization grant (RFC 8628), for registered clients marked
	 * `deviceAuthorization`. The host owns the codes, the verification page and
	 * the decision (see `McpDeviceAuthorizationProvider`). Requires `hostSignIn`.
	 */
	readonly deviceAuthorization?: McpDeviceAuthorizationProvider;
	readonly stateStore: McpOAuthStore;
	/**
	 * Defaults to `stateStore`. Holds grants; {@link McpOAuthProxy.listGrants}
	 * needs it to implement `McpOAuthIndexedStore`.
	 */
	readonly tokenStore?: McpOAuthStore;
	readonly cimd?: McpClientIdMetadataResolver;
	readonly clientResolver?: McpOAuthClientResolver;
	readonly consentRenderer?: McpConsentRenderer;
	readonly resolveUpstreamSubject?: McpUpstreamSubjectResolver;
	readonly ttl?: McpOAuthProxyTtl;
	readonly now?: () => number;
}

const DEFAULT_TTL = {
	authorizationRequestSeconds: 600,
	authorizationCodeSeconds: 60,
	refreshTokenSeconds: 2_592_000,
	grantSeconds: 2_592_000,
	accessTokenSeconds: 900,
} as const;

/**
 * OAuth 2.1 authorization-server proxy in front of a real upstream IdP. It
 * holds upstream tokens server-side and mints its own audience-scoped access
 * tokens; the downstream client never receives an upstream credential.
 *
 * Hosts without a redirectable IdP configure `hostSignIn` instead of
 * `upstream`: after consent the browser signs in on the host's own page, and
 * the host completes the transaction with {@link McpOAuthProxy.completeHostSignIn}.
 */
export class McpOAuthProxy {
	readonly #issuer: string;
	readonly #basePath: string;
	readonly #issuerFp: string;
	readonly #resources: readonly string[];
	readonly #scopesSupported: ReadonlySet<string> | undefined;
	readonly #ring: McpTokenKeyRing;
	readonly #secrets: McpOAuthSecretKeyring;
	readonly #upstream: McpUpstreamAdapter | undefined;
	readonly #hostSignIn: McpHostSignInOptions | undefined;
	readonly #deviceAuthorization: McpDeviceAuthorizationProvider | undefined;
	readonly #stateStore: McpOAuthStore;
	readonly #tokenStore: McpOAuthStore;
	readonly #cimd: McpClientIdMetadataResolver | undefined;
	readonly #clientResolver: McpOAuthClientResolver | undefined;
	readonly #renderConsent: McpConsentRenderer;
	readonly #resolveSubject: McpUpstreamSubjectResolver;
	readonly #now: () => number;
	readonly #ttl: Required<McpOAuthProxyTtl>;
	readonly #metadata: OAuthMetadata;
	readonly #verifier: OAuthTokenVerifier;

	constructor(options: McpOAuthProxyOptions) {
		if (options.resources.length === 0) {
			throw new McpOAuthConfigError("INVALID_OPTIONS", "The proxy requires at least one resource.");
		}
		if ((options.upstream === undefined) === (options.hostSignIn === undefined)) {
			throw new McpOAuthConfigError(
				"INVALID_OPTIONS",
				"The proxy requires exactly one of upstream and hostSignIn.",
			);
		}
		if (options.hostSignIn !== undefined) assertHostSignInOptions(options.hostSignIn);
		if (options.deviceAuthorization !== undefined && options.hostSignIn === undefined) {
			throw new McpOAuthConfigError(
				"INVALID_OPTIONS",
				"deviceAuthorization requires hostSignIn: the host approves device sign-ins.",
			);
		}
		this.#issuer = options.issuer.replace(/\/$/, "");
		this.#basePath = normalizeBasePath(options.basePath);
		this.#issuerFp = issuerFingerprint(this.#issuer);
		this.#resources = options.resources.map((resource) => new URL(resource).href);
		this.#scopesSupported =
			options.scopesSupported === undefined ? undefined : new Set(options.scopesSupported);
		this.#ring = options.signingKeys;
		this.#secrets = options.secrets;
		this.#upstream = options.upstream;
		this.#hostSignIn = options.hostSignIn;
		this.#deviceAuthorization = options.deviceAuthorization;
		this.#stateStore = options.stateStore;
		this.#tokenStore = options.tokenStore ?? options.stateStore;
		this.#cimd = options.cimd;
		this.#clientResolver = options.clientResolver;
		this.#renderConsent = options.consentRenderer ?? renderDefaultConsent;
		this.#resolveSubject = options.resolveUpstreamSubject ?? defaultSubjectResolver;
		this.#now = options.now ?? Date.now;
		this.#ttl = { ...DEFAULT_TTL, ...definedTtl(options.ttl) };
		this.#metadata = buildMcpAuthorizationServerMetadata({
			issuer: this.#issuer,
			...(options.basePath === undefined ? {} : { basePath: options.basePath }),
			...(options.scopesSupported === undefined
				? {}
				: { scopesSupported: options.scopesSupported }),
			clientIdMetadataDocumentSupported: options.cimd !== undefined,
			revocationSupported: true,
			deviceAuthorizationSupported: options.deviceAuthorization !== undefined,
		});
		this.#verifier = createMcpProxyTokenVerifier({
			ring: this.#ring,
			issuer: this.#issuer,
			resources: this.#resources,
			now: this.#now,
			// gid is the revocation lever: a deny tombstone keyed by grant id makes
			// grant revocation (refresh reuse, code replay) effective for tokens
			// already minted, within their remaining lifetime.
			isRevoked: async (_jti, claims) => {
				if (claims.gid === undefined) return false;
				const denied = await this.#tokenStore.get(
					recordKey(this.#issuerFp, "jti-deny", claims.gid),
				);
				return denied !== undefined;
			},
		});
	}

	/**
	 * Denies a grant's still-valid access tokens (keyed by gid), then deletes
	 * the grant, which strands its refresh handles. The marker is written first
	 * so a refresh that re-writes the grant concurrently either finds the marker
	 * (and undoes its write) or has its write deleted.
	 */
	async #revokeGrant(grantId: string): Promise<void> {
		await this.#tokenStore.set(recordKey(this.#issuerFp, "jti-deny", grantId), "1", {
			ttlSeconds: this.#ttl.accessTokenSeconds + REVOCATION_MARGIN_SECONDS,
		});
		await this.#tokenStore.delete(recordKey(this.#issuerFp, "grant", grantId));
		await this.#tokenStore.delete(recordKey(this.#issuerFp, "grant-used", grantId));
	}

	async #isGrantRevoked(grantId: string): Promise<boolean> {
		return (
			(await this.#tokenStore.get(recordKey(this.#issuerFp, "jti-deny", grantId))) !== undefined
		);
	}

	/** Writes a grant with its subject index tag, for the time it has left. */
	async #writeGrant(grant: McpGrantRecord): Promise<void> {
		const expiresAt = this.#grantExpiry(grant);
		await this.#tokenStore.set(
			recordKey(this.#issuerFp, "grant", grant.grantId),
			encodeRecord(grant),
			{
				ttlSeconds: Math.max(1, Math.ceil((expiresAt - this.#now()) / 1_000)),
				index: grantIndexTag(this.#issuerFp, grant.subject),
			},
		);
	}

	#grantExpiry(grant: McpGrantRecord): number {
		return grant.expiresAt ?? grant.createdAt + this.#ttl.grantSeconds * 1_000;
	}

	/**
	 * The live grants of one subject — the `sub` of the access tokens they
	 * issue — newest first, for a host's "authorized applications" page.
	 * Requires a token store implementing `McpOAuthIndexedStore`; grants
	 * written before the index existed are not listed. Store faults propagate.
	 */
	async listGrants(subject: string): Promise<readonly McpOAuthGrantSummary[]> {
		if (!isMcpOAuthIndexedStore(this.#tokenStore)) {
			throw new McpOAuthConfigError(
				"INVALID_OPTIONS",
				"Listing grants requires a token store that implements listByIndex (McpOAuthIndexedStore).",
			);
		}
		const prefix = recordKey(this.#issuerFp, "grant", "");
		const entries = await this.#tokenStore.listByIndex(grantIndexTag(this.#issuerFp, subject));
		const grants = entries
			.filter((entry) => entry.key.startsWith(prefix))
			.map((entry) => decodeRecord<McpGrantRecord>(entry.value))
			.filter(
				(grant): grant is McpGrantRecord =>
					grant !== undefined &&
					grant.subject === subject &&
					this.#grantExpiry(grant) > this.#now(),
			);
		const summaries = await Promise.all(
			grants.map(async (grant) => {
				const used = decodeRecord<McpGrantUsedRecord>(
					await this.#tokenStore.get(recordKey(this.#issuerFp, "grant-used", grant.grantId)),
				);
				return Object.freeze({
					grantId: grant.grantId,
					clientId: grant.clientId,
					...(grant.clientName === undefined ? {} : { clientName: grant.clientName }),
					subject: grant.subject,
					...(grant.tenantId === undefined ? {} : { tenantId: grant.tenantId }),
					resource: grant.resource,
					scope: Object.freeze([...grant.scope]),
					createdAt: grant.createdAt,
					expiresAt: this.#grantExpiry(grant),
					...(typeof used?.at === "number" ? { lastUsedAt: used.at } : {}),
				} satisfies McpOAuthGrantSummary);
			}),
		);
		return summaries.toSorted((a, b) => b.createdAt - a.createdAt);
	}

	/**
	 * Revokes a grant: its refresh handles stop working and its access tokens
	 * are refused by this proxy's verifier at once. With `subject`, only a grant
	 * of that subject is revoked. Returns whether a live grant was revoked.
	 * Store faults propagate.
	 */
	async revokeGrant(grantId: string, options?: McpOAuthRevokeGrantOptions): Promise<boolean> {
		if (typeof grantId !== "string" || grantId.length === 0) return false;
		const grant = decodeRecord<McpGrantRecord>(
			await this.#tokenStore.get(recordKey(this.#issuerFp, "grant", grantId)),
		);
		if (grant === undefined) return false;
		if (options?.subject !== undefined && grant.subject !== options.subject) return false;
		await this.#revokeGrant(grantId);
		return true;
	}

	/** SDK `OAuthTokenVerifier` for the tokens this proxy mints. */
	get verifier(): OAuthTokenVerifier {
		return this.#verifier;
	}

	/** RFC 8414 authorization-server metadata document. */
	get authorizationServerMetadata(): OAuthMetadata {
		return this.#metadata;
	}

	/** Normalized route prefix for the `/oauth/*` endpoints (well-known stays at root). */
	get basePath(): string {
		return this.#basePath;
	}

	/** RFC 9728 protected-resource metadata for a configured resource (defaults to the first). */
	protectedResourceMetadata(resource?: string): {
		readonly resource: string;
		readonly authorization_servers: readonly string[];
	} {
		const target = resource === undefined ? this.#resources[0] : this.#matchResource(resource);
		if (target === undefined) {
			throw new McpOAuthConfigError("INVALID_OPTIONS", "Unknown protected resource.");
		}
		return Object.freeze({
			resource: target,
			authorization_servers: Object.freeze([this.#issuer]),
		});
	}

	/** Public JWKS for verifying issued access tokens. */
	jwks(): { keys: readonly Readonly<Record<string, unknown>>[] } {
		return this.#ring.publicJwks();
	}

	/** GET /oauth/authorize */
	async authorize(request: Request): Promise<Response> {
		try {
			return await this.#authorize(request);
		} catch (error) {
			return renderStoreFault(error);
		}
	}

	async #authorize(request: Request): Promise<Response> {
		const params = new URL(request.url).searchParams;
		const clientId = params.get("client_id");
		if (clientId === null || clientId.length === 0) {
			return renderErrorResponse(400, "invalid_request", "Missing client_id.");
		}
		const client = await this.#resolveClient(clientId);
		if (client === undefined) {
			return renderErrorResponse(400, "invalid_client", "Unknown or unresolvable client.");
		}
		// Reject a client whose token-endpoint auth method cannot be honored, before
		// any state is written — otherwise it would pass /authorize but strand a
		// live grant at /token.
		if (!SUPPORTED_CLIENT_AUTH_METHODS.has(client.tokenEndpointAuthMethod)) {
			return renderErrorResponse(
				400,
				"invalid_client",
				"Unsupported token_endpoint_auth_method for this client.",
			);
		}
		const redirectUri = params.get("redirect_uri");
		if (redirectUri === null || !isRegisteredRedirectUri(client.redirectUris, redirectUri)) {
			return renderErrorResponse(
				400,
				"invalid_request",
				"redirect_uri is not registered for this client.",
			);
		}
		// Post-redirect-validation errors return to the client.
		const state = params.get("state") ?? undefined;
		const fail = (error: string, description?: string): Response =>
			redirectErrorResponse(redirectUri, error, {
				iss: this.#issuer,
				...(state === undefined ? {} : { state }),
				...(description === undefined ? {} : { description }),
			});
		if (params.get("response_type") !== "code") return fail("unsupported_response_type");
		const codeChallenge = params.get("code_challenge");
		if (
			codeChallenge === null ||
			!isS256Method(params.get("code_challenge_method") ?? undefined) ||
			!isValidS256Challenge(codeChallenge)
		) {
			return fail("invalid_request", "A well-formed S256 code_challenge is required.");
		}
		const resource = params.get("resource");
		const boundResource = resource === null ? undefined : this.#matchResource(resource);
		if (boundResource === undefined)
			return fail("invalid_target", "A valid resource parameter is required.");
		const requestedScopes = (params.get("scope") ?? "")
			.split(" ")
			.filter((scope) => scope.length > 0);
		if (!this.#supportsScopes(requestedScopes)) return fail("invalid_scope");

		const txId = randomToken(18);
		const sessionSecret = randomToken();
		const csrf = randomToken();
		let upstream: { issuer: string; codeVerifier: string; authorizationUrl: string };
		if (this.#hostSignIn !== undefined) {
			// Host sign-in: the browser continues to the host's own page; there is
			// no upstream PKCE leg, the single-use sign-in code takes its place.
			let signInUrl: string;
			try {
				signInUrl = hostSignInUrl(this.#hostSignIn, {
					transactionId: txId,
					resource: new URL(boundResource),
				});
			} catch {
				return fail("server_error", "The sign-in page is misconfigured.");
			}
			upstream = { issuer: this.#hostSignIn.issuer, codeVerifier: "", authorizationUrl: signInUrl };
		} else {
			try {
				const adapter = this.#requireUpstream();
				const started = await adapter.startAuthorization({
					redirectUri: this.#callbackUrl(),
					state: txId,
					resource: new URL(boundResource),
				});
				upstream = { issuer: adapter.issuer, ...started };
			} catch {
				return fail("temporarily_unavailable", "The upstream authorization server is unavailable.");
			}
		}
		const record: McpAuthzRecord = {
			txId,
			clientId: client.clientId,
			clientKind: client.source,
			clientName: client.clientName,
			redirectUri,
			codeChallenge,
			resource: boundResource,
			scope: requestedScopes,
			upstreamIssuer: upstream.issuer,
			upstreamCodeVerifier: upstream.codeVerifier,
			upstreamAuthorizationUrl: upstream.authorizationUrl,
			upstreamNonce: "",
			sessionBindingHash: sha256Base64Url(sessionSecret),
			csrf,
			createdAt: this.#now(),
			...(state === undefined ? {} : { clientState: state }),
		};
		const sessionCookie = setCookieHeader(authzCookieName(txId), sessionSecret, {
			maxAgeSeconds: this.#ttl.authorizationRequestSeconds,
		});
		if (isFirstPartyClient(client)) {
			// The host's own client: signing in is the approval, so the transaction is
			// consented now and the browser goes straight on to sign in. The session
			// cookie still binds the callback to this browser.
			await this.#stateStore.set(
				recordKey(this.#issuerFp, "authz", txId),
				encodeRecord({
					...record,
					consentedAt: this.#now(),
					firstParty: true,
				} satisfies McpAuthzRecord),
				{ ttlSeconds: this.#ttl.authorizationRequestSeconds },
			);
			return withSetCookie(redirectResponse(upstream.authorizationUrl), sessionCookie);
		}
		await this.#stateStore.set(recordKey(this.#issuerFp, "authz", txId), encodeRecord(record), {
			ttlSeconds: this.#ttl.authorizationRequestSeconds,
		});
		const consent = await this.#renderConsent({
			clientName: client.clientName,
			clientIdHost: hostOf(client.clientId),
			redirectHost: hostOf(redirectUri),
			scopes: requestedScopes,
			resource: boundResource,
			loopbackOnly: client.loopbackOnly,
			formAction: `${this.#basePath}/oauth/authorize/consent`,
			// The consent POST answers a redirect to the sign-in page (approve) or
			// the client (deny); CSP form-action governs those redirects too.
			navigationTargets: [upstream.authorizationUrl, redirectUri]
				.map(cspSourceFor)
				.filter((source): source is string => source !== undefined),
			transactionId: txId,
			csrfToken: csrf,
		});
		return withSetCookie(consent, sessionCookie);
	}

	/** POST /oauth/authorize/consent */
	async handleConsent(request: Request, form: URLSearchParams): Promise<Response> {
		try {
			return await this.#handleConsent(request, form);
		} catch (error) {
			return renderStoreFault(error);
		}
	}

	async #handleConsent(request: Request, form: URLSearchParams): Promise<Response> {
		const txId = form.get("tx");
		const cookie = txId === null ? undefined : parseCookies(request)[authzCookieName(txId)];
		if (txId === null || cookie === undefined) {
			return renderErrorResponse(403, "invalid_request", "Consent session is missing.");
		}
		const record = decodeRecord<McpAuthzRecord>(
			await this.#stateStore.get(recordKey(this.#issuerFp, "authz", txId)),
		);
		if (record === undefined) {
			return renderErrorResponse(403, "invalid_request", "Consent session has expired.");
		}
		if (!constantTimeEquals(sha256Base64Url(cookie), record.sessionBindingHash)) {
			return renderErrorResponse(403, "invalid_request", "Consent session binding mismatch.");
		}
		const csrf = form.get("csrf");
		if (csrf === null || !constantTimeEquals(csrf, record.csrf)) {
			return renderErrorResponse(403, "invalid_request", "Invalid CSRF token.");
		}
		if (!isSameOriginRequest(request)) {
			return renderErrorResponse(
				403,
				"invalid_request",
				"Cross-origin consent submission refused.",
			);
		}
		const action = form.get("action");
		if (action !== "approve" && action !== "deny") {
			return renderErrorResponse(400, "invalid_request", "Missing consent decision.");
		}
		if (action === "deny") {
			await this.#stateStore.delete(recordKey(this.#issuerFp, "authz", txId));
			return redirectErrorResponse(record.redirectUri, "access_denied", {
				iss: this.#issuer,
				...(record.clientState === undefined ? {} : { state: record.clientState }),
			});
		}
		if (this.#hostSignIn !== undefined) {
			// Record the approval: a host sign-in can only complete a consented transaction.
			const remaining = this.#remainingTransactionSeconds(record);
			if (remaining <= 0) {
				return renderErrorResponse(403, "invalid_request", "Consent session has expired.");
			}
			await this.#stateStore.set(
				recordKey(this.#issuerFp, "authz", txId),
				encodeRecord({ ...record, consentedAt: this.#now() } satisfies McpAuthzRecord),
				{ ttlSeconds: remaining },
			);
		}
		return redirectResponse(record.upstreamAuthorizationUrl);
	}

	/**
	 * Completes a host-managed sign-in (`hostSignIn`): call it once the host has
	 * authenticated the user for `transactionId` on its own page. Returns the
	 * proxy callback URL, carrying a single-use sign-in code bound to the
	 * transaction, for the browser to navigate to. The callback still requires
	 * the transaction's session-binding cookie, so the code only completes the
	 * authorization in the browser that started it.
	 *
	 * Throws `McpHostSignInError` for an unknown, expired or unconsented
	 * transaction. Store faults propagate.
	 */
	/**
	 * A live host sign-in transaction (`undefined` when unknown or expired), for
	 * the host's sign-in page: which client asks, whether it is first-party, and
	 * for which scopes and resource. A first-party transaction skipped the
	 * consent screen, so the host must have the user confirm it explicitly
	 * before calling `completeHostSignIn` (see docs/security-and-oauth.md).
	 * Store faults propagate.
	 */
	async describeHostSignIn(transactionId: string): Promise<McpHostSignInTransaction | undefined> {
		if (
			this.#hostSignIn === undefined ||
			typeof transactionId !== "string" ||
			transactionId === ""
		) {
			return undefined;
		}
		const record = decodeRecord<McpAuthzRecord>(
			await this.#stateStore.get(recordKey(this.#issuerFp, "authz", transactionId)),
		);
		const remaining = record === undefined ? 0 : this.#remainingTransactionSeconds(record);
		if (record === undefined || remaining <= 0) return undefined;
		return {
			clientId: record.clientId,
			clientName: record.clientName,
			firstParty: record.firstParty === true,
			scope: record.scope,
			resource: record.resource,
			expiresIn: remaining,
		};
	}

	async completeHostSignIn(
		input: McpHostSignInCompletion,
	): Promise<{ readonly redirectTo: string }> {
		if (this.#hostSignIn === undefined) {
			throw new McpHostSignInError("NOT_HOST_SIGN_IN", "This proxy does not use host sign-in.");
		}
		if (typeof input.accountId !== "string" || input.accountId.length === 0) {
			throw new McpHostSignInError("INVALID_INPUT", "accountId is required.");
		}
		if (typeof input.transactionId !== "string" || input.transactionId.length === 0) {
			throw new McpHostSignInError("UNKNOWN_TRANSACTION", "Unknown or expired authorization.");
		}
		const record = decodeRecord<McpAuthzRecord>(
			await this.#stateStore.get(recordKey(this.#issuerFp, "authz", input.transactionId)),
		);
		const remaining = record === undefined ? 0 : this.#remainingTransactionSeconds(record);
		if (record === undefined || remaining <= 0) {
			throw new McpHostSignInError("UNKNOWN_TRANSACTION", "Unknown or expired authorization.");
		}
		if (record.consentedAt === undefined) {
			throw new McpHostSignInError("CONSENT_REQUIRED", "The authorization has not been approved.");
		}
		const code = randomToken();
		const signIn: McpHostSignInRecord = {
			txId: record.txId,
			accountId: input.accountId,
			...(input.tenantId === undefined ? {} : { tenantId: input.tenantId }),
			...(input.signedInAt === undefined ? {} : { signedInAt: input.signedInAt }),
		};
		await this.#stateStore.set(
			recordKey(this.#issuerFp, "host-signin", sha256Base64Url(code)),
			encodeRecord(signIn),
			{ ttlSeconds: remaining },
		);
		const target = new URL(this.#callbackUrl());
		target.searchParams.set("state", record.txId);
		target.searchParams.set("code", code);
		return { redirectTo: target.href };
	}

	/** GET /oauth/callback */
	async handleCallback(request: Request): Promise<Response> {
		try {
			return await this.#handleCallback(request);
		} catch (error) {
			return renderStoreFault(error);
		}
	}

	async #handleCallback(request: Request): Promise<Response> {
		const params = new URL(request.url).searchParams;
		const txId = params.get("state");
		if (txId === null) return renderErrorResponse(400, "invalid_request", "Missing state.");
		const authzKey = recordKey(this.#issuerFp, "authz", txId);
		// Read non-destructively first: the transaction is consumed only after the
		// session cookie is verified, so a request without the victim's cookie
		// cannot burn a live authorization transaction.
		const record = decodeRecord<McpAuthzRecord>(await this.#stateStore.get(authzKey));
		if (record === undefined) {
			return renderErrorResponse(400, "invalid_request", "Unknown or expired authorization.");
		}
		const cookie = parseCookies(request)[authzCookieName(txId)];
		if (
			cookie === undefined ||
			!constantTimeEquals(sha256Base64Url(cookie), record.sessionBindingHash)
		) {
			return renderErrorResponse(403, "invalid_request", "Authorization session mismatch.");
		}
		// Session verified — now atomically consume the transaction (single-use).
		if ((await this.#stateStore.take(authzKey)) === undefined) {
			return renderErrorResponse(400, "invalid_request", "Authorization already completed.");
		}
		const clientError = params.get("error");
		if (clientError !== null) {
			return redirectErrorResponse(record.redirectUri, sanitizeUpstreamError(clientError), {
				iss: this.#issuer,
				...(record.clientState === undefined ? {} : { state: record.clientState }),
			});
		}
		const code = params.get("code");
		if (code === null) {
			return redirectErrorResponse(record.redirectUri, "invalid_request", {
				iss: this.#issuer,
				...(record.clientState === undefined ? {} : { state: record.clientState }),
			});
		}
		const fail = (): Response =>
			redirectErrorResponse(record.redirectUri, "server_error", {
				iss: this.#issuer,
				...(record.clientState === undefined ? {} : { state: record.clientState }),
			});
		let subject: string;
		let tenantId: string | undefined;
		let upstreamTokens: McpGrantRecord["upstream"];
		let account: McpGrantRecord["account"];
		if (this.#hostSignIn !== undefined) {
			// The sign-in code is single-use and bound to this transaction, which
			// must have been consented to before the host could complete it.
			const signIn = decodeRecord<McpHostSignInRecord>(
				await this.#stateStore.take(
					recordKey(this.#issuerFp, "host-signin", sha256Base64Url(code)),
				),
			);
			if (signIn === undefined || signIn.txId !== txId || record.consentedAt === undefined) {
				return redirectErrorResponse(record.redirectUri, "access_denied", {
					iss: this.#issuer,
					...(record.clientState === undefined ? {} : { state: record.clientState }),
					description: "The sign-in could not be verified.",
				});
			}
			subject = this.#hostSubject(this.#hostSignIn, signIn.accountId);
			tenantId = signIn.tenantId;
			account = {
				id: signIn.accountId,
				...(signIn.signedInAt === undefined ? {} : { signedInAt: signIn.signedInAt }),
			};
		} else {
			const adapter = this.#requireUpstream();
			const iss = params.get("iss");
			let tokens: OAuthTokens;
			try {
				tokens = await adapter.exchangeCode({
					authorizationCode: code,
					codeVerifier: record.upstreamCodeVerifier,
					redirectUri: this.#callbackUrl(),
					resource: new URL(record.resource),
					...(iss === null ? {} : { iss }),
				});
			} catch {
				return fail();
			}
			try {
				const resolved = this.#resolveSubject(tokens, {
					upstreamIssuer: record.upstreamIssuer,
					upstreamClientId: adapter.clientId,
					now: this.#now,
				});
				subject = this.#secrets.subjectPseudonym(record.upstreamIssuer, resolved.subject);
				tenantId = resolved.tenantId;
			} catch {
				return fail();
			}
			upstreamTokens = {
				accessToken: tokens.access_token,
				...(tokens.refresh_token === undefined ? {} : { refreshToken: tokens.refresh_token }),
				...(tokens.expires_in === undefined
					? {}
					: { expiresAt: Math.floor(this.#now() / 1_000) + tokens.expires_in }),
			};
		}
		const { grantId } = await this.#createGrant({
			clientId: record.clientId,
			clientName: record.clientName,
			subject,
			resource: record.resource,
			scope: record.scope,
			...(upstreamTokens === undefined ? {} : { upstream: upstreamTokens }),
			...(account === undefined ? {} : { account }),
			...(tenantId === undefined ? {} : { tenantId }),
		});
		const authorizationCode = randomToken();
		const codeRecord: McpCodeRecord = {
			clientId: record.clientId,
			redirectUri: record.redirectUri,
			codeChallenge: record.codeChallenge,
			resource: record.resource,
			scope: record.scope,
			grantId,
			subject,
			...(tenantId === undefined ? {} : { tenantId }),
		};
		await this.#tokenStore.set(
			recordKey(this.#issuerFp, "code", sha256Base64Url(authorizationCode)),
			encodeRecord(codeRecord),
			{ ttlSeconds: this.#ttl.authorizationCodeSeconds },
		);
		const target = new URL(record.redirectUri);
		target.searchParams.set("code", authorizationCode);
		if (record.clientState !== undefined) target.searchParams.set("state", record.clientState);
		target.searchParams.set("iss", this.#issuer);
		return redirectResponse(target.href);
	}

	/**
	 * Creates a grant: what a user approved, for one client, subject, resource
	 * and scopes, lasting `ttl.grantSeconds`.
	 */
	async #createGrant(
		input: Omit<McpGrantRecord, "grantId" | "generation" | "createdAt" | "expiresAt">,
	): Promise<McpGrantRecord> {
		const createdAt = this.#now();
		const grant: McpGrantRecord = {
			...input,
			grantId: randomToken(18),
			generation: 0,
			createdAt,
			expiresAt: createdAt + this.#ttl.grantSeconds * 1_000,
		};
		await this.#writeGrant(grant);
		return grant;
	}

	/** The access-token subject for a host account (see `McpHostSignInOptions.subject`). */
	#hostSubject(hostSignIn: McpHostSignInOptions, accountId: string): string {
		return hostSignIn.subject === "verbatim"
			? accountId
			: this.#secrets.subjectPseudonym(hostSignIn.issuer, accountId);
	}

	/**
	 * POST /oauth/device_authorization — RFC 8628 §3.1: validates the client,
	 * resource and scopes, then asks the host for the codes. The client
	 * authenticates as at `/token` (a public client sends `client_id`) and must
	 * be a registered client marked `deviceAuthorization`.
	 */
	async deviceAuthorization(request: Request, form: URLSearchParams): Promise<Response> {
		try {
			return await this.#startDeviceAuthorization(request, form);
		} catch (error) {
			return storeFaultResponse(error);
		}
	}

	async #startDeviceAuthorization(request: Request, form: URLSearchParams): Promise<Response> {
		const provider = this.#deviceAuthorization;
		if (provider === undefined) {
			return oauthErrorResponse(
				404,
				OAuthErrorCode.InvalidRequest,
				"The device authorization grant is not enabled.",
			);
		}
		const presentedClientId = clientIdFrom(request, form);
		if (presentedClientId === undefined) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidClient, "client_id is required.");
		}
		const client = await this.#resolveClient(presentedClientId);
		if (client === undefined) {
			return oauthErrorResponse(401, OAuthErrorCode.InvalidClient, "Unknown client.");
		}
		const authFailure = this.#authenticateClient(request, form, client);
		if (authFailure !== undefined) return authFailure;
		if (!allowsDeviceAuthorization(client)) {
			return oauthErrorResponse(
				400,
				OAuthErrorCode.UnauthorizedClient,
				"This client may not use the device authorization grant.",
			);
		}
		const resource = form.get("resource");
		const boundResource = resource === null ? undefined : this.#matchResource(resource);
		if (boundResource === undefined) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidTarget, "A valid resource is required.");
		}
		const scope = (form.get("scope") ?? "").split(" ").filter((entry) => entry.length > 0);
		if (!this.#supportsScopes(scope)) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidScope, "Unsupported scope.");
		}
		let issued: McpDeviceAuthorizationIssued;
		try {
			issued = await provider.start({
				clientId: client.clientId,
				clientName: client.clientName,
				scope,
				resource: boundResource,
				request,
				parameters: form,
			});
		} catch (error) {
			if (!(error instanceof McpDeviceAuthorizationError)) throw error;
			if (error.code === "INVALID_REQUEST") {
				return oauthErrorResponse(400, OAuthErrorCode.InvalidRequest, error.message);
			}
			const retryAfter = error.options.retryAfterSeconds;
			return retryAfter === undefined
				? oauthErrorResponse(503, OAuthErrorCode.TemporarilyUnavailable, error.message)
				: oauthErrorResponse(429, OAuthErrorCode.TemporarilyUnavailable, error.message, {
						"retry-after": String(Math.max(1, Math.ceil(retryAfter))),
					});
		}
		return jsonResponse(200, {
			device_code: issued.deviceCode,
			user_code: issued.userCode,
			verification_uri: issued.verificationUri,
			...(issued.verificationUriComplete === undefined
				? {}
				: { verification_uri_complete: issued.verificationUriComplete }),
			expires_in: issued.expiresIn,
			interval: issued.interval ?? DEFAULT_DEVICE_POLL_INTERVAL_SECONDS,
		});
	}

	/**
	 * RFC 8628 §3.4–3.5: one poll. The host answers it; once it reports the
	 * approval (at most once per device code), the grant is created and tokens
	 * are issued as for an authorization code.
	 */
	async #exchangeDeviceCode(request: Request, form: URLSearchParams): Promise<Response> {
		const provider = this.#deviceAuthorization;
		const hostSignIn = this.#hostSignIn;
		if (provider === undefined || hostSignIn === undefined) {
			return oauthErrorResponse(
				400,
				OAuthErrorCode.UnsupportedGrantType,
				"Unsupported grant_type.",
			);
		}
		const presentedClientId = clientIdFrom(request, form);
		if (presentedClientId === undefined) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidClient, "client_id is required.");
		}
		const deviceCode = form.get("device_code");
		if (deviceCode === null || deviceCode.length === 0) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidRequest, "Missing device_code.");
		}
		const client = await this.#resolveClient(presentedClientId);
		if (client === undefined) {
			return oauthErrorResponse(401, OAuthErrorCode.InvalidClient, "Unknown client.");
		}
		const authFailure = this.#authenticateClient(request, form, client);
		if (authFailure !== undefined) return authFailure;
		if (!allowsDeviceAuthorization(client)) {
			return oauthErrorResponse(
				400,
				OAuthErrorCode.UnauthorizedClient,
				"This client may not use the device authorization grant.",
			);
		}
		const result = await provider.poll({ deviceCode, clientId: client.clientId });
		switch (result.status) {
			case "pending":
				return oauthErrorResponse(400, "authorization_pending", "The user has not decided yet.");
			case "slow_down":
				return oauthErrorResponse(400, "slow_down", "Poll less often.");
			case "denied":
				return oauthErrorResponse(400, OAuthErrorCode.AccessDenied, "The user denied the sign-in.");
			case "expired":
				return oauthErrorResponse(400, "expired_token", "The device code has expired.");
			case "invalid":
				return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "Invalid device_code.");
			case "approved":
				break;
		}
		const resource = this.#matchResource(result.resource);
		if (
			typeof result.accountId !== "string" ||
			result.accountId.length === 0 ||
			resource === undefined ||
			!this.#supportsScopes(result.scope)
		) {
			// The host answered with something the proxy never handed it.
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "Invalid device_code.");
		}
		const grant = await this.#createGrant({
			clientId: client.clientId,
			clientName: client.clientName,
			subject: this.#hostSubject(hostSignIn, result.accountId),
			resource,
			scope: [...result.scope],
			account: {
				id: result.accountId,
				...(result.signedInAt === undefined ? {} : { signedInAt: result.signedInAt }),
			},
			...(result.tenantId === undefined ? {} : { tenantId: result.tenantId }),
		});
		return this.#issueTokens(grant, grant.scope);
	}

	#supportsScopes(scope: readonly string[]): boolean {
		return (
			this.#scopesSupported === undefined ||
			scope.every((entry) => this.#scopesSupported?.has(entry))
		);
	}

	/** POST /oauth/token */
	async token(request: Request, form: URLSearchParams): Promise<Response> {
		const grantType = form.get("grant_type");
		try {
			if (grantType === "authorization_code") return await this.#exchangeCode(request, form);
			if (grantType === "refresh_token") return await this.#exchangeRefreshToken(request, form);
			if (grantType === TOKEN_EXCHANGE_GRANT) return await this.#exchangeToken(request, form);
			if (grantType === DEVICE_CODE_GRANT) return await this.#exchangeDeviceCode(request, form);
			return oauthErrorResponse(
				400,
				OAuthErrorCode.UnsupportedGrantType,
				"Unsupported grant_type.",
			);
		} catch (error) {
			// Storage capacity/backends and other internal faults must not escape as
			// a raw 500; map to a spec-compliant retryable error.
			return storeFaultResponse(error);
		}
	}

	/**
	 * POST /oauth/revoke — RFC 7009 token revocation. The client authenticates
	 * as at `/token` (public clients send `client_id`). Revoking a refresh
	 * token, or an access token issued to the grant's own client, ends the
	 * whole grant: its refresh handles stop working and its access tokens are
	 * refused at once. An unknown, expired or already-revoked token answers 200,
	 * as the RFC requires. A token issued to another client is refused with
	 * `unauthorized_client`; a token-exchange (delegated) access token cannot
	 * be revoked on its own and answers `unsupported_token_type`.
	 * `token_type_hint` is accepted and not needed: the two token kinds cannot
	 * be confused.
	 */
	async revoke(request: Request, form: URLSearchParams): Promise<Response> {
		try {
			return await this.#revoke(request, form);
		} catch (error) {
			return storeFaultResponse(error);
		}
	}

	async #revoke(request: Request, form: URLSearchParams): Promise<Response> {
		const presentedClientId = clientIdFrom(request, form);
		if (presentedClientId === undefined) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidClient, "client_id is required.");
		}
		const token = form.get("token");
		if (token === null || token.length === 0) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidRequest, "Missing token.");
		}
		const client = await this.#resolveClient(presentedClientId);
		if (client === undefined) {
			return oauthErrorResponse(401, OAuthErrorCode.InvalidClient, "Unknown client.");
		}
		const authFailure = this.#authenticateClient(request, form, client);
		if (authFailure !== undefined) return authFailure;

		// Access tokens are JWTs; refresh handles are opaque base64url (no dots).
		if (token.includes(".")) {
			let info;
			try {
				info = await this.#verifier.verifyAccessToken(token);
			} catch (error) {
				// An invalid token (expired, revoked, not ours) has nothing to revoke.
				// Anything else — the store failing the revocation lookup — is not an
				// answer about the token: report temporarily_unavailable, so the client
				// retries instead of believing a still-usable token was revoked.
				if (error instanceof OAuthError) return revokedResponse();
				throw error;
			}
			if (info.clientId !== client.clientId) return notIssuedToClient();
			const gid = grantIdFromAuthInfo(info);
			if (gid === undefined) return revokedResponse();
			const grant = decodeRecord<McpGrantRecord>(
				await this.#tokenStore.get(recordKey(this.#issuerFp, "grant", gid)),
			);
			if (grant === undefined) {
				// The grant has expired or was deleted, yet the token still verifies
				// (within the verifier's clock skew of its expiry). Deny it by grant id
				// anyway: its client was checked above, and the grant is gone.
				await this.#revokeGrant(gid);
				return revokedResponse();
			}
			if (grant.clientId !== client.clientId) {
				return oauthErrorResponse(
					400,
					OAuthErrorCode.UnsupportedTokenType,
					"Delegated access tokens cannot be revoked; revoke the subject token's grant.",
				);
			}
			await this.#revokeGrant(gid);
			return revokedResponse();
		}

		const refreshKey = recordKey(this.#issuerFp, "refresh", sha256Base64Url(token));
		const record = decodeRecord<McpRefreshRecord>(await this.#tokenStore.get(refreshKey));
		if (record === undefined) return revokedResponse();
		if (record.clientId !== client.clientId) return notIssuedToClient();
		await this.#revokeGrant(record.grantId);
		await this.#tokenStore.delete(refreshKey);
		return revokedResponse();
	}

	/** Loads the upstream tokens behind a verified access token (for gateway delegation). */
	async loadUpstreamTokens(grantId: string): Promise<McpGrantRecord["upstream"] | undefined> {
		const grant = decodeRecord<McpGrantRecord>(
			await this.#tokenStore.get(recordKey(this.#issuerFp, "grant", grantId)),
		);
		return grant?.upstream;
	}

	async #exchangeCode(request: Request, form: URLSearchParams): Promise<Response> {
		const presentedClientId = clientIdFrom(request, form);
		if (presentedClientId === undefined) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidClient, "client_id is required.");
		}
		const code = form.get("code");
		if (code === null) return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "Missing code.");
		const codeKey = recordKey(this.#issuerFp, "code", sha256Base64Url(code));
		const spentKey = recordKey(this.#issuerFp, "code-spent", sha256Base64Url(code));
		// Read non-destructively and validate the presenter BEFORE consuming, so a
		// bogus request cannot burn a legitimate client's one-time code.
		const codeRecord = decodeRecord<McpCodeRecord>(await this.#tokenStore.get(codeKey));
		if (codeRecord === undefined) {
			const spent = decodeRecord<{ grantId: string }>(await this.#tokenStore.get(spentKey));
			if (spent !== undefined) {
				// A code presented twice is treated as compromised: kill its grant.
				await this.#revokeGrant(spent.grantId);
				return oauthErrorResponse(
					400,
					OAuthErrorCode.InvalidGrant,
					"Authorization code already used.",
				);
			}
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "Invalid authorization code.");
		}
		if (presentedClientId !== codeRecord.clientId) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "client_id mismatch.");
		}
		const client = await this.#resolveClient(codeRecord.clientId);
		if (client === undefined)
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "Unknown client.");
		const authFailure = this.#authenticateClient(request, form, client);
		if (authFailure !== undefined) return authFailure;
		if (form.get("redirect_uri") !== codeRecord.redirectUri) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "redirect_uri mismatch.");
		}
		const codeVerifier = form.get("code_verifier");
		if (codeVerifier === null || !verifyPkceS256(codeVerifier, codeRecord.codeChallenge)) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "PKCE verification failed.");
		}
		// All checks passed — consume the code atomically. If the take loses a
		// concurrent race, another request already redeemed it.
		if ((await this.#tokenStore.take(codeKey)) === undefined) {
			return oauthErrorResponse(
				400,
				OAuthErrorCode.InvalidGrant,
				"Authorization code already used.",
			);
		}
		await this.#tokenStore.set(spentKey, encodeRecord({ grantId: codeRecord.grantId }), {
			ttlSeconds: this.#ttl.authorizationCodeSeconds,
		});
		const grant = decodeRecord<McpGrantRecord>(
			await this.#tokenStore.get(recordKey(this.#issuerFp, "grant", codeRecord.grantId)),
		);
		if (grant === undefined)
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "Grant not found.");
		return this.#issueTokens(grant, codeRecord.scope);
	}

	async #exchangeRefreshToken(request: Request, form: URLSearchParams): Promise<Response> {
		const presentedClientId = clientIdFrom(request, form);
		if (presentedClientId === undefined) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidClient, "client_id is required.");
		}
		const handle = form.get("refresh_token");
		if (handle === null)
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "Missing refresh_token.");
		const refreshKey = recordKey(this.#issuerFp, "refresh", sha256Base64Url(handle));
		const spentKey = recordKey(this.#issuerFp, "refresh-spent", sha256Base64Url(handle));
		// Read non-destructively and fully validate the presenter BEFORE consuming
		// or writing any tombstone, so a rejected retry (bad scope, wrong client)
		// never escalates to grant revocation.
		const record = decodeRecord<McpRefreshRecord>(await this.#tokenStore.get(refreshKey));
		if (record === undefined) {
			const spent = decodeRecord<McpRefreshRecord>(await this.#tokenStore.get(spentKey));
			if (spent !== undefined && spent.clientId === presentedClientId) {
				// Reuse of a rotated handle by its owner: revoke the whole grant family.
				await this.#revokeGrant(spent.grantId);
				return oauthErrorResponse(
					400,
					OAuthErrorCode.InvalidGrant,
					"Refresh token reuse detected.",
				);
			}
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "Invalid refresh_token.");
		}
		if (presentedClientId !== record.clientId) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "client_id mismatch.");
		}
		const client = await this.#resolveClient(record.clientId);
		if (client === undefined)
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "Unknown client.");
		const authFailure = this.#authenticateClient(request, form, client);
		if (authFailure !== undefined) return authFailure;
		const grant = decodeRecord<McpGrantRecord>(
			await this.#tokenStore.get(recordKey(this.#issuerFp, "grant", record.grantId)),
		);
		if (grant === undefined)
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "Grant not found.");
		const requestedScope = form.get("scope");
		const scope =
			requestedScope === null
				? grant.scope
				: requestedScope.split(" ").filter((entry) => entry.length > 0);
		if (!scope.every((entry) => grant.scope.includes(entry))) {
			return oauthErrorResponse(
				400,
				OAuthErrorCode.InvalidScope,
				"Requested scope exceeds the grant.",
			);
		}
		// Validation passed — consume the handle atomically and arm the reuse marker.
		if ((await this.#tokenStore.take(refreshKey)) === undefined) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "Invalid refresh_token.");
		}
		await this.#tokenStore.set(spentKey, encodeRecord(record), {
			ttlSeconds: this.#ttl.refreshTokenSeconds,
		});
		const restoreHandle = async (): Promise<void> => {
			await this.#tokenStore.set(refreshKey, encodeRecord(record), {
				ttlSeconds: this.#ttl.refreshTokenSeconds,
			});
			await this.#tokenStore.delete(spentKey);
		};
		const hostSignIn = this.#hostSignIn;
		if (grant.account !== undefined && hostSignIn?.confirmAccount !== undefined) {
			let confirmed: boolean;
			try {
				confirmed = await hostSignIn.confirmAccount({
					accountId: grant.account.id,
					...(grant.tenantId === undefined ? {} : { tenantId: grant.tenantId }),
					...(grant.account.signedInAt === undefined
						? {}
						: { signedInAt: grant.account.signedInAt }),
					grantId: grant.grantId,
					clientId: grant.clientId,
				});
			} catch {
				await restoreHandle();
				return oauthErrorResponse(
					503,
					OAuthErrorCode.TemporarilyUnavailable,
					"The account could not be checked.",
				);
			}
			if (!confirmed) {
				await this.#revokeGrant(grant.grantId);
				return oauthErrorResponse(
					400,
					OAuthErrorCode.InvalidGrant,
					"The account can no longer be issued tokens.",
				);
			}
		}
		let nextGrant = grant;
		const upstreamRefreshToken = grant.upstream?.refreshToken;
		if (upstreamRefreshToken !== undefined && this.#upstream !== undefined) {
			try {
				const tokens = await this.#upstream.refresh({
					refreshToken: upstreamRefreshToken,
					resource: new URL(grant.resource),
				});
				nextGrant = {
					...grant,
					upstream: {
						accessToken: tokens.access_token,
						refreshToken: tokens.refresh_token ?? upstreamRefreshToken,
						...(tokens.expires_in === undefined
							? {}
							: { expiresAt: Math.floor(this.#now() / 1_000) + tokens.expires_in }),
					},
					generation: grant.generation + 1,
					// An upstream refresh renews the grant for its full lifetime.
					expiresAt: this.#now() + this.#ttl.grantSeconds * 1_000,
				};
				await this.#writeGrant(nextGrant);
			} catch {
				// Restore the consumed handle at the same generation; clear the reuse marker.
				await restoreHandle();
				return oauthErrorResponse(
					503,
					OAuthErrorCode.TemporarilyUnavailable,
					"Upstream refresh failed.",
				);
			}
			// A revocation that raced this refresh may have run before the write
			// above; undo the write rather than resurrect the grant.
			if (await this.#isGrantRevoked(grant.grantId)) {
				await this.#revokeGrant(grant.grantId);
				return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "Grant not found.");
			}
		} else if (isFirstPartyClient(client)) {
			// A first-party session slides: each refresh renews the grant in full.
			nextGrant = { ...grant, expiresAt: this.#now() + this.#ttl.grantSeconds * 1_000 };
			await this.#writeGrant(nextGrant);
			if (await this.#isGrantRevoked(grant.grantId)) {
				await this.#revokeGrant(grant.grantId);
				return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "Grant not found.");
			}
		}
		return this.#issueTokens(nextGrant, scope);
	}

	/**
	 * RFC 8693 token exchange: the proxy acts as its own STS. A confidential
	 * client presents a valid access token this proxy minted and receives a new
	 * access token for a configured resource, with a subset of the grant's
	 * scopes. No refresh token is issued for an exchanged (delegation) token.
	 */
	async #exchangeToken(request: Request, form: URLSearchParams): Promise<Response> {
		const presentedClientId = clientIdFrom(request, form);
		if (presentedClientId === undefined) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidClient, "client_id is required.");
		}
		const subjectToken = form.get("subject_token");
		const subjectTokenType = form.get("subject_token_type");
		if (subjectToken === null) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidRequest, "Missing subject_token.");
		}
		// RFC 8693: subject_token_type is REQUIRED, and this STS only exchanges its
		// own access tokens. Recognized-but-unimplemented parameters fail closed.
		if (subjectTokenType !== ACCESS_TOKEN_TYPE) {
			return oauthErrorResponse(
				400,
				OAuthErrorCode.InvalidRequest,
				"subject_token_type must be urn:ietf:params:oauth:token-type:access_token.",
			);
		}
		if (form.get("actor_token") !== null) {
			return oauthErrorResponse(
				400,
				OAuthErrorCode.InvalidRequest,
				"actor_token is not supported.",
			);
		}
		const requestedTokenType = form.get("requested_token_type");
		if (requestedTokenType !== null && requestedTokenType !== ACCESS_TOKEN_TYPE) {
			return oauthErrorResponse(
				400,
				OAuthErrorCode.InvalidRequest,
				"Only access-token exchange is supported.",
			);
		}
		const resource = form.get("resource");
		const target = resource === null ? undefined : this.#matchResource(resource);
		if (target === undefined) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidTarget, "A valid resource is required.");
		}
		// Token exchange is machine-to-machine: only an authenticated confidential
		// client may act as the exchanging party.
		const client = await this.#resolveClient(presentedClientId);
		if (client === undefined || client.tokenEndpointAuthMethod === "none") {
			return oauthErrorResponse(
				400,
				OAuthErrorCode.InvalidClient,
				"Token exchange requires a confidential client.",
			);
		}
		const authFailure = this.#authenticateClient(request, form, client);
		if (authFailure !== undefined) return authFailure;
		let subject;
		try {
			subject = await this.#verifier.verifyAccessToken(subjectToken);
		} catch {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "Invalid subject_token.");
		}
		const gid = grantIdFromAuthInfo(subject);
		if (gid === undefined) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "subject_token has no grant.");
		}
		const grant = decodeRecord<McpGrantRecord>(
			await this.#tokenStore.get(recordKey(this.#issuerFp, "grant", gid)),
		);
		if (grant === undefined) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "Grant not found.");
		}
		// The target must stay within the resource the user actually consented to,
		// so exchange cannot hop to a sibling resource the grant never covered.
		if (!checkResourceAllowed({ requestedResource: target, configuredResource: grant.resource })) {
			return oauthErrorResponse(
				400,
				OAuthErrorCode.InvalidTarget,
				"resource is outside the grant's consented resource.",
			);
		}
		// Scope is bound to the PRESENTED token, not the whole grant: a down-scoped
		// subject token cannot be re-widened by exchange. The grant bound is kept
		// as defense in depth against a stale token whose grant was later narrowed.
		const requestedScope = form.get("scope");
		const scope =
			requestedScope === null
				? subject.scopes
				: requestedScope.split(" ").filter((entry) => entry.length > 0);
		if (!scope.every((entry) => subject.scopes.includes(entry) && grant.scope.includes(entry))) {
			return oauthErrorResponse(
				400,
				OAuthErrorCode.InvalidScope,
				"Requested scope exceeds the subject token.",
			);
		}
		const now = Math.floor(this.#now() / 1_000);
		// Never let an exchanged token outlive its subject token — this breaks the
		// exchange→exchange renewal chain that would otherwise turn a leaked
		// short-lived token into indefinitely renewable access.
		const exp = Math.min(now + this.#ttl.accessTokenSeconds, subject.expiresAt ?? 0);
		if (exp <= now) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "subject_token is expired.");
		}
		const accessToken = signMcpAccessToken(this.#ring, {
			iss: this.#issuer,
			aud: target,
			sub: grant.subject,
			client_id: presentedClientId,
			scope: scope.join(" "),
			gid,
			iat: now,
			nbf: now,
			exp,
			jti: randomToken(16),
			...(grant.tenantId === undefined ? {} : { tid: grant.tenantId }),
		});
		return jsonResponse(200, {
			access_token: accessToken,
			issued_token_type: ACCESS_TOKEN_TYPE,
			token_type: "Bearer",
			expires_in: exp - now,
			scope: scope.join(" "),
		});
	}

	async #issueTokens(grant: McpGrantRecord, scope: readonly string[]): Promise<Response> {
		const now = Math.floor(this.#now() / 1_000);
		// An access token never outlives its grant: once the grant expires there is
		// nothing left to revoke it by, so a refresh just before expiry gets a
		// shorter token instead of a full lifetime.
		const exp = Math.min(
			now + this.#ttl.accessTokenSeconds,
			Math.floor(this.#grantExpiry(grant) / 1_000),
		);
		if (exp <= now) {
			return oauthErrorResponse(400, OAuthErrorCode.InvalidGrant, "Grant expired.");
		}
		const accessToken = signMcpAccessToken(this.#ring, {
			iss: this.#issuer,
			aud: grant.resource,
			sub: grant.subject,
			client_id: grant.clientId,
			scope: scope.join(" "),
			gid: grant.grantId,
			iat: now,
			nbf: now,
			exp,
			jti: randomToken(16),
			...(grant.tenantId === undefined ? {} : { tid: grant.tenantId }),
		});
		await this.#tokenStore.set(
			recordKey(this.#issuerFp, "grant-used", grant.grantId),
			encodeRecord({ at: this.#now() } satisfies McpGrantUsedRecord),
			{ ttlSeconds: this.#ttl.grantSeconds },
		);
		const refreshHandle = randomToken();
		const refreshRecord: McpRefreshRecord = {
			grantId: grant.grantId,
			generation: grant.generation,
			clientId: grant.clientId,
		};
		await this.#tokenStore.set(
			recordKey(this.#issuerFp, "refresh", sha256Base64Url(refreshHandle)),
			encodeRecord(refreshRecord),
			{ ttlSeconds: this.#ttl.refreshTokenSeconds },
		);
		return jsonResponse(200, {
			access_token: accessToken,
			token_type: "Bearer",
			expires_in: exp - now,
			refresh_token: refreshHandle,
			scope: scope.join(" "),
		});
	}

	#authenticateClient(
		request: Request,
		form: URLSearchParams,
		client: McpOAuthClient,
	): Response | undefined {
		if (client.tokenEndpointAuthMethod === "none") return undefined;
		if (client.tokenEndpointAuthMethod === "private_key_jwt") {
			return oauthErrorResponse(
				400,
				OAuthErrorCode.InvalidClient,
				"Unsupported client authentication method.",
			);
		}
		const credentials = extractClientCredentials(request, form);
		if (
			credentials === undefined ||
			client.clientSecretHash === undefined ||
			credentials.clientId !== client.clientId ||
			!verifyClientSecret(credentials.clientSecret, client.clientSecretHash)
		) {
			return oauthErrorResponse(
				401,
				OAuthErrorCode.InvalidClient,
				"Client authentication failed.",
				{ "www-authenticate": 'Basic realm="oauth"' },
			);
		}
		return undefined;
	}

	async #resolveClient(clientId: string): Promise<McpOAuthClient | undefined> {
		if (this.#cimd !== undefined && isClientIdMetadataUrl(clientId)) {
			try {
				const metadata = await this.#cimd.resolve(clientId);
				return {
					clientId: metadata.clientId,
					clientName: metadata.clientName,
					redirectUris: metadata.redirectUris,
					tokenEndpointAuthMethod: metadata.tokenEndpointAuthMethod,
					loopbackOnly: metadata.loopbackOnly,
					source: "cimd",
				};
			} catch {
				return undefined;
			}
		}
		if (this.#clientResolver !== undefined) {
			return this.#clientResolver.resolveClient(clientId);
		}
		return undefined;
	}

	#matchResource(resource: string): string | undefined {
		let url: URL;
		try {
			url = new URL(resource);
		} catch {
			return undefined;
		}
		// RFC 8707 resource identifiers carry no fragment; reject every component
		// `checkResourceAllowed` ignores (fragment, query, userinfo) so the returned
		// audience is canonical for the equivalence class the check validated —
		// otherwise a query/userinfo could ride into `aud` unchecked.
		if (url.hash !== "" || url.search !== "" || url.username !== "" || url.password !== "") {
			return undefined;
		}
		const canonical = url.href;
		// Bind the token to the exact requested resource when it is allowed by a
		// configured resource — not the configured parent, so a sub-resource request
		// yields a sub-resource-scoped audience.
		const allowed = this.#resources.some((configured) =>
			checkResourceAllowed({ requestedResource: canonical, configuredResource: configured }),
		);
		return allowed ? canonical : undefined;
	}

	#callbackUrl(): string {
		return new URL(`${this.#basePath}/oauth/callback`, this.#issuer).href;
	}

	#requireUpstream(): McpUpstreamAdapter {
		if (this.#upstream === undefined) {
			throw new McpOAuthConfigError("INVALID_OPTIONS", "The proxy has no upstream adapter.");
		}
		return this.#upstream;
	}

	/** Whole seconds left before an authorization transaction expires. */
	#remainingTransactionSeconds(record: McpAuthzRecord): number {
		const elapsed = Math.floor((this.#now() - record.createdAt) / 1_000);
		return this.#ttl.authorizationRequestSeconds - elapsed;
	}
}

function assertHostSignInOptions(options: McpHostSignInOptions): void {
	if (typeof options.issuer !== "string" || options.issuer.length === 0) {
		throw new McpOAuthConfigError(
			"INVALID_OPTIONS",
			"hostSignIn.issuer must be a non-empty string.",
		);
	}
	if (typeof options.signInUrl !== "function") {
		throw new McpOAuthConfigError("INVALID_OPTIONS", "hostSignIn.signInUrl must be a function.");
	}
	if (
		options.subject !== undefined &&
		options.subject !== "pseudonymous" &&
		options.subject !== "verbatim"
	) {
		throw new McpOAuthConfigError(
			"INVALID_OPTIONS",
			'hostSignIn.subject must be "pseudonymous" or "verbatim".',
		);
	}
}

/** The host's sign-in URL for a transaction: absolute, no fragment, https (http only on loopback). */
function hostSignInUrl(
	options: McpHostSignInOptions,
	input: { readonly transactionId: string; readonly resource: URL },
): string {
	const url = new URL(options.signInUrl(input));
	const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
		throw new McpOAuthConfigError("INVALID_OPTIONS", "The sign-in page must use https.");
	}
	if (url.hash !== "" || url.username !== "" || url.password !== "") {
		throw new McpOAuthConfigError(
			"INVALID_OPTIONS",
			"The sign-in URL must not carry a fragment or userinfo.",
		);
	}
	return url.href;
}

/** The CSP source expression a navigation to `value` needs: its origin, or its scheme. */
function cspSourceFor(value: string): string | undefined {
	try {
		const url = new URL(value);
		if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
		return /^[a-z][a-z0-9+.-]*:$/.test(url.protocol) ? url.protocol : undefined;
	} catch {
		return undefined;
	}
}

function extractClientCredentials(
	request: Request,
	form: URLSearchParams,
): { readonly clientId: string; readonly clientSecret: string } | undefined {
	const authorization = request.headers.get("authorization");
	if (authorization !== null && authorization.toLowerCase().startsWith("basic ")) {
		try {
			const decoded = Buffer.from(authorization.slice(6), "base64").toString("utf8");
			const index = decoded.indexOf(":");
			if (index > 0) {
				return {
					clientId: decodeURIComponent(decoded.slice(0, index)),
					clientSecret: decodeURIComponent(decoded.slice(index + 1)),
				};
			}
		} catch {
			return undefined;
		}
	}
	const clientId = form.get("client_id");
	const clientSecret = form.get("client_secret");
	if (clientId !== null && clientSecret !== null) return { clientId, clientSecret };
	return undefined;
}

function grantIdFromAuthInfo(authInfo: {
	readonly extra?: Record<string, unknown>;
}): string | undefined {
	const claims = authInfo.extra?.["claims"];
	if (typeof claims !== "object" || claims === null) return undefined;
	const gid = Reflect.get(claims, "gid");
	return typeof gid === "string" && gid.length > 0 ? gid : undefined;
}

function clientIdFrom(request: Request, form: URLSearchParams): string | undefined {
	const credentials = extractClientCredentials(request, form);
	if (credentials !== undefined) return credentials.clientId;
	return form.get("client_id") ?? undefined;
}

function defaultSubjectResolver(
	tokens: OAuthTokens,
	context: McpUpstreamSubjectContext,
): { subject: string; tenantId?: string } {
	const idToken = Reflect.get(tokens, "id_token");
	if (typeof idToken !== "string") {
		throw new McpOAuthConfigError(
			"INVALID_OPTIONS",
			"Upstream returned no id_token; configure resolveUpstreamSubject for non-OIDC providers.",
		);
	}
	const claims = decodeJwtPayload(idToken);
	// The id_token arrives directly from the validated token endpoint over TLS, so
	// signature verification follows the OIDC §3.1.3.7 exemption; still bind the
	// claims to the expected upstream so a swapped token cannot set the subject.
	if (claims["iss"] !== context.upstreamIssuer) {
		throw new McpOAuthConfigError("INVALID_OPTIONS", "Upstream id_token issuer mismatch.");
	}
	if (!audienceIncludes(claims["aud"], context.upstreamClientId)) {
		throw new McpOAuthConfigError("INVALID_OPTIONS", "Upstream id_token audience mismatch.");
	}
	const exp = claims["exp"];
	if (typeof exp !== "number" || exp <= Math.floor(context.now() / 1_000) - 120) {
		throw new McpOAuthConfigError("INVALID_OPTIONS", "Upstream id_token is expired.");
	}
	const sub = claims["sub"];
	if (typeof sub !== "string" || sub.length === 0) {
		throw new McpOAuthConfigError("INVALID_OPTIONS", "Upstream id_token has no subject.");
	}
	const tid = claims["tid"];
	return { subject: sub, ...(typeof tid === "string" ? { tenantId: tid } : {}) };
}

function audienceIncludes(aud: unknown, clientId: string): boolean {
	if (typeof aud === "string") return aud === clientId;
	if (Array.isArray(aud)) return aud.includes(clientId);
	return false;
}

function decodeJwtPayload(token: string): Record<string, unknown> {
	const segment = token.split(".")[1];
	if (segment === undefined) return {};
	try {
		const parsed: unknown = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
		return { ...parsed };
	} catch {
		return {};
	}
}

/** Maps an upstream error code to a safe redirected OAuth error. */
function sanitizeUpstreamError(error: string): string {
	const known = new Set([
		"access_denied",
		"invalid_request",
		"invalid_scope",
		"server_error",
		"temporarily_unavailable",
		"unauthorized_client",
		"unsupported_response_type",
	]);
	return known.has(error) ? error : "server_error";
}

/** RFC 7009 §2.1: a token issued to another client is refused, not revoked. */
function notIssuedToClient(): Response {
	return oauthErrorResponse(
		400,
		OAuthErrorCode.UnauthorizedClient,
		"The token was not issued to this client.",
	);
}

/** RFC 7009 §2.2: an empty 200, whether or not there was anything to revoke. */
function revokedResponse(): Response {
	return new Response(null, { status: 200, headers: { "cache-control": "no-store" } });
}

/** JSON `temporarily_unavailable` (token endpoint) for a storage/backend fault. */
function storeFaultResponse(_error: unknown): Response {
	return oauthErrorResponse(
		503,
		OAuthErrorCode.TemporarilyUnavailable,
		"The authorization server is temporarily unable to process the request.",
		{ "retry-after": "5" },
	);
}

/** Rendered `temporarily_unavailable` (browser endpoints) for a storage/backend fault. */
function renderStoreFault(_error: unknown): Response {
	return renderErrorResponse(
		503,
		"temporarily_unavailable",
		"The authorization server is temporarily unable to process the request.",
	);
}

function hostOf(value: string): string {
	try {
		return new URL(value).host;
	} catch {
		return value;
	}
}

function normalizeBasePath(basePath: string | undefined): string {
	if (basePath === undefined || basePath === "" || basePath === "/") return "";
	const trimmed = basePath.startsWith("/") ? basePath : `/${basePath}`;
	return trimmed.endsWith("/") ? trimmed.slice(0, -1) : trimmed;
}

function definedTtl(ttl: McpOAuthProxyTtl | undefined): Partial<McpOAuthProxyTtl> {
	if (ttl === undefined) return {};
	const result: Record<string, number> = {};
	for (const [key, value] of Object.entries(ttl)) {
		if (typeof value === "number" && Number.isFinite(value) && value > 0) result[key] = value;
	}
	return result;
}
