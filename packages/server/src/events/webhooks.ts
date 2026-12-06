import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
	MCP_EVENTS_MAX_WEBHOOK_BODY_BYTES,
	MCP_EVENTS_SUBSCRIPTION_ID_HEADER,
	MCP_EVENTS_WEBHOOK_TOLERANCE_SECONDS,
} from "./constants.ts";
import { canonicalJson } from "./params.ts";
import type {
	McpEventOccurrence,
	McpEventsJsonObject,
	McpEventsWebhookErrorReason,
} from "./types.ts";

/** The `fetch` deliveries go through. Pass an SSRF-guarded one (no redirects, public addresses only). */
export type McpEventsFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

const SECRET_PREFIX = "whsec_";
const MIN_SECRET_BYTES = 24;
const MAX_SECRET_BYTES = 64;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const WEBHOOK_ID = /^[A-Za-z0-9_-]{1,256}$/;
const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_CHALLENGE_RESPONSE_BYTES = 4_096;

/**
 * The key bytes of a `whsec_` secret (base64 of 24 to 64 random bytes), or `undefined` when the
 * value is not one.
 */
export function parseMcpEventsWebhookSecret(secret: string): Buffer | undefined {
	if (!secret.startsWith(SECRET_PREFIX)) return undefined;
	const encoded = secret.slice(SECRET_PREFIX.length);
	if (!BASE64.test(encoded)) return undefined;
	const key = Buffer.from(encoded, "base64");
	return key.length >= MIN_SECRET_BYTES && key.length <= MAX_SECRET_BYTES ? key : undefined;
}

/** A fresh `whsec_` secret, for clients and tests. */
export function createMcpEventsWebhookSecret(bytes = 32): string {
	return `${SECRET_PREFIX}${randomBytes(bytes).toString("base64")}`;
}

/**
 * The subscription id the extension derives from its key `(principal, url, name, arguments)`:
 * `sub_` and 32 base64url characters of a SHA-256 over the four, the arguments in canonical JSON.
 * A routing handle, never a capability.
 */
export function mcpEventsSubscriptionId(input: {
	readonly principal: string;
	readonly url: string;
	readonly name: string;
	readonly arguments: McpEventsJsonObject;
}): string {
	const digest = createHash("sha256")
		.update(
			canonicalJson([
				"nest-mcp/events/subscription/v1",
				input.principal,
				input.url,
				input.name,
				input.arguments,
			]),
		)
		.digest("base64url");
	return `sub_${digest.slice(0, 32)}`;
}

/** A new `webhook-id` (`msg_…`, or `msg_<type>_…` for a control envelope). */
export function createMcpEventsWebhookId(type?: string): string {
	const random = randomBytes(16).toString("base64url");
	return type === undefined ? `msg_${random}` : `msg_${type}_${random}`;
}

/**
 * The Standard Webhooks signature (`v1,<base64>`): HMAC-SHA256 with the secret's key over
 * `webhook-id.webhook-timestamp.body`.
 */
export function signMcpEventsWebhook(input: {
	readonly secret: string;
	readonly webhookId: string;
	readonly timestamp: number;
	readonly body: string;
}): string {
	const key = parseMcpEventsWebhookSecret(input.secret);
	if (key === undefined) throw new TypeError("The webhook secret is not a whsec_ secret.");
	const mac = createHmac("sha256", key)
		.update(`${input.webhookId}.${input.timestamp}.${input.body}`, "utf8")
		.digest("base64");
	return `v1,${mac}`;
}

/**
 * Verifies a delivery as a receiver would: one of the space-separated `v1` signatures matches and
 * the timestamp is within the tolerance. For receivers and tests.
 */
