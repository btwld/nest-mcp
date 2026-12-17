import type {
	AuthInfo,
	CreateMcpHandlerOptions,
	Implementation,
	McpHandlerRequestOptions,
	McpRequestContext,
	McpServer,
	ServerOptions,
} from "@modelcontextprotocol/server";
import type {
	McpAuthorizationPolicy,
	McpLifecycleObserver,
	McpOperationContext,
	McpOperationMiddleware,
} from "@nest-mcp/core";
import type { McpHttpSecurityOptions } from "./security/mcp-http-security.ts";

export type MaybePromise<T> = T | PromiseLike<T>;

/** Context passed to each feature whenever the official SDK creates a server instance. */
export interface McpServerBuildContext extends McpRequestContext {
	readonly runtimeName: string;
	/** Token-free verified principal resolved once for this serving unit. */
	readonly principal?: McpServerPrincipal;
}

/**
 * A reusable contribution to an MCP server.
 *
 * Features should only register tools, resources, prompts, and low-level handlers. The official
 * v2 HTTP factory creates a fresh `McpServer` per request, so long-lived pools and caches should be
 * captured outside this function.
 */
export type McpServerFeature = (
	server: McpServer,
	context: McpServerBuildContext,
) => MaybePromise<void>;

export type McpServerRuntimePhase =
	| "build:start"
	| "build:success"
	| "build:error"
	| "handler:error"
	| "request:rejected"
	| "close:start"
	| "close:success"
	| "close:error";

/** Lifecycle signal suitable for logs, metrics, and OpenTelemetry adapters. */
export interface McpServerRuntimeEvent {
	readonly phase: McpServerRuntimePhase;
	readonly runtimeName: string;
	readonly timestamp: number;
	readonly durationMs?: number;
	readonly era?: McpRequestContext["era"];
	readonly error?: Error;
	/** HTTP status of a pre-dispatch security rejection (`request:rejected` only). */
	readonly status?: number;
}

export type McpServerRuntimeObserver = (event: McpServerRuntimeEvent) => void | PromiseLike<void>;

/** Authenticated identity safe to expose to lifecycle observers (token and provider extras omitted). */
export interface McpServerPrincipal {
	readonly clientId: AuthInfo["clientId"];
	readonly scopes: readonly string[];
	readonly expiresAt?: AuthInfo["expiresAt"];
	/** Canonical resource URL string; strings avoid the mutable internal slots of `URL`. */
	readonly resource?: string;
	/** Explicitly projected verified subject; never inferred from clientId. */
	readonly subject?: string;
	/** Explicitly projected verified tenant boundary. */
	readonly tenantId?: string;
}

/** The only application claims accepted into the token-free runtime principal. */
export interface McpServerPrincipalClaims {
	readonly subject?: string;
	readonly tenantId?: string;
}

/** Maps verified provider-specific token data onto the narrow safe claims surface. */
export type McpServerPrincipalClaimsResolver = (
	authInfo: Readonly<AuthInfo>,
) => MaybePromise<McpServerPrincipalClaims>;
export type McpServerOperationContext = McpOperationContext<McpServerPrincipal>;
export interface McpServerOperationInput {
	readonly request: Request;
	readonly options?: McpHandlerRequestOptions;
}
export type McpServerMiddleware = McpOperationMiddleware<
	McpServerOperationInput,
	Response,
	McpServerOperationContext
>;

/** The resource subscriptions one `subscriptions/listen` request asks for. */
export interface McpResourceSubscriptionInput {
	/** The name of the server that received the request. */
	readonly runtimeName: string;
	/** The resource URIs the client asked to be notified about, as it sent them. Never empty. */
	readonly uris: readonly string[];
	/** The HTTP request. Its body may have been read: do not read it again. */
	readonly request: Request;
	/** The verified token data the host passed with the request, when there is any. */
	readonly authInfo?: AuthInfo;
}

/**
 * Decides whether one `subscriptions/listen` request may subscribe to the resource URIs it
 * names. The token-free principal is `operation.context.principal`.
 */
export type McpResourceSubscriptionAuthorizationPolicy = McpAuthorizationPolicy<
	McpResourceSubscriptionInput,
	McpServerOperationContext
>;

export interface McpServerDefinition {
	/** Stable registry name. This may differ from the wire-level server identity. */
	readonly name: string;
	readonly serverInfo: Implementation;
	readonly serverOptions?: ServerOptions;
	readonly features?: readonly McpServerFeature[];
	readonly http?: Omit<CreateMcpHandlerOptions, "onerror">;
	/**
	 * HTTP pre-dispatch security posture (Origin/Host validation, CORS, body
	 * cap). Applies to `fetch()`, `toNodeHandler()`, and every host built on
	 * them; omitting it keeps the safe defaults (routable browser origins
	 * denied, CORS for localhost-class origins, 1 MiB body cap).
	 */
	readonly httpSecurity?: McpHttpSecurityOptions;
	/** Maximum time close waits for accepted wrapper middleware/build work. Defaults to 30 seconds. */
	readonly shutdownTimeoutMs?: number;
	/** Projects verified subject/tenant claims; arbitrary AuthInfo.extra values are never copied. */
	readonly principalClaims?: McpServerPrincipalClaimsResolver;
	/** Request middleware shared by modern and legacy HTTP traffic. */
	readonly middleware?: readonly McpServerMiddleware[];
	/**
	 * Authorizes the resource URIs of a `subscriptions/listen` request before its stream opens.
	 * A resource notification reaches every open subscription that names its URI, so without a
	 * policy any caller that can reach the server may listen to any URI.
	 *
	 * The policy runs after `middleware`, once per request that names at least one URI, with all
	 * of them. It fails closed: a denial, a thrown error or anything that is not a decision
	 * answers HTTP 403 with a JSON-RPC error, and no stream opens. It covers HTTP; a stdio
	 * connection has one client, which the process that started it already trusts.
	 */
	readonly resourceSubscriptionAuthorization?: McpResourceSubscriptionAuthorizationPolicy;
	/** Payload-safe start/success/failure/cancellation signals for each HTTP exchange. */
	readonly lifecycleObserver?: McpLifecycleObserver<McpServerOperationContext>;
	/** Server-instance construction lifecycle; use `lifecycleObserver` for request telemetry. */
	readonly observer?: McpServerRuntimeObserver;
	/** Isolated error reporter; synchronous throws and asynchronous rejections are contained. */
	readonly onError?: (error: Error) => MaybePromise<void>;
}
