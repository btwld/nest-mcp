import { createServer } from "node:http";
import type { RequestListener, Server } from "node:http";
import { setTimeout } from "node:timers/promises";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import type * as Zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
	createNodeDocumentFetcher,
	createSsrfGuardedFetch,
	createStreamingSsrfGuardedFetch,
} from "../src/cimd/index.ts";

const gunzips = vi.hoisted((): Zlib.Gunzip[] => []);

// The real decoders, with every gunzip kept so that a test can see whether it was stopped.
vi.mock("node:zlib", async (importOriginal) => {
	const zlib = await importOriginal<typeof Zlib>();
	const createGunzip: typeof zlib.createGunzip = (options) => {
		const gunzip = zlib.createGunzip(options);
		gunzips.push(gunzip);
		return gunzip;
	};
	return { ...zlib, createGunzip };
});

const MAX_BYTES = 1_024;
const DOCUMENT = '{"issuer":"https://idp.example.com"}';

const encodedBodies: Readonly<Record<string, readonly [string, Buffer]>> = {
	"/gzip": ["gzip", gzipSync(DOCUMENT)],
	"/x-gzip": ["X-Gzip", gzipSync(DOCUMENT)],
	"/deflate": ["deflate", deflateSync(DOCUMENT)],
	"/br": ["br", brotliCompressSync(DOCUMENT)],
	"/identity": ["identity", Buffer.from(DOCUMENT)],
	"/unknown": ["made-up", Buffer.from(DOCUMENT)],
	// Sent as it is, to show that no decoder touches it.
	"/several": [Array.from({ length: 1_000 }, () => "gzip").join(","), Buffer.from(DOCUMENT)],
	"/empty": ["gzip", Buffer.alloc(0)],
	"/corrupt": ["gzip", Buffer.from(DOCUMENT)],
	// Far below the limit on the wire, far above it once decoded.
	"/bomb": ["gzip", gzipSync(Buffer.alloc(1_024 * MAX_BYTES))],
};

const ZEROES = Buffer.alloc(8 * 1_024 * MAX_BYTES);
const largeBodies: Readonly<Record<string, Buffer>> = {
	identity: ZEROES,
	gzip: gzipSync(ZEROES),
	deflate: deflateSync(ZEROES),
	br: brotliCompressSync(ZEROES),
};

const waiting = new Set<() => void>();
let streamsOpen = 0;

const handler: RequestListener = (request, response) => {
	const path = request.url ?? "/";
	const encoded = encodedBodies[path];
	if (encoded !== undefined) {
		response.writeHead(200, {
			"content-encoding": encoded[0],
			"content-type": "application/json",
		});
		response.end(encoded[1]);
		return;
	}
	const [, size, encoding = "", contentType = ""] = path.split("/");
	const large = largeBodies[encoding];
	if (large !== undefined) {
		response.writeHead(200, {
			"content-encoding": encoding,
			"content-type": contentType === "sse" ? "text/event-stream" : "application/json",
		});
		if (size === "large") response.end(large);
		// The rest never comes.
		else response.write(large.subarray(0, large.byteLength / 2));
		return;
	}
	if (path === "/switch") {
		request.socket.end(
			"HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: other\r\n\r\n",
		);
		return;
	}
	if (path === "/accepted") {
		response.writeHead(202, { "content-length": "0" }).end();
		return;
	}
	if (path === "/sse") {
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.write(": open\n\n");
		streamsOpen += 1;
		for (const notify of waiting) notify();
		return;
	}
	if (path === "/gzip-sse") {
		// The first event is flushed and the stream then stays open.
		response.writeHead(200, {
			"content-encoding": "gzip",
			"content-type": "text/event-stream",
		});
		const compressed = gzipSync("data: one\n\n", { finishFlush: 2 });
		response.write(compressed);
		return;
	}
	response.end(request.headers["user-agent"] ?? "none");
};

let server: Server;
let base = "";

