import { describe, expect, it } from "vitest";

import {
	isStagedVersionConflict,
	registryPropagationAttempts,
	registryPropagationDelayMs,
	releasePackage,
	runAndCapture,
	waitForAvailableVersion,
} from "../scripts/publish-registry.mjs";

type RegistryState = "missing" | "incomplete" | "available";
type PublishResult = { status: number | null; signal: string | null; output: string };

const NAME = "@nest-mcp/core";
const VERSION = "2.4.0";

// What `pnpm publish --json` printed when the 2.4.0 release was rerun while npm
// was still finalizing the version the previous attempt had published.
const STAGED_CONFLICT_OUTPUT = [
	"✔ Build complete in 199ms",
	"{",
	'  "error": {',
	'    "code": "E409",',
	'    "message": "409 Conflict - PUT https://registry.npmjs.org/@nest-mcp%2fcore - Cannot publish over previously staged version \\"2.4.0\\"."',
	"  }",
	"}",
	"",
].join("\n");

const succeeded: PublishResult = { status: 0, signal: null, output: "" };

function harness(options: { states: RegistryState[]; publishResult?: PublishResult }) {
	const states = [...options.states];
	const calls: string[] = [];
	const logs: string[] = [];
	return {
		calls,
		logs,
		run: () =>
			releasePackage({
				name: NAME,
				version: VERSION,
				readState: async () => {
					calls.push("read");
					return states.shift() ?? "available";
				},
				publish: async () => {
					calls.push("publish");
					return options.publishResult ?? succeeded;
				},
				waitForAvailable: async (name: string, version: string) => {
					calls.push(`wait ${name}@${version}`);
				},
				log: (message: string) => {
					logs.push(message);
				},
			}),
	};
}

describe("isStagedVersionConflict", () => {
	it("recognises npm refusing to publish over the staged target version", () => {
		expect(isStagedVersionConflict(STAGED_CONFLICT_OUTPUT, "2.4.0")).toBe(true);
	});

	it("recognises the refusal when the message is not JSON-escaped", () => {
		expect(
			isStagedVersionConflict(
				'npm error code E409\nnpm error 409 Conflict - PUT https://registry.npmjs.org/@nest-mcp%2fcore - Cannot publish over previously staged version "2.4.0".',
				"2.4.0",
			),
		).toBe(true);
	});

	it("ignores a staged version other than the one being published", () => {
		expect(isStagedVersionConflict(STAGED_CONFLICT_OUTPUT, "2.4.1")).toBe(false);
		expect(isStagedVersionConflict(STAGED_CONFLICT_OUTPUT, "2.4")).toBe(false);
	});

	it("ignores other publish failures", () => {
		expect(
			isStagedVersionConflict(
				'{ "error": { "code": "E403", "message": "403 Forbidden - PUT https://registry.npmjs.org/@nest-mcp%2fcore - You cannot publish over the previously published versions: 2.4.0." } }',
				"2.4.0",
			),
		).toBe(false);
		expect(
			isStagedVersionConflict(
				'{ "error": { "code": "E409", "message": "409 Conflict - PUT https://registry.npmjs.org/@nest-mcp%2fcore - Failed to save packument." } }',
				"2.4.0",
			),
		).toBe(false);
		expect(isStagedVersionConflict("", "2.4.0")).toBe(false);
	});
});

describe("waitForAvailableVersion", () => {
	it("allows twenty minutes by default", () => {
		expect(registryPropagationAttempts * registryPropagationDelayMs).toBe(20 * 60 * 1_000);
	});

	it("polls until the version is installable", async () => {
		const states: RegistryState[] = ["missing", "incomplete", "available"];
		const sleeps: number[] = [];
		await waitForAvailableVersion({
			name: NAME,
			version: VERSION,
			readState: async () => states.shift() ?? "available",
			sleep: async (delayMs: number) => {
				sleeps.push(delayMs);
			},
		});
		expect(sleeps).toEqual([5_000, 5_000]);
	});

	it("gives up after the configured wait and says how long that was", async () => {
		let reads = 0;
		await expect(
			waitForAvailableVersion({
				name: NAME,
				version: VERSION,
				readState: async () => {
					reads += 1;
					return "missing";
				},
				sleep: async () => {},
			}),
		).rejects.toThrow("@nest-mcp/core@2.4.0 did not become installable within 20 minutes");
		expect(reads).toBe(240);
	});
});

