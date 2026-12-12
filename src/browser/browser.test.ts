import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { type BrowserFolder, browserFolder, liveRecord, releaseBrowser } from "./browser.ts";

const started: ChildProcess[] = [];
let dir: string | undefined;

/** A process that runs until it is stopped, with these arguments, as Chrome's main process runs with its profile. */
function running(...args: string[]): ChildProcess {
	const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "--", ...args], { stdio: "ignore" });
	started.push(child);
	return child;
}

function ended(child: ChildProcess): Promise<void> {
	return new Promise((resolve) => {
		if (child.exitCode !== null || child.signalCode !== null) return resolve();
		child.once("exit", () => resolve());
	});
}

/** A browser folder whose record names a stand-in for Chrome, held by these agents. */
async function heldBrowser(holders: number[]): Promise<{ folder: BrowserFolder; chrome: ChildProcess }> {
	dir = mkdtempSync(join(tmpdir(), "castro-browser-"));
	const folder = browserFolder(dir);
	const chrome = running(`--user-data-dir=${folder.profile}`);
	await new Promise((resolve) => chrome.once("spawn", resolve));
	mkdirSync(folder.holders, { recursive: true });
	for (const holder of holders) writeFileSync(join(folder.holders, String(holder)), "");
	writeFileSync(
		folder.record,
		JSON.stringify({ pid: chrome.pid, port: 1, shown: false, program: { path: "chrome", name: "Chrome" }, started: 0 }),
	);
	return { folder, chrome };
}

afterEach(() => {
	for (const child of started.splice(0)) child.kill("SIGKILL");
	if (dir) rmSync(dir, { recursive: true, force: true });
	dir = undefined;
});

describe("the project's browser", () => {
	test("runs on while another agent that runs holds it", async () => {
		const other = running();
		await new Promise((resolve) => other.once("spawn", resolve));
		const { folder, chrome } = await heldBrowser([process.pid, Number(other.pid)]);
		releaseBrowser(folder);
		expect(existsSync(join(folder.holders, String(process.pid)))).toBe(false);
		expect(liveRecord(folder)?.pid).toBe(chrome.pid);
	});

	test("stops once the last agent holding it lets go, whatever agents that are gone left behind", async () => {
		const { folder, chrome } = await heldBrowser([process.pid, 999_999]);
		releaseBrowser(folder);
		await ended(chrome);
		expect(chrome.signalCode).toBe("SIGTERM");
		expect(existsSync(folder.record)).toBe(false);
		expect(existsSync(join(folder.holders, "999999"))).toBe(false);
	});

	test("has no record of a process that is not Chrome on its profile, as one that took a gone Chrome's pid", async () => {
		const { folder } = await heldBrowser([]);
		const stranger = running("--user-data-dir=/elsewhere");
		await new Promise((resolve) => stranger.once("spawn", resolve));
		writeFileSync(folder.record, JSON.stringify({ pid: stranger.pid, port: 1 }));
		expect(liveRecord(folder)).toBeUndefined();
	});
});