export function verifyMcpEventsWebhook(input: {
	readonly secret: string;
	readonly headers: Headers;
	readonly body: string;
	readonly now?: number;
	readonly toleranceSeconds?: number;
}): boolean {
	const webhookId = input.headers.get("webhook-id");
	const timestamp = Number(input.headers.get("webhook-timestamp"));
	const signatures = input.headers.get("webhook-signature");
	if (webhookId === null || signatures === null || !Number.isSafeInteger(timestamp)) return false;
	const now = Math.floor((input.now ?? Date.now()) / 1_000);
	if (
		Math.abs(now - timestamp) > (input.toleranceSeconds ?? MCP_EVENTS_WEBHOOK_TOLERANCE_SECONDS)
	) {
		return false;
	}
	let expected: Buffer;
	try {
		expected = Buffer.from(
			signMcpEventsWebhook({ secret: input.secret, webhookId, timestamp, body: input.body }),
		);
	} catch {
		return false;
	}
	return signatures
		.split(" ")
		.map((signature) => Buffer.from(signature))
		.some(
			(signature) => signature.length === expected.length && timingSafeEqual(signature, expected),
		);
}

/** Control envelopes a webhook receives besides occurrences. */
export type McpEventsWebhookControl =
	| { readonly type: "verification"; readonly challenge: string }
	| { readonly type: "gap"; readonly cursor: string | null }
	| {
			readonly type: "terminated";
			readonly error: { readonly code: number; readonly message: string; readonly data?: unknown };
	  };

/** What one delivery achieved. */
export type McpEventsWebhookOutcome =
	| { readonly ok: true; readonly status: number }
	| {
			readonly ok: false;
			/** Whether trying again may help (`false` for 410, 413, a body too large, a bad secret). */
			readonly retryable: boolean;
			readonly reason: McpEventsWebhookErrorReason;
			readonly status?: number;
			/** From a `Retry-After` answer, when the endpoint sent one. */
			readonly retryAfterMs?: number;
	  };

export interface SendMcpEventsWebhookOptions {
	readonly fetch: McpEventsFetch;
	readonly url: string;
	readonly secret: string;
	readonly subscriptionId: string;
	/** An occurrence (with its `cursor`) or a control envelope. */
	readonly message:
		(McpEventOccurrence & { readonly cursor?: string | null }) | McpEventsWebhookControl;
	/** Reused across retries of the same message; a new one is generated when absent. */
	readonly webhookId?: string;
	readonly timeoutMs?: number;
	/** Milliseconds since the epoch; the signature's timestamp. */
	readonly now?: number;
	readonly signal?: AbortSignal;
}

/**
 * Delivers one signed message to a webhook endpoint: `POST`, JSON, `webhook-id`,
 * `webhook-timestamp`, `webhook-signature` and `X-MCP-Subscription-Id`, no redirects followed. A
 * 2xx is delivered. 410 and 413 are final for this message (not for the subscription); anything
 * else may be retried with backoff by the caller, with the same `webhookId`.
 */
export async function sendMcpEventsWebhook(
	options: SendMcpEventsWebhookOptions,
): Promise<McpEventsWebhookOutcome & { readonly webhookId: string }> {
	const type = "type" in options.message ? options.message.type : undefined;
	const webhookId = options.webhookId ?? createMcpEventsWebhookId(type);
	if (!WEBHOOK_ID.test(webhookId)) throw new TypeError("webhook-id must match [A-Za-z0-9_-]+.");
	const body = JSON.stringify(options.message);
	if (Buffer.byteLength(body, "utf8") > MCP_EVENTS_MAX_WEBHOOK_BODY_BYTES) {
		return { ok: false, retryable: false, reason: "http_4xx", status: 413, webhookId };
	}
	if (parseMcpEventsWebhookSecret(options.secret) === undefined) {
		return { ok: false, retryable: false, reason: "challenge_failed", webhookId };
	}
	const timestamp = Math.floor((options.now ?? Date.now()) / 1_000);
	const signature = signMcpEventsWebhook({ secret: options.secret, webhookId, timestamp, body });
	const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
	const signal =
		options.signal === undefined ? timeout : AbortSignal.any([timeout, options.signal]);
	let response: Response;
	try {
		response = await options.fetch(options.url, {
			method: "POST",
			redirect: "manual",
			headers: {
				"content-type": "application/json",
				"webhook-id": webhookId,
				"webhook-timestamp": String(timestamp),
				"webhook-signature": signature,
				[MCP_EVENTS_SUBSCRIPTION_ID_HEADER]: options.subscriptionId,
			},
			body,
			signal,
		});
	} catch (error) {
		return { ok: false, retryable: true, reason: networkReason(error, timeout), webhookId };
	}
	const { status } = response;
	if (status >= 200 && status < 300) {
		await response.body?.cancel().catch(() => undefined);
		return { ok: true, status, webhookId };
	}
	await response.body?.cancel().catch(() => undefined);
	const retryAfterMs = retryAfter(response.headers.get("retry-after"));
	return {
		ok: false,
		retryable: status !== 410 && status !== 413,
		reason: status >= 500 ? "http_5xx" : "http_4xx",
		status,
		...(retryAfterMs === undefined ? {} : { retryAfterMs }),
		webhookId,
	};
}

