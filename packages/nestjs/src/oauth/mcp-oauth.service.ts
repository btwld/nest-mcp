import { Injectable } from "@nestjs/common";
import type { AuthInfo } from "@modelcontextprotocol/server";
import type {
	McpHostSignInCompletion,
	McpHostSignInTransaction,
	McpOAuthGrantSummary,
	McpOAuthProxy,
	McpOAuthRevokeGrantOptions,
} from "@nest-mcp/auth";
import { McpModuleError } from "../mcp.errors.ts";
import { McpRuntimeService } from "../mcp-runtime.service.ts";

/**
 * Host-side access to a server's OAuth authorization-server proxy: retrieving
 * the upstream tokens behind a verified access token (the credential source a
 * gateway needs for user-delegated upstream calls), completing host-managed
 * sign-ins, and listing and revoking a user's grants.
 */
@Injectable()
export class McpOAuthService {
	constructor(private readonly runtimeService: McpRuntimeService) {}

	/**
	 * Host-managed sign-in: the live transaction behind the host's sign-in page
	 * (`undefined` when unknown or expired), so the page can say which client
	 * signs in, and ask the user to confirm a first-party one, which skipped the
	 * consent screen. Throws `McpModuleError` when the server has no proxy.
	 */
	async describeHostSignIn(
		serverName: string,
		transactionId: string,
	): Promise<McpHostSignInTransaction | undefined> {
		return this.#requireProxy(serverName).describeHostSignIn(transactionId);
	}

	/**
	 * Host-managed sign-in (`oauth.proxy.hostSignIn`): once the host has
	 * authenticated the user for a transaction, returns the proxy callback URL
	 * the browser must navigate to. Throws `McpHostSignInError` for an unknown,
	 * expired or unconsented transaction, and `McpModuleError` when the server
	 * has no proxy.
	 */
	async completeHostSignIn(
		serverName: string,
		completion: McpHostSignInCompletion,
	): Promise<{ readonly redirectTo: string }> {
		return this.#requireProxy(serverName).completeHostSignIn(completion);
	}

	/**
	 * The live grants of one subject (the `sub` of their access tokens), newest
	 * first: the clients a user has authorized. Needs a token store that
	 * implements `McpOAuthIndexedStore` (`McpOAuthConfigError` otherwise);
	 * throws `McpModuleError` when the server has no proxy.
	 */
	async listGrants(serverName: string, subject: string): Promise<readonly McpOAuthGrantSummary[]> {
		return this.#requireProxy(serverName).listGrants(subject);
	}

	/**
	 * Revokes one grant at once: its refresh tokens stop working and its access
	 * tokens are refused. Pass `subject` to revoke only a grant of that user.
	 * Returns whether a live grant was revoked; throws `McpModuleError` when
	 * the server has no proxy.
	 */
	async revokeGrant(
		serverName: string,
		grantId: string,
		options?: McpOAuthRevokeGrantOptions,
	): Promise<boolean> {
		return this.#requireProxy(serverName).revokeGrant(grantId, options);
	}

	/**
	 * Verifies an access token this server's proxy issued: signature, issuer,
	 * audience (one of the proxy's resources), expiry and grant revocation. For
	 * a host that accepts the proxy's tokens outside the MCP endpoint, such as
	 * its own HTTP API for a first-party client. Rejects with the SDK's
	 * `OAuthError` for an invalid token; store faults propagate. Throws
	 * `McpModuleError` when the server has no proxy.
	 */
	async verifyAccessToken(serverName: string, token: string): Promise<AuthInfo> {
		return this.#requireProxy(serverName).verifier.verifyAccessToken(token);
	}

	/**
	 * Loads the upstream tokens for the grant referenced by a verified
	 * `AuthInfo` (via its `gid` claim). Returns `undefined` when the server has
	 * no proxy, the token carries no grant id, or the grant has been revoked.
	 */
	async upstreamTokens(
		serverName: string,
		authInfo: Readonly<AuthInfo>,
	): Promise<
		| { readonly accessToken: string; readonly refreshToken?: string; readonly expiresAt?: number }
		| undefined
	> {
		const proxy = this.runtimeService.oauthProxy(serverName);
		if (proxy === undefined) return undefined;
		const grantId = grantIdOf(authInfo);
		if (grantId === undefined) return undefined;
		const upstream = await proxy.loadUpstreamTokens(grantId);
		if (upstream === undefined) return undefined;
		return {
			accessToken: upstream.accessToken,
			...(upstream.refreshToken === undefined ? {} : { refreshToken: upstream.refreshToken }),
			...(upstream.expiresAt === undefined ? {} : { expiresAt: upstream.expiresAt }),
		};
	}

	#requireProxy(serverName: string): McpOAuthProxy {
		const proxy = this.runtimeService.oauthProxy(serverName);
		if (proxy === undefined) {
			throw new McpModuleError(
				"INVALID_OPTIONS",
				`MCP server "${serverName}" has no oauth.proxy configured.`,
			);
		}
		return proxy;
	}
}

function grantIdOf(authInfo: Readonly<AuthInfo>): string | undefined {
	const claims = authInfo.extra?.["claims"];
	if (typeof claims !== "object" || claims === null) return undefined;
	const gid = Reflect.get(claims, "gid");
	return typeof gid === "string" && gid.length > 0 ? gid : undefined;
}