beforeAll(async () => {
	server = createServer(handler);
	await new Promise<void>((resolve) => {
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = server.address();
	if (address === null || typeof address === "string") {
		throw new Error("Test server did not expose a TCP address.");
	}
	base = `http://127.0.0.1:${String(address.port)}`;
});

afterAll(async () => {
	server.closeAllConnections();
	await new Promise<void>((resolve) => {
		server.close(() => {
			resolve();
		});
	});
});

const documents = createNodeDocumentFetcher({ allowLoopbackHttp: true });
const buffered = createSsrfGuardedFetch({ allowLoopbackHttp: true, maxResponseBytes: MAX_BYTES });
const streaming = createStreamingSsrfGuardedFetch({
	allowLoopbackHttp: true,
	maxResponseBytes: MAX_BYTES,
});

type ReadText = (path: string) => Promise<string>;

const transports: readonly (readonly [string, ReadText])[] = [
	[
		"createNodeDocumentFetcher",
		async (path) => {
			const document = await documents.fetchDocument(new URL(`${base}${path}`), {
				accept: "application/json",
				maxBytes: MAX_BYTES,
				totalTimeoutMs: 5_000,
			});
			return document.body;
		},
	],
	["createSsrfGuardedFetch", async (path) => await (await buffered(`${base}${path}`)).text()],
	[
		"createStreamingSsrfGuardedFetch",
		async (path) => await (await streaming(`${base}${path}`)).text(),
	],
];

describe.each(transports)("%s responses", (_name, read) => {
	it("rejects a protocol switch instead of waiting forever", async () => {
		await expect(read("/switch")).rejects.toMatchObject({
			name: "McpDocumentFetchError",
			reason: "network",
			message: "Upstream switched protocols.",
		});
	}, 2_000);

	it.each(["/gzip", "/x-gzip", "/deflate", "/br"])(
		"decodes a body the server compressed anyway (%s)",
		async (path) => {
			await expect(read(path)).resolves.toBe(DOCUMENT);
		},
	);

	it.each(["/identity", "/unknown", "/several"])(
		"creates no decoder for other encodings, or for several (%s)",
		async (path) => {
			gunzips.length = 0;
			await expect(read(path)).resolves.toBe(DOCUMENT);
			expect(gunzips).toHaveLength(0);
		},
	);

	it("reads an empty compressed body as empty", async () => {
		await expect(read("/empty")).resolves.toBe("");
	});

	it("reports a corrupt compressed body as a network failure", async () => {
		await expect(read("/corrupt")).rejects.toMatchObject({ reason: "network" });
	});

	it("applies the byte limit to the decoded body and stops decoding there", async () => {
		gunzips.length = 0;
		await expect(read("/bomb")).rejects.toMatchObject({ reason: "too-large" });
		expect(gunzips.map((gunzip) => gunzip.destroyed)).toEqual([true]);
	});

	it("names itself when the caller sets no user agent", async () => {
		await expect(read("/agent")).resolves.toBe("nest-mcp-auth");
	});
});

describe("caller headers", () => {
	it.each([
		["createSsrfGuardedFetch", buffered],
		["createStreamingSsrfGuardedFetch", streaming],
	])("keeps the caller's user agent in %s", async (_name, guarded) => {
		const response = await guarded(`${base}/agent`, { headers: { "User-Agent": "my-host/1.0" } });
		await expect(response.text()).resolves.toBe("my-host/1.0");
	});
});

describe("createStreamingSsrfGuardedFetch responses that end early", () => {
	const uncaught = vi.fn();
	beforeAll(() => {
		process.on("uncaughtException", uncaught);
	});
	afterAll(() => {
		process.off("uncaughtException", uncaught);
	});

	const unlimited = createStreamingSsrfGuardedFetch({
		allowLoopbackHttp: true,
		maxResponseBytes: Number.MAX_SAFE_INTEGER,
		idleTimeoutMs: 200,
	});
	// Above one chunk, so that the limit is reached while more chunks are on their way.
	const limited = createStreamingSsrfGuardedFetch({
		allowLoopbackHttp: true,
		maxResponseBytes: 32 * MAX_BYTES,
		maxSseEventBytes: 32 * MAX_BYTES,
	});

	const endings: Readonly<
		Record<string, (encoding: string, wait: () => Promise<void>) => Promise<void>>
	> = {
		"over the total limit": async (encoding, wait) => {
			const response = await limited(`${base}/large/${encoding}`);
			await wait();
			await expect(response.text()).rejects.toMatchObject({ reason: "too-large" });
		},
		"over the event limit": async (encoding, wait) => {
			const response = await limited(`${base}/large/${encoding}/sse`);
			await wait();
			await expect(response.text()).rejects.toMatchObject({ reason: "too-large" });
		},
		"cancelled after one read": async (encoding, wait) => {
			const reader = (await unlimited(`${base}/large/${encoding}`)).body?.getReader();
			await wait();
			await reader?.read();
			await expect(reader?.cancel()).resolves.toBeUndefined();
		},
		"cancelled unread": async (encoding, wait) => {
			const response = await unlimited(`${base}/large/${encoding}`);
			await wait();
			await expect(response.body?.cancel()).resolves.toBeUndefined();
		},
		"aborted by the caller": async (encoding, wait) => {
			const abort = new AbortController();
			const response = await unlimited(`${base}/partial/${encoding}`, { signal: abort.signal });
			await wait();
			abort.abort();
			await wait();
			await expect(response.text()).rejects.toMatchObject({ reason: "timeout" });
		},
		"gone idle": async (encoding, wait) => {
			const response = await unlimited(`${base}/partial/${encoding}`);
			await wait();
			await expect(response.text()).rejects.toMatchObject({ reason: "timeout" });
		},
	};
	// Every byte is there, and the connection is about to be reused or closed.
	const complete = [...Object.keys(encodedBodies), "/agent", "/accepted"];

	it.each(complete)(
		"rejects a body aborted as soon as the response is there (%s)",
		async (path) => {
			uncaught.mockClear();
			const abort = new AbortController();
			const response = await unlimited(`${base}${path}`, { signal: abort.signal });
			abort.abort();
			await expect(response.text()).rejects.toMatchObject({ reason: "timeout" });
			await setTimeout(30);
			expect(uncaught).not.toHaveBeenCalled();
		},
	);

	it("throws nothing when aborted right after the last bytes were read", async () => {
		uncaught.mockClear();
		const abort = new AbortController();
		const response = await unlimited(`${base}/identity`, { signal: abort.signal });
		const reader = response.body?.getReader();
		const first = await reader?.read();
		expect(new TextDecoder().decode(first?.value)).toBe(DOCUMENT);
		abort.abort();
		await expect(reader?.read()).rejects.toMatchObject({ reason: "timeout" });
		await setTimeout(30);
		expect(uncaught).not.toHaveBeenCalled();
	});

	const cases = Object.keys(endings).flatMap((ending) =>
		Object.keys(largeBodies).map((encoding) => [ending, encoding] as const),
	);

	// Waiting lets the body arrive and its decoder fill up before the response is given up.
	it.each(cases)("throws nothing outside the caller's reach: %s (%s)", async (ending, encoding) => {
		uncaught.mockClear();
		for (const delay of [0, 20, 100]) {
			const wait = async (): Promise<void> => await setTimeout(delay);
			await endings[ending]?.(encoding, wait);
		}
		await setTimeout(30);
		expect(uncaught).not.toHaveBeenCalled();
	});
});

describe("createStreamingSsrfGuardedFetch streams", () => {
	it("hands over a compressed event while the stream stays open", async () => {
		const response = await streaming(`${base}/gzip-sse`);
		const reader = response.body?.getReader();
		const first = await reader?.read();
		expect(new TextDecoder().decode(first?.value)).toBe("data: one\n\n");
		await reader?.cancel();
	});

	it("stops decoding when the caller aborts, even once every byte has arrived", async () => {
		const guarded = createStreamingSsrfGuardedFetch({ allowLoopbackHttp: true });
		const abort = new AbortController();
		const response = await guarded(`${base}/bomb`, { signal: abort.signal });
		const reader = response.body?.getReader();
		await reader?.read();
		abort.abort();
		const readToEnd = async (): Promise<void> => {
			while ((await reader?.read())?.done === false);
		};
		await expect(readToEnd()).rejects.toMatchObject({ reason: "timeout" });
	});

	it("opens as many connections to a host as maxSockets allows", async () => {
		const wide = createStreamingSsrfGuardedFetch({ allowLoopbackHttp: true, maxSockets: 20 });
		streamsOpen = 0;
		const responses = await Promise.all(
			Array.from({ length: 20 }, async () => await wide(`${base}/sse`)),
		);
		expect(streamsOpen).toBe(20);
		await Promise.all(responses.map(async (response) => await response.body?.cancel()));
	});

	it("opens 16 connections to a host by default", async () => {
		const narrow = createStreamingSsrfGuardedFetch({ allowLoopbackHttp: true });
		const abort = new AbortController();
		streamsOpen = 0;
		const sixteenOpen = new Promise<void>((resolve) => {
			const notify = (): void => {
				if (streamsOpen < 16) return;
				waiting.delete(notify);
				resolve();
			};
			waiting.add(notify);
		});
		const requests = Array.from(
			{ length: 17 },
			async () => await narrow(`${base}/sse`, { signal: abort.signal }),
		);
		const settled = Promise.allSettled(requests);
		await sixteenOpen;
		// The seventeenth waits for a free connection, and its signal still ends that wait.
		abort.abort();
		const outcomes = await settled;
		expect(outcomes.at(-1)).toMatchObject({ status: "rejected", reason: { reason: "timeout" } });
		expect(streamsOpen).toBe(16);
	});
});