/**
 * Verifies a webhook endpoint before anything is delivered to it: posts the signed
 * `{"type":"verification","challenge":…}` envelope and expects a 2xx whose JSON body echoes the
 * challenge (compared in constant time).
 */
export async function verifyMcpEventsWebhookEndpoint(options: {
	readonly fetch: McpEventsFetch;
	readonly url: string;
	readonly secret: string;
	readonly subscriptionId: string;
	readonly timeoutMs?: number;
}): Promise<
	{ readonly ok: true } | { readonly ok: false; readonly reason: McpEventsWebhookErrorReason }
> {
	const challenge = randomBytes(24).toString("base64url");
	const webhookId = createMcpEventsWebhookId("verification");
	const body = JSON.stringify({ type: "verification", challenge });
	const timestamp = Math.floor(Date.now() / 1_000);
	const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
	let response: Response;
	try {
		response = await options.fetch(options.url, {
			method: "POST",
			redirect: "manual",
			headers: {
				"content-type": "application/json",
				"webhook-id": webhookId,
				"webhook-timestamp": String(timestamp),
				"webhook-signature": signMcpEventsWebhook({
					secret: options.secret,
					webhookId,
					timestamp,
					body,
				}),
				[MCP_EVENTS_SUBSCRIPTION_ID_HEADER]: options.subscriptionId,
			},
			body,
			signal: timeout,
		});
	} catch (error) {
		return { ok: false, reason: networkReason(error, timeout) };
	}
	if (response.status < 200 || response.status >= 300) {
		await response.body?.cancel().catch(() => undefined);
		return { ok: false, reason: "challenge_failed" };
	}
	let text: string | undefined;
	try {
		text = await boundedText(response, MAX_CHALLENGE_RESPONSE_BYTES);
	} catch (error) {
		// The headers arrived, the body did not: a reset or the timeout while reading it.
		return { ok: false, reason: networkReason(error, timeout) };
	}
	let echoed: unknown;
	try {
		echoed =
			text === undefined ? undefined : (JSON.parse(text) as { challenge?: unknown }).challenge;
	} catch {
		echoed = undefined;
	}
	if (typeof echoed !== "string") return { ok: false, reason: "challenge_failed" };
	const expected = Buffer.from(challenge);
	const actual = Buffer.from(echoed);
	return actual.length === expected.length && timingSafeEqual(actual, expected)
		? { ok: true }
		: { ok: false, reason: "challenge_failed" };
}

async function boundedText(response: Response, maxBytes: number): Promise<string | undefined> {
	const reader = response.body?.getReader();
	if (reader === undefined) return "";
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > maxBytes) {
			await reader.cancel().catch(() => undefined);
			return undefined;
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks).toString("utf8");
}

function networkReason(error: unknown, timeout: AbortSignal): McpEventsWebhookErrorReason {
	if (timeout.aborted) return "timeout";
	const text = describe(error);
	if (/CERT|TLS|SSL|certificate/i.test(text)) return "tls_error";
	if (/timeout|timed out|ETIMEDOUT/i.test(text)) return "timeout";
	return "connection_refused";
}

function describe(error: unknown): string {
	if (!(error instanceof Error)) return typeof error === "string" ? error : "";
	const cause =
		error.cause instanceof Error ? ` ${error.cause.message} ${codeOf(error.cause)}` : "";
	return `${error.message} ${codeOf(error)}${cause}`;
}

function codeOf(error: Error): string {
	const code: unknown = Reflect.get(error, "code");
	return typeof code === "string" ? code : "";
}

function retryAfter(value: string | null): number | undefined {
	if (value === null) return undefined;
	const seconds = Number(value);
	if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1_000);
	const date = Date.parse(value);
	return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}
