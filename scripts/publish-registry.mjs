import { spawn } from "node:child_process";

// npm stages a version published through trusted publishing before it becomes
// installable. Releasing 2.4.0 saw about nine minutes per package, so the wait
// allows twenty: 240 checks, five seconds apart.
export const registryPropagationAttempts = 240;
export const registryPropagationDelayMs = 5_000;

const stagedVersionPattern = /Cannot publish over previously staged version \\?"([^"\\]+)\\?"/gu;
const conflictPattern = /\bE409\b|\b409 Conflict\b/u;

/**
 * npm answers a publish with `E409 Cannot publish over previously staged
 * version "x"` while it is still finalizing an earlier publish of that version.
 * The public registry reports such a version as missing, so a rerun cannot see
 * it beforehand and only learns about it from this refusal.
 *
 * @param {string} output Everything the publish command wrote.
 * @param {string} version The version being published.
 * @returns {boolean}
 */
export function isStagedVersionConflict(output, version) {
	if (typeof output !== "string" || !conflictPattern.test(output)) return false;
	return [...output.matchAll(stagedVersionPattern)].some(([, staged]) => staged === version);
}

/**
 * @param {object} options
 * @param {string} options.name
 * @param {string} options.version
 * @param {(name: string, version: string) => Promise<"missing" | "incomplete" | "available">} options.readState
 * @param {(delayMs: number) => Promise<void>} [options.sleep]
 * @param {number} [options.attempts]
 * @param {number} [options.delayMs]
 * @returns {Promise<void>}
 */
export async function waitForAvailableVersion({
	name,
	version,
	readState,
	sleep = delay,
	attempts = registryPropagationAttempts,
	delayMs = registryPropagationDelayMs,
}) {
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		if ((await readState(name, version)) === "available") return;
		await sleep(delayMs);
	}
	throw new Error(
		`${name}@${version} did not become installable within ${formatDuration(attempts * delayMs)}`,
	);
}

/**
 * Decide what one package needs and do it. A version that is already
 * installable is skipped, one npm is still finalizing is awaited, and anything
 * else is published and then awaited. A rerun therefore continues where the
 * previous run stopped.
 *
 * @param {object} options
 * @param {string} options.name
 * @param {string} options.version
 * @param {(name: string, version: string) => Promise<"missing" | "incomplete" | "available">} options.readState
 * @param {() => Promise<{ status: number | null, signal: string | null, output: string }>} options.publish
 * @param {(name: string, version: string) => Promise<void>} options.waitForAvailable
 * @param {(message: string) => void} [options.log]
 * @returns {Promise<"already-published" | "awaited" | "published">}
 */
export async function releasePackage({
	name,
	version,
	readState,
	publish,
	waitForAvailable,
	log = console.log,
}) {
	const state = await readState(name, version);
	if (state === "available") {
		log(`Already published: ${name}@${version}`);
		return "already-published";
	}
	if (state === "incomplete") {
		log(`Waiting for npm to finish publishing: ${name}@${version}`);
		await waitForAvailable(name, version);
		return "awaited";
	}

	log(`Publishing: ${name}@${version}`);
	const result = await publish();
	if (result.signal !== null) {
		throw new Error(`Publishing ${name}@${version} terminated with ${result.signal}`);
	}
	if (result.status === 0) {
		await waitForAvailable(name, version);
		return "published";
	}
	if (isStagedVersionConflict(result.output, version)) {
		log(`npm is still finalizing an earlier publish; waiting for: ${name}@${version}`);
		await waitForAvailable(name, version);
		return "awaited";
	}
	throw new Error(`Publishing ${name}@${version} exited with status ${result.status ?? "unknown"}`);
}

/**
 * Run a command, pass its output through as it arrives, and keep a copy so the
 * caller can tell why it failed.
 *
 * @param {string} command
 * @param {ReadonlyArray<string>} args
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {{ write(chunk: Buffer): unknown }} [options.stdout]
 * @param {{ write(chunk: Buffer): unknown }} [options.stderr]
 * @returns {Promise<{ status: number | null, signal: string | null, output: string }>}
 */
export function runAndCapture(
	command,
	args,
	{ cwd, env, stdout = process.stdout, stderr = process.stderr } = {},
) {
	return new Promise((resolveResult, rejectResult) => {
		const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
		const chunks = [];
		child.stdout.on("data", (chunk) => {
			chunks.push(chunk);
			stdout.write(chunk);
		});
		child.stderr.on("data", (chunk) => {
			chunks.push(chunk);
			stderr.write(chunk);
		});
		child.once("error", rejectResult);
		child.once("close", (status, signal) => {
			resolveResult({ status, signal, output: Buffer.concat(chunks).toString("utf8") });
		});
	});
}

function delay(delayMs) {
	return new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs));
}

function formatDuration(durationMs) {
	const seconds = Math.round(durationMs / 1_000);
	if (seconds % 60 !== 0) return `${seconds} seconds`;
	const minutes = seconds / 60;
	return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}
