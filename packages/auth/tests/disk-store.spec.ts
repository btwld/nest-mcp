import { readdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { McpDiskOAuthStore } from "../src/stores/index.ts";

function byKey(a: { readonly key: string }, b: { readonly key: string }): number {
	return a.key.localeCompare(b.key);
}

describe("McpDiskOAuthStore", () => {
	let dir: string;
	let clock: number;
	let store: McpDiskOAuthStore;

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "nest-mcp-oauth-disk-"));
		clock = 1_000;
		store = new McpDiskOAuthStore({ directory: dir, now: () => clock });
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it("lists live records by index tag", async () => {
		await store.set("k:1", "one", { ttlSeconds: 60, index: "tag-a" });
		await store.set("k:2", "two", { ttlSeconds: 10, index: "tag-a" });
		expect(await store.setIfAbsent("k:3", "three", { ttlSeconds: 60, index: "tag-a" })).toBe(true);
		await store.set("k:4", "four", { ttlSeconds: 60, index: "tag-b" });
		await store.set("k:5", "five", { ttlSeconds: 60 });
		expect([...(await store.listByIndex("tag-a"))].toSorted(byKey)).toEqual([
			{ key: "k:1", value: "one" },
			{ key: "k:2", value: "two" },
			{ key: "k:3", value: "three" },
		]);
		await store.delete("k:1");
		await store.take("k:3");
		clock += 10_001;
		expect(await store.listByIndex("tag-a")).toEqual([]);
		expect(await store.listByIndex("tag-b")).toEqual([{ key: "k:4", value: "four" }]);
	});

	it("round-trips values and expires by TTL", async () => {
		await store.set("nest-mcp.oauth.v1:i:grant:g1", "value", { ttlSeconds: 10 });
		expect(await store.get("nest-mcp.oauth.v1:i:grant:g1")).toBe("value");
		clock += 10_001;
		expect(await store.get("nest-mcp.oauth.v1:i:grant:g1")).toBeUndefined();
	});

	it("takes each record atomically exactly once under contention", async () => {
		await store.set("nest-mcp.oauth.v1:i:code:c1", "one-shot", { ttlSeconds: 60 });
		const results = await Promise.all(
			Array.from({ length: 20 }, async () => store.take("nest-mcp.oauth.v1:i:code:c1")),
		);
		expect(results.filter((value) => value === "one-shot")).toHaveLength(1);
		expect(results.filter((value) => value === undefined)).toHaveLength(19);
	});

	it("setIfAbsent refuses a live record and replaces an expired one", async () => {
		expect(await store.setIfAbsent("k", "first", { ttlSeconds: 5 })).toBe(true);
		expect(await store.setIfAbsent("k", "second", { ttlSeconds: 5 })).toBe(false);
		expect(await store.get("k")).toBe("first");
		clock += 6_000;
		expect(await store.setIfAbsent("k", "third", { ttlSeconds: 5 })).toBe(true);
		expect(await store.get("k")).toBe("third");
	});

	it("maps distinct keys to distinct files (no sanitizer collisions)", async () => {
		await store.set("a/b:c", "x", { ttlSeconds: 60 });
		await store.set("a_b_c", "y", { ttlSeconds: 60 });
		expect(await store.get("a/b:c")).toBe("x");
		expect(await store.get("a_b_c")).toBe("y");
	});

	it("does not escape its directory for traversal-shaped keys", async () => {
		await store.set("../../etc/passwd", "trapped", { ttlSeconds: 60 });
		expect(await store.get("../../etc/passwd")).toBe("trapped");
	});

	it("setIfAbsent yields a single winner under concurrency", async () => {
		const results = await Promise.all(
			Array.from({ length: 25 }, async (_unused, index) =>
				store.setIfAbsent("contended", `writer-${String(index)}`, { ttlSeconds: 60 }),
			),
		);
		expect(results.filter((won) => won)).toHaveLength(1);
		// The surviving value belongs to the single winner.
		const stored = await store.get("contended");
		expect(stored).toMatch(/^writer-\d+$/);
	});

	it("setIfAbsent yields a single winner when instances replace the same expired record", async () => {
		// Separate instances share the directory but not the in-process key lock,
		// which is how separate processes behave.
		const instances = Array.from(
			{ length: 8 },
			() => new McpDiskOAuthStore({ directory: dir, now: () => clock }),
		);
		for (let round = 0; round < 25; round += 1) {
			const key = `expired-${String(round)}`;
			expect(await store.setIfAbsent(key, "stale", { ttlSeconds: 1 })).toBe(true);
			clock += 2_000;
			const results = await Promise.all(
				instances.map(async (instance, index) =>
					instance.setIfAbsent(key, `writer-${String(index)}`, { ttlSeconds: 60 }),
				),
			);
			expect(results.filter((won) => won)).toHaveLength(1);
			const winner = results.indexOf(true);
			expect(await store.get(key)).toBe(`writer-${String(winner)}`);
		}
		expect((await readdir(dir)).filter((name) => !name.endsWith(".rec"))).toEqual([]);
	});

	it("does not remove a live replacement when an expired read races with it", async () => {
		const other = new McpDiskOAuthStore({ directory: dir, now: () => clock });
		for (let round = 0; round < 25; round += 1) {
			const key = `raced-${String(round)}`;
			await store.set(key, "stale", { ttlSeconds: 1 });
			clock += 2_000;
			const [, replaced] = await Promise.all([
				store.get(key),
				other.setIfAbsent(key, "fresh", { ttlSeconds: 60 }),
			]);
			// Whenever the writer reports success, its record must still be there.
			if (replaced) expect(await store.get(key)).toBe("fresh");
		}
	});

	it("sweeps a reclaim lock orphaned by a crashed holder only after the grace period", async () => {
		const graced = new McpDiskOAuthStore({
			directory: dir,
			now: () => Date.now() + clock,
			orphanGraceMs: 60_000,
		});
		await graced.set("locked", "stale", { ttlSeconds: 1 });
		const record = (await readdir(dir)).find((name) => name.endsWith(".rec"));
		expect(record).toBeDefined();
		const lock = join(dir, `${String(record)}.reclaim`);
		await writeFile(lock, "");
		clock += 2_000;

		// A held lock fails closed: the expired record is neither replaced nor removed.
		expect(await graced.setIfAbsent("locked", "fresh", { ttlSeconds: 60 })).toBe(false);
		await graced.sweep();
		expect(await readdir(dir)).toContain(`${String(record)}.reclaim`);

		clock += 61_000;
		await graced.sweep();
		expect(await readdir(dir)).not.toContain(`${String(record)}.reclaim`);
		expect(await graced.setIfAbsent("locked", "fresh", { ttlSeconds: 60 })).toBe(true);
		expect(await graced.get("locked")).toBe("fresh");
	});

	it("creates owner-only files and directory", async () => {
		await store.set("k", "v", { ttlSeconds: 60 });
		const dirMode = (await stat(dir)).mode & 0o777;
		expect(dirMode & 0o077).toBe(0); // no group/other access
		const files = (await readdir(dir)).filter((name) => name.endsWith(".rec"));
		expect(files.length).toBeGreaterThan(0);
		for (const name of files) {
			const fileMode = (await stat(join(dir, name))).mode & 0o777;
			expect(fileMode & 0o077).toBe(0);
		}
	});

	it("sweeps expired records", async () => {
		await store.set("k1", "a", { ttlSeconds: 5 });
		await store.set("k2", "b", { ttlSeconds: 5_000 });
		clock += 6_000;
		await store.sweep();
		expect(await store.get("k1")).toBeUndefined();
		expect(await store.get("k2")).toBe("b");
	});
});
