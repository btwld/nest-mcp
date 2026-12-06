import type { StandardSchemaV1 } from "@modelcontextprotocol/server";
import type { McpEventsJsonObject } from "./types.ts";

type Issue = StandardSchemaV1.Issue;
type Reader<T> = (value: unknown, issues: Issue[]) => T;

const MAX_NAME_LENGTH = 256;
const MAX_CURSOR_LENGTH = 4_096;
const MAX_URL_LENGTH = 2_048;

/** A Standard Schema built from a hand-written reader: the SDK validates custom params with it. */
function schema<T>(read: Reader<T>): StandardSchemaV1<unknown, T> {
	return {
		"~standard": {
			version: 1,
			vendor: "nest-mcp",
			validate(value: unknown) {
				const issues: Issue[] = [];
				const output = read(value, issues);
				return issues.length > 0 ? { issues } : { value: output };
			},
		},
	};
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function params(value: unknown, issues: Issue[]): Record<string, unknown> {
	if (value === undefined) return {};
	if (!isObject(value)) {
		issues.push({ message: "params must be an object" });
		return {};
	}
	return value;
}

function name(record: Record<string, unknown>, issues: Issue[]): string {
	const value = record["name"];
	if (typeof value !== "string" || value.length === 0 || value.length > MAX_NAME_LENGTH) {
		issues.push({ message: "name must be a non-empty string", path: ["name"] });
		return "";
	}
	return value;
}

function args(record: Record<string, unknown>, issues: Issue[]): McpEventsJsonObject {
	const value = record["arguments"];
	if (value === undefined || value === null) return {};
	if (!isObject(value)) {
		issues.push({ message: "arguments must be an object", path: ["arguments"] });
		return {};
	}
	return value;
}

function cursor(record: Record<string, unknown>, issues: Issue[]): string | null {
	const value = record["cursor"];
	if (value === undefined || value === null) return null;
	if (typeof value !== "string" || value.length > MAX_CURSOR_LENGTH) {
		issues.push({ message: "cursor must be a string or null", path: ["cursor"] });
		return null;
	}
	return value;
}

function optionalString(
	record: Record<string, unknown>,
	key: string,
	issues: Issue[],
): string | undefined {
	const value = record[key];
	if (value === undefined) return undefined;
	if (typeof value !== "string" || value.length > MAX_CURSOR_LENGTH) {
		issues.push({ message: `${key} must be a string`, path: [key] });
		return undefined;
	}
	return value;
}

function optionalCount(
	record: Record<string, unknown>,
	key: string,
	issues: Issue[],
	min: number,
): number | undefined {
	const value = record[key];
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) {
		issues.push({ message: `${key} must be an integer of at least ${min}`, path: [key] });
		return undefined;
	}
	return value;
}

export interface McpEventsListParams {
	readonly cursor?: string;
}

export interface McpEventsReadParams {
	readonly name: string;
	readonly arguments: McpEventsJsonObject;
	readonly cursor: string | null;
	readonly maxAgeMs?: number;
	readonly maxEvents?: number;
}

export interface McpEventsStreamParams extends Omit<McpEventsReadParams, "maxEvents"> {
	readonly heartbeatMs?: number;
}

export interface McpEventsSubscribeParams extends Omit<McpEventsReadParams, "maxEvents"> {
	readonly delivery: { readonly mode: "webhook"; readonly url: string; readonly secret: string };
	/** Absent: the server's default; `null`: no expiry requested. */
	readonly ttlMs: number | null | undefined;
}

export interface McpEventsUnsubscribeParams {
	readonly name: string;
	readonly arguments: McpEventsJsonObject;
	readonly delivery: { readonly url: string };
}

export const McpEventsListParamsSchema = schema<McpEventsListParams>((value, issues) => {
	const record = params(value, issues);
	const after = optionalString(record, "cursor", issues);
	return after === undefined ? {} : { cursor: after };
});

function readParams(value: unknown, issues: Issue[]) {
	const record = params(value, issues);
	const maxAgeMs = optionalCount(record, "maxAgeMs", issues, 0);
	return {
		record,
		base: {
			name: name(record, issues),
			arguments: args(record, issues),
			cursor: cursor(record, issues),
			...(maxAgeMs === undefined ? {} : { maxAgeMs }),
		},
	};
}

export const McpEventsPollParamsSchema = schema<McpEventsReadParams>((value, issues) => {
	const { record, base } = readParams(value, issues);
	const maxEvents = optionalCount(record, "maxEvents", issues, 1);
	return { ...base, ...(maxEvents === undefined ? {} : { maxEvents }) };
});

export const McpEventsStreamParamsSchema = schema<McpEventsStreamParams>((value, issues) => {
	const { record, base } = readParams(value, issues);
	const heartbeatMs = optionalCount(record, "heartbeatMs", issues, 1);
	return { ...base, ...(heartbeatMs === undefined ? {} : { heartbeatMs }) };
});

function deliveryRecord(record: Record<string, unknown>, issues: Issue[]): Record<string, unknown> {
	const delivery = record["delivery"];
	if (!isObject(delivery)) {
		issues.push({ message: "delivery must be an object", path: ["delivery"] });
		return {};
	}
	return delivery;
}

function deliveryUrl(delivery: Record<string, unknown>, issues: Issue[]): string {
	const url = delivery["url"];
	if (typeof url !== "string" || url.length === 0 || url.length > MAX_URL_LENGTH) {
		issues.push({ message: "delivery.url must be a URL", path: ["delivery", "url"] });
		return "";
	}
	return url;
}

export const McpEventsSubscribeParamsSchema = schema<McpEventsSubscribeParams>((value, issues) => {
	const { record, base } = readParams(value, issues);
	const delivery = deliveryRecord(record, issues);
	if (delivery["mode"] !== "webhook") {
		issues.push({ message: 'delivery.mode must be "webhook"', path: ["delivery", "mode"] });
	}
	const url = deliveryUrl(delivery, issues);
	const secret = delivery["secret"];
	if (typeof secret !== "string") {
		issues.push({ message: "delivery.secret must be a string", path: ["delivery", "secret"] });
	}
	const ttl = record["ttlMs"];
	let ttlMs: number | null | undefined;
	if (ttl === null) ttlMs = null;
	else if (ttl !== undefined) ttlMs = optionalCount(record, "ttlMs", issues, 1);
	return {
		...base,
		delivery: { mode: "webhook", url, secret: typeof secret === "string" ? secret : "" },
		ttlMs,
	};
});

export const McpEventsUnsubscribeParamsSchema = schema<McpEventsUnsubscribeParams>(
	(value, issues) => {
		const record = params(value, issues);
		const delivery = deliveryRecord(record, issues);
		return {
			name: name(record, issues),
			arguments: args(record, issues),
			delivery: { url: deliveryUrl(delivery, issues) },
		};
	},
);

/**
 * JSON with object keys sorted at every level: two `arguments` objects that differ only in key
 * order serialize the same, so they name the same subscription.
 */
export function canonicalJson(value: unknown): string {
	if (Array.isArray(value))
		return `[${value.map((item) => canonicalJson(item ?? null)).join(",")}]`;
	if (isObject(value)) {
		const entries = Object.keys(value)
			.filter((key) => value[key] !== undefined)
			.sort()
			.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
		return `{${entries.join(",")}}`;
	}
	const encoded = JSON.stringify(value);
	return encoded === undefined ? "null" : encoded;
}
