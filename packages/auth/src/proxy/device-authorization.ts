/**
 * The OAuth 2.0 Device Authorization Grant (RFC 8628) with host-owned state.
 * The proxy serves the protocol: `POST /oauth/device_authorization` validates
 * the client, resource and scopes, and `POST /oauth/token` with
 * `grant_type=urn:ietf:params:oauth:grant-type:device_code` maps each poll to
 * RFC 8628's answers and, once approved, creates the grant and issues the
 * proxy's own tokens, exactly as at the end of an authorization-code flow.
 * The host owns everything a user sees: it issues the codes, shows the
 * verification page, authenticates the user there, records the decision, and
 * rate-limits starts and guesses, the way it owns the sign-in page of
 * host-managed sign-in. Requires `hostSignIn`.
 */

/** A validated device authorization request, as the proxy hands it to the host. */
export interface McpDeviceAuthorizationStart {
	readonly clientId: string;
	/** The name the host should show on its verification page. */
	readonly clientName: string;
	/** Requested scopes, already checked against `scopesSupported`. */
	readonly scope: readonly string[];
	/** The canonical RFC 8707 resource the tokens will be bound to. */
	readonly resource: string;
	/** The incoming request, for the host's own admission (for example a rate limit per address). */
	readonly request: Request;
	/**
	 * The request's form parameters, for extension parameters the host defines
	 * (RFC 8628 §3.1 lets a client send more than `client_id` and `scope`), such
	 * as a device name to show on the verification page.
	 */
	readonly parameters: URLSearchParams;
}

/** RFC 8628 §3.2: what the host issued for one device authorization. */
export interface McpDeviceAuthorizationIssued {
	/** High-entropy secret the device polls with. Store only a hash of it. */
	readonly deviceCode: string;
	/** The short code the user types on the verification page. */
	readonly userCode: string;
	readonly verificationUri: string;
	/** `verificationUri` with the user code in it, for a link or QR code. */
	readonly verificationUriComplete?: string;
	/** Seconds until both codes expire. */
	readonly expiresIn: number;
	/** Minimum seconds between polls; RFC 8628 defaults to 5. */
	readonly interval?: number;
}

/** One poll of the token endpoint, as the proxy hands it to the host. */
export interface McpDeviceAuthorizationPoll {
	readonly deviceCode: string;
	/** The authenticated client polling; the host must refuse another client's device code. */
	readonly clientId: string;
}

/**
 * The host's answer to one poll (RFC 8628 §3.5). `approved` must be returned
 * at most once per device code: the host marks the authorization redeemed
 * atomically, so two concurrent polls cannot both win. The proxy then creates
 * the grant with the scope and resource the authorization was started with.
 */
export type McpDeviceAuthorizationPollResult =
	| { readonly status: "pending" }
	/** The device polled sooner than its interval; the host adds 5 seconds to it. */
	| { readonly status: "slow_down" }
	| { readonly status: "denied" }
	| { readonly status: "expired" }
	/** Unknown device code, another client's, or one already redeemed. */
	| { readonly status: "invalid" }
	| {
			readonly status: "approved";
			/** The host's account id of the user who approved, as for `completeHostSignIn`. */
			readonly accountId: string;
			readonly tenantId?: string;
			/** When that user authenticated at the host (epoch seconds). */
			readonly signedInAt?: number;
			/** The scope and resource of `start`, which the host stored with the codes. */
			readonly scope: readonly string[];
			readonly resource: string;
	  };

/** The host's side of the device authorization grant (`deviceAuthorization` on the proxy). */
export interface McpDeviceAuthorizationProvider {
	/**
	 * Issues the codes for a validated request. Throw `McpDeviceAuthorizationError`
	 * to refuse it (for example a rate limit); any other error answers
	 * `temporarily_unavailable`.
	 */
	start(input: McpDeviceAuthorizationStart): Promise<McpDeviceAuthorizationIssued>;
	/** Answers one poll. A thrown error answers `temporarily_unavailable`. */
	poll(input: McpDeviceAuthorizationPoll): Promise<McpDeviceAuthorizationPollResult>;
}

export type McpDeviceAuthorizationFailure =
	/** Answered as `temporarily_unavailable`: 429 with `Retry-After` when `retryAfterSeconds` is set, else 503. */
	| "TEMPORARILY_UNAVAILABLE"
	/** Answered as 400 `invalid_request`. */
	| "INVALID_REQUEST";

/** Why the host refused to start a device authorization. */
export class McpDeviceAuthorizationError extends Error {
	override readonly name = "McpDeviceAuthorizationError";

	constructor(
		readonly code: McpDeviceAuthorizationFailure,
		message: string,
		readonly options: { readonly retryAfterSeconds?: number } = {},
	) {
		super(message);
	}
}
