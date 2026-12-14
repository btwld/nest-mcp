/**
 * Host-managed sign-in: the proxy's upstream leg for hosts whose identity
 * provider is not an OAuth/OIDC authorization server a browser can be
 * redirected to (for example a client-side identity SDK, a session-cookie login, or an
 * enterprise portal). Instead of redirecting to an upstream `/authorize`, the
 * approved consent sends the browser to the host's own sign-in page. The host
 * authenticates the user however it does, then calls
 * `McpOAuthProxy.completeHostSignIn()`, which returns the proxy callback URL
 * carrying a single-use sign-in code bound to the transaction. The browser
 * follows it; the callback verifies the transaction's session-binding cookie
 * before it consumes the transaction or the code, exactly as for an upstream
 * redirect.
 */

/** What the host's sign-in page needs to resume the authorization. */
export interface McpHostSignInUrlInput {
	/** Opaque transaction id; the host must pass it back to `completeHostSignIn`. */
	readonly transactionId: string;
	/** The RFC 8707 resource the authorization is for. */
	readonly resource: URL;
}

/** Re-check of a signed-in account, run on every refresh-token redemption. */
export interface McpHostAccountCheck {
	/** The host account id `completeHostSignIn` was given. */
	readonly accountId: string;
	readonly tenantId?: string;
	/** When the host signed the user in (epoch seconds), as given to `completeHostSignIn`. */
	readonly signedInAt?: number;
	readonly grantId: string;
	readonly clientId: string;
}

export interface McpHostSignInOptions {
	/**
	 * The identity namespace of the host's accounts (for example
	 * `https://securetoken.google.com/<project>`). Recorded as the grant's
	 * upstream issuer and mixed into subject pseudonyms.
	 */
	readonly issuer: string;
	/**
	 * How the account id becomes the access token's `sub`:
	 *
	 * - `"pseudonymous"` (default): an HMAC pseudonym under the proxy's subject
	 *   pepper, as for an upstream IdP's subject.
	 * - `"verbatim"`: the host's account id itself. Use it only when the host is
	 *   its own identity provider, its account ids are opaque (never an email or
	 *   other personal data), and its resource server must map a token to the
	 *   account without a lookup.
	 */
	readonly subject?: "pseudonymous" | "verbatim";
	/** The host's sign-in page for one transaction (absolute `https:` URL, or `http:` on loopback). */
	signInUrl(input: McpHostSignInUrlInput): URL | string;
	/**
	 * Optional: called before a refresh token is redeemed. Return `false` when
	 * the account may no longer be issued tokens (disabled, deleted, signed out
	 * everywhere since `signedInAt`); the proxy then revokes the grant and answers
	 * `invalid_grant`. A thrown error answers `temporarily_unavailable` and keeps
	 * the refresh token usable.
	 */
	confirmAccount?(check: McpHostAccountCheck): Promise<boolean>;
}

/** What the host passes once it has authenticated the user for a transaction. */
export interface McpHostSignInCompletion {
	readonly transactionId: string;
	/** The host's stable account id for the signed-in user. */
	readonly accountId: string;
	readonly tenantId?: string;
	/** When the user authenticated at the host (epoch seconds). */
	readonly signedInAt?: number;
}

/**
 * A live host sign-in transaction, as `describeHostSignIn` shows it to the host's
 * sign-in page: which client is asking, whether it is first-party (no consent
 * screen was shown, so the page must ask the user itself), and what for.
 */
export interface McpHostSignInTransaction {
	readonly clientId: string;
	readonly clientName: string;
	/** A first-party client: the proxy showed no consent screen. */
	readonly firstParty: boolean;
	readonly scope: readonly string[];
	readonly resource: string;
	/** Seconds until the transaction expires. */
	readonly expiresIn: number;
}

export type McpHostSignInFailure =
	/** The proxy is configured with an upstream IdP, not host sign-in. */
	| "NOT_HOST_SIGN_IN"
	/** No live transaction has this id (unknown, expired or already completed). */
	| "UNKNOWN_TRANSACTION"
	/** The user has not approved the consent screen for this transaction. */
	| "CONSENT_REQUIRED"
	/** `accountId` is empty, or the store failed. */
	| "INVALID_INPUT";

/** Why `completeHostSignIn` refused; the host maps it to its own error response. */
export class McpHostSignInError extends Error {
	override readonly name = "McpHostSignInError";

	constructor(
		readonly code: McpHostSignInFailure,
		message: string,
	) {
		super(message);
	}
}

/** The stored, single-use result of a completed host sign-in, keyed by sha256(code). */
export interface McpHostSignInRecord {
	readonly txId: string;
	readonly accountId: string;
	readonly tenantId?: string;
	readonly signedInAt?: number;
}
