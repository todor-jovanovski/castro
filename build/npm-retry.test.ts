import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { failedOnNetwork, runWithRetries } from "./npm-retry.ts";

const SCRIPT = resolve(import.meta.dirname, "npm-retry.ts");

/** What npm wrote to stderr when the registry's idle timeout failed CI's install. */
const IDLE_TIMEOUT = `npm warn deprecated node-domexception@1.0.0: Use your platform's native DOMException instead
npm error code EIDLETIMEOUT
npm error Idle timeout reached for host \`registry.npmjs.org:443\`
npm error A complete log of this run can be found in: /Users/runner/.npm/_logs/2026-12-02T15_46_05_447Z-debug-0.log
`;

/** What npm wrote when the registry answered a request for a package's attestations with something other than JSON. */
const GARBLED = `npm error code FETCH_ERROR
npm error errno FETCH_ERROR
npm error invalid json response body at https://registry.npmjs.org/-/npm/v1/attestations/@smithy%2fcore@3.41.1 reason: Unexpected token 'O', "OK
npm error " is not valid JSON
`;

describe("whether npm failed on the network", () => {
	it("says so for a timeout, a lost connection or a registry's error", () => {
		expect(failedOnNetwork(IDLE_TIMEOUT)).toBe(true);
		expect(failedOnNetwork("npm error code ECONNRESET\nnpm error network aborted\n")).toBe(true);
		expect(failedOnNetwork("npm error code E503\nnpm error 503 Service Unavailable - GET https://registry\n")).toBe(
			true,
		);
		expect(failedOnNetwork(GARBLED)).toBe(true);
	});

	it("does not for what npm installs", () => {
		expect(failedOnNetwork("npm error code EUSAGE\nnpm error `npm ci` can only install packages when ...\n")).toBe(
			false,
		);
		expect(failedOnNetwork("npm error code EINTEGRITY\nnpm error sha512-... integrity checksum failed\n")).toBe(false);
		expect(failedOnNetwork("npm error code E404\nnpm error 404 Not Found - GET https://registry\n")).toBe(false);
		expect(failedOnNetwork("")).toBe(false);
	});
});

describe("an npm command the network fails", () => {
	afterEach(() => vi.restoreAllMocks());

	/** Runs an npm that ends each attempt as the next of outcomes says: "ok", or an error code. */
	async function run(outcomes: string[]) {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const npm = vi.fn(async (_args: string[]) => {
			const outcome = outcomes[npm.mock.calls.length - 1];
			return outcome === "ok" ? { code: 0, stderr: "" } : { code: 1, stderr: `npm error code ${outcome}\n` };
		});
		const code = await runWithRetries(["ci", "--ignore-scripts"], npm, [0, 0]);
		return { code, attempts: npm.mock.calls.map(([args]) => args.join(" ")), warnings: log.mock.calls.flat() };
	}

	it("runs again until it passes", async () => {
		const result = await run(["EIDLETIMEOUT", "FETCH_ERROR", "ok"]);
		expect(result.code).toBe(0);
		expect(result.attempts).toEqual(["ci --ignore-scripts", "ci --ignore-scripts", "ci --ignore-scripts"]);
		expect(result.warnings).toHaveLength(2);
		expect(result.warnings[0]).toContain("::warning::npm ci --ignore-scripts failed on the network");
	});

	it("fails once it has used its attempts", async () => {
		const result = await run(["ECONNRESET", "ETIMEDOUT", "E503", "ok"]);
		expect(result.code).toBe(1);
		expect(result.attempts).toHaveLength(3);
	});

	it("stops at a failure that is not the network's", async () => {
		const result = await run(["ECONNRESET", "EUSAGE", "ok"]);
		expect(result.code).toBe(1);
		expect(result.attempts).toHaveLength(2);
	});
});

describe("the script", () => {
	let folder: string | undefined;
	afterEach(() => {
		if (folder) rmSync(folder, { recursive: true, force: true });
		folder = undefined;
	});

	/** Runs the script with an npm on the PATH that notes its arguments and then does what body says. */
	function run(body: string) {
		folder = mkdtempSync(join(tmpdir(), "castro-npm-retry-"));
		const calls = join(folder, "calls");
		writeFileSync(join(folder, "npm"), `#!/bin/sh\necho "$*" >> "${calls}"\n${body}\n`, { mode: 0o755 });
		const result = spawnSync(process.execPath, [SCRIPT, "ci", "--ignore-scripts"], {
			encoding: "utf8",
			env: { ...process.env, PATH: `${folder}:${process.env.PATH}` },
		});
		return { ...result, calls: readFileSync(calls, "utf8").trim().split("\n") };
	}

	it("runs npm with its arguments and passes its output on", () => {
		const result = run('echo "added 1 package"');
		expect(result.status).toBe(0);
		expect(result.calls).toEqual(["ci --ignore-scripts"]);
		expect(result.stdout).toBe("added 1 package\n");
	});

	it("fails at once, as npm did, on anything but the network", () => {
		const result = run('echo "npm error code EUSAGE" >&2; exit 3');
		expect(result.status).toBe(3);
		expect(result.calls).toEqual(["ci --ignore-scripts"]);
		expect(result.stdout).not.toContain("::warning::");
		expect(result.stderr).toContain("npm error code EUSAGE");
	});
});