describe("releasePackage", () => {
	it("skips a version that is already installable", async () => {
		const { run, calls, logs } = harness({ states: ["available"] });
		await expect(run()).resolves.toBe("already-published");
		expect(calls).toEqual(["read"]);
		expect(logs).toEqual(["Already published: @nest-mcp/core@2.4.0"]);
	});

	it("waits for a version npm lists without a tarball instead of publishing it again", async () => {
		const { run, calls } = harness({ states: ["incomplete"] });
		await expect(run()).resolves.toBe("awaited");
		expect(calls).toEqual(["read", "wait @nest-mcp/core@2.4.0"]);
	});

	it("publishes a missing version and waits for it to become installable", async () => {
		const { run, calls } = harness({ states: ["missing"] });
		await expect(run()).resolves.toBe("published");
		expect(calls).toEqual(["read", "publish", "wait @nest-mcp/core@2.4.0"]);
	});

	it("waits when npm is still finalizing an earlier publish of the same version", async () => {
		const { run, calls, logs } = harness({
			states: ["missing"],
			publishResult: { status: 1, signal: null, output: STAGED_CONFLICT_OUTPUT },
		});
		await expect(run()).resolves.toBe("awaited");
		expect(calls).toEqual(["read", "publish", "wait @nest-mcp/core@2.4.0"]);
		expect(logs).toEqual([
			"Publishing: @nest-mcp/core@2.4.0",
			"npm is still finalizing an earlier publish; waiting for: @nest-mcp/core@2.4.0",
		]);
	});

	it("fails on any other publish failure without waiting", async () => {
		const { run, calls } = harness({
			states: ["missing"],
			publishResult: {
				status: 1,
				signal: null,
				output: '{ "error": { "code": "E403", "message": "403 Forbidden" } }',
			},
		});
		await expect(run()).rejects.toThrow("Publishing @nest-mcp/core@2.4.0 exited with status 1");
		expect(calls).toEqual(["read", "publish"]);
	});

	it("fails when the publish command is terminated", async () => {
		const { run, calls } = harness({
			states: ["missing"],
			publishResult: { status: null, signal: "SIGTERM", output: STAGED_CONFLICT_OUTPUT },
		});
		await expect(run()).rejects.toThrow("Publishing @nest-mcp/core@2.4.0 terminated with SIGTERM");
		expect(calls).toEqual(["read", "publish"]);
	});

	it("lets a rerun skip what is published and continue with the rest", async () => {
		// The state the second attempt at 2.4.0 found: the first package installable,
		// the second staged (reported as missing), the others not published yet.
		const registry = new Map<string, RegistryState>([
			["@nest-mcp/conformance", "available"],
			["@nest-mcp/core", "missing"],
			["@nest-mcp/client", "missing"],
		]);
		const staged = new Set(["@nest-mcp/core"]);
		const published: string[] = [];
		const outcomes: string[] = [];
		for (const name of registry.keys()) {
			outcomes.push(
				await releasePackage({
					name,
					version: VERSION,
					readState: async (packageName: string) => registry.get(packageName) ?? "missing",
					publish: async () => {
						if (staged.has(name)) {
							return { status: 1, signal: null, output: STAGED_CONFLICT_OUTPUT };
						}
						published.push(name);
						return succeeded;
					},
					waitForAvailable: async (packageName: string) => {
						registry.set(packageName, "available");
					},
					log: () => {},
				}),
			);
		}
		expect(outcomes).toEqual(["already-published", "awaited", "published"]);
		expect(published).toEqual(["@nest-mcp/client"]);
		expect([...registry.values()]).toEqual(["available", "available", "available"]);
	});
});

describe("runAndCapture", () => {
	it("passes output through and returns it with the exit status", async () => {
		const stdout: string[] = [];
		const stderr: string[] = [];
		const result = await runAndCapture(
			process.execPath,
			["-e", 'process.stdout.write("built\\n"); process.stderr.write("E409\\n"); process.exit(3);'],
			{
				stdout: { write: (chunk: Buffer) => stdout.push(chunk.toString("utf8")) },
				stderr: { write: (chunk: Buffer) => stderr.push(chunk.toString("utf8")) },
			},
		);
		expect(result.status).toBe(3);
		expect(result.signal).toBeNull();
		expect(result.output).toContain("built\n");
		expect(result.output).toContain("E409\n");
		expect(stdout.join("")).toBe("built\n");
		expect(stderr.join("")).toBe("E409\n");
	});

	it("rejects when the command cannot be started", async () => {
		await expect(
			runAndCapture("nest-mcp-command-that-does-not-exist", [], {
				stdout: { write: () => {} },
				stderr: { write: () => {} },
			}),
		).rejects.toThrow("ENOENT");
	});
});
