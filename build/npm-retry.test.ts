import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { failedOnNetwork } from "./npm-retry.ts";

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

describe("an npm command in CI", () => {
	let folder: string | undefined;
	afterEach(() => {
		if (folder) rmSync(folder, { recursive: true, force: true });
		folder = undefined;
	});

	/** Runs the script with an npm that ends each run as the next of outcomes says: "ok", or an error code. */
	function run(outcomes: string[]) {
		folder = mkdtempSync(join(tmpdir(), "castro-npm-retry-"));
		const calls = join(folder, "calls");
		writeFileSync(join(folder, "outcomes"), `${outcomes.join("\n")}\n`);
		writeFileSync(calls, "");
		writeFileSync(
			join(folder, "npm"),
			`#!/bin/sh
echo "$*" >> "${calls}"
outcome=$(sed -n "$(wc -l < "${calls}" | tr -d ' ')p" "${join(folder, "outcomes")}")
if [ "$outcome" = ok ]; then echo "added 1 package"; exit 0; fi
echo "npm error code $outcome" >&2
exit 1
`,
			{ mode: 0o755 },
		);
		const result = spawnSync(process.execPath, [SCRIPT, "ci", "--ignore-scripts"], {
			encoding: "utf8",
			env: { ...process.env, PATH: `${folder}:${process.env.PATH}` },
		});
		return { ...result, calls: readFileSync(calls, "utf8").trim().split("\n") };
	}

	it("runs once more after failing on the network", () => {
		const result = run(["EIDLETIMEOUT", "ok"]);
		expect(result.status).toBe(0);
		expect(result.calls).toEqual(["ci --ignore-scripts", "ci --ignore-scripts"]);
		expect(result.stdout).toContain("::warning::npm ci --ignore-scripts failed on the network, so it runs once more");
		expect(result.stderr).toContain("npm error code EIDLETIMEOUT");
	});

	it("fails when the network fails it twice", () => {
		const result = run(["ECONNRESET", "ETIMEDOUT", "ok"]);
		expect(result.status).toBe(1);
		expect(result.calls).toHaveLength(2);
	});

	it("fails at once on anything else", () => {
		const result = run(["EUSAGE", "ok"]);
		expect(result.status).toBe(1);
		expect(result.calls).toEqual(["ci --ignore-scripts"]);
		expect(result.stdout).not.toContain("::warning::");
	});
});
