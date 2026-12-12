// The project's browser (the spec's "Driving apps", docs/phase-4-plan.md's step 4): a Chrome of the project's own, with
// a profile in the project's Castro folder, so logins stay, and remote debugging on a free local port, which the agent
// drives through Playwright's core library and the debugger attaches to. It runs unseen unless shown, when it starts
// again as a window on the same profile, with its tabs and cookies.
//
// It is detached from the agent that started it, found by its record, and shared by every agent of the project, each of
// which holds it while it runs; the last of them to quit stops it. Its folder in the project's Castro folder holds:
//   profile/       Chrome's profile, whose DevToolsActivePort says the port Chrome took
//   browser.json   its record: Chrome's process, its port, whether it is shown, and which Chrome it is
//   chrome.log     what Chrome wrote
//   agents/        a file per agent holding it, named by its pid
//   .lock          held while it starts, restarts or stops
import { spawn, spawnSync } from "node:child_process";
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, Cookie } from "playwright-core";
import { writeFileAtomically } from "../atomic-write.ts";
import { projectsDir } from "../editor/workspace.ts";
import { processExists } from "../processes.ts";
import { withLock } from "../tasks/lock.ts";
import { loadUnbundled } from "../unbundled.ts";
import type { ChromeProgram } from "./chrome.ts";

export interface BrowserRecord {
	/** Chrome's own process. */
	pid: number;
	/** Its remote debugging port, on 127.0.0.1. */
	port: number;
	shown: boolean;
	/** The Chrome it runs. */
	program: ChromeProgram;
	started: number;
}

export interface BrowserFolder {
	dir: string;
	profile: string;
	record: string;
	log: string;
	holders: string;
}

/** How long Chrome has to start and say its port, and to stop. */
const START_MS = 30_000;
const STOP_MS = 10_000;
/** How long connecting to a Chrome that runs may take. */
const CONNECT_MS = 10_000;
/** How long a request of Castro's own to Chrome's port has before Chrome counts as not answering. */
const ANSWER_MS = 3000;
/** The window an unseen browser lays its pages out in, as Playwright's own default viewport is near. */
const UNSEEN_WINDOW = "1280,800";

/** The project's browser's folder, in the project's Castro folder. */
export function browserFolder(projectDir: string): BrowserFolder {
	const dir = join(projectDir, "browser");
	return {
		dir,
		profile: join(dir, "profile"),
		record: join(dir, "browser.json"),
		log: join(dir, "chrome.log"),
		holders: join(dir, "agents"),
	};
}

/** The browser's record, if its Chrome still runs. */
export function liveRecord(folder: BrowserFolder): BrowserRecord | undefined {
	let record: BrowserRecord;
	try {
		record = JSON.parse(readFileSync(folder.record, "utf8")) as BrowserRecord;
	} catch {
		return undefined;
	}
	return typeof record.pid === "number" && runsProfile(record.pid, folder) ? record : undefined;
}

/** Whether a process is a Chrome running this profile, rather than another that took its pid. */
function runsProfile(pid: number, folder: BrowserFolder): boolean {
	if (!processExists(pid)) return false;
	const command = spawnSync("/bin/ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout ?? "";
	return command.includes(`--user-data-dir=${folder.profile}`);
}

/** Whether Chrome answers on its port. */
async function answers(port: number): Promise<boolean> {
	try {
		const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(ANSWER_MS) });
		return response.ok;
	} catch {
		return false;
	}
}

/** The running browser, started unseen if it does not run, with the Chrome program gives. */
export async function ensureBrowser(
	folder: BrowserFolder,
	program: () => Promise<ChromeProgram>,
): Promise<BrowserRecord> {
	const running = liveRecord(folder);
	if (running && (await answers(running.port))) return running;
	// Found before the lock, since installing Chrome for Testing takes a while.
	const chrome = await program();
	return withLock(folder.dir, async () => {
		const again = liveRecord(folder);
		if (again && (await answers(again.port))) return again;
		await stopStrays(folder);
		return startChrome(folder, chrome, { shown: false });
	});
}

/** Stops a Chrome running the profile that does not answer, or that the record lost, since the profile takes one. */
async function stopStrays(folder: BrowserFolder): Promise<void> {
	const pids = new Set<number>();
	const recorded = liveRecord(folder);
	if (recorded) pids.add(recorded.pid);
	try {
		// Chrome links SingletonLock to its host's name and its pid.
		const pid = Number(readlinkSync(join(folder.profile, "SingletonLock")).split("-").at(-1));
		if (Number.isInteger(pid) && runsProfile(pid, folder)) pids.add(pid);
	} catch {
		// No Chrome holds the profile.
	}
	await Promise.all([...pids].map((pid) => stopProcess(pid)));
}

/** Sends SIGTERM, which Chrome takes as a request to quit, and SIGKILL to one still there after a while. */
async function stopProcess(pid: number): Promise<void> {
	try {
		process.kill(pid, "SIGTERM");
	} catch {
		return;
	}
	const deadline = Date.now() + STOP_MS;
	while (processExists(pid)) {
		if (Date.now() > deadline) {
			try {
				process.kill(pid, "SIGKILL");
			} catch {}
			return;
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}

/** Starts Chrome on the profile, unseen or as a window, and records it once it says its port. */
async function startChrome(
	folder: BrowserFolder,
	program: ChromeProgram,
	{ shown }: { shown: boolean },
): Promise<BrowserRecord> {
	mkdirSync(folder.profile, { recursive: true });
	const portFile = join(folder.profile, "DevToolsActivePort");
	rmSync(portFile, { force: true });
	const args = [
		`--user-data-dir=${folder.profile}`,
		"--remote-debugging-port=0",
		"--no-first-run",
		"--no-default-browser-check",
		"--hide-crash-restore-bubble",
		// Chrome otherwise keeps the key it encrypts cookies with in your keychain, which an unseen Chrome may wait on
		// forever: Chrome for Testing asks you first, in a dialog that may not show, and a home folder other than yours, as in
		// tests, has no keychain. The profile is the project's own, in a folder only you can read.
		"--use-mock-keychain",
		// The agent's pages work alike whether or not they are in front, as in Playwright's own browsers.
		"--disable-background-timer-throttling",
		"--disable-backgrounding-occluded-windows",
		"--disable-renderer-backgrounding",
		...(shown ? [] : ["--headless", `--window-size=${UNSEEN_WINDOW}`]),
		"about:blank",
	];
	const log = openSync(folder.log, "w");
	const chrome = spawn(program.path, args, { detached: true, stdio: ["ignore", log, log] });
	closeSync(log);
	chrome.unref();
	let exited: string | undefined;
	chrome.once("exit", (code, signal) => {
		exited = signal ?? `exit code ${code}`;
	});
	chrome.once("error", (error) => {
		exited = error.message;
	});
	const deadline = Date.now() + START_MS;
	for (;;) {
		const port = Number(readText(portFile)?.split("\n")[0]);
		if (port > 0 && chrome.pid !== undefined) {
			const record: BrowserRecord = { pid: chrome.pid, port, shown, program, started: Date.now() };
			writeFileAtomically(folder.record, `${JSON.stringify(record, null, "\t")}\n`);
			return record;
		}
		if (exited !== undefined) throw new Error(`${program.name} ended as it started (${exited}): ${logTail(folder)}`);
		if (Date.now() > deadline) {
			if (chrome.pid !== undefined) await stopProcess(chrome.pid);
			throw new Error(
				`${program.name} did not open its debugging port within ${START_MS / 1000} s: ${logTail(folder)}`,
			);
		}
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

function readText(path: string): string | undefined {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return undefined;
	}
}

function logTail(folder: BrowserFolder): string {
	const lines = (readText(folder.log) ?? "").trim().split("\n");
	return lines.slice(-5).join("\n") || "it wrote nothing";
}

type Playwright = typeof import("playwright-core");

/** Connects Playwright to the browser over the Chrome DevTools Protocol. */
export function connectBrowser(record: BrowserRecord): Promise<Browser> {
	const { chromium } = loadUnbundled<Playwright>("playwright-core");
	return chromium.connectOverCDP(`http://127.0.0.1:${record.port}`, { timeout: CONNECT_MS });
}

/** The browser's own context, which holds the profile's cookies and the pages Chrome shows. */
export function profileContext(browser: Browser): BrowserContext {
	const context = browser.contexts()[0];
	if (!context) throw new Error("The browser has no context of its profile");
	return context;
}

/** What a browser restarted to show or hide it takes along: its tabs' addresses and every cookie. */
export interface Carried {
	urls: string[];
	cookies: Cookie[];
}

/**
 * Starts the browser again, shown or unseen, on the same profile, and connects to it with what it had: its cookies,
 * the session's own too, which Chrome keeps only while it runs, set before its tabs open again at their addresses.
 * Answers with the new connection, whose pages are in the order of the old ones.
 */
export async function restartBrowser(
	folder: BrowserFolder,
	browser: Browser | undefined,
	shown: boolean,
	program: () => Promise<ChromeProgram>,
): Promise<{ record: BrowserRecord; browser: Browser }> {
	const chrome = liveRecord(folder)?.program ?? (await program());
	const { record, carried } = await withLock(folder.dir, async () => {
		const running = liveRecord(folder);
		let carried: Carried = { urls: [], cookies: [] };
		if (running && browser?.isConnected()) {
			const context = profileContext(browser);
			carried = { urls: context.pages().map((page) => page.url()), cookies: await context.cookies() };
			const session = await browser.newBrowserCDPSession();
			await session.send("Browser.close").catch(() => undefined);
		}
		await stopStrays(folder);
		return { record: await startChrome(folder, chrome, { shown }), carried };
	});
	const restarted = await connectBrowser(record);
	const context = profileContext(restarted);
	if (carried.cookies.length > 0) await context.addCookies(carried.cookies).catch(() => undefined);
	const blank = context.pages()[0] ?? (await context.newPage());
	const urls = carried.urls.filter((url) => url !== "about:blank");
	for (const [index, url] of urls.entries()) {
		const page = index === 0 ? blank : await context.newPage();
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => undefined);
	}
	return { record, browser: restarted };
}

const held = new Set<string>();

/**
 * Records that this agent uses the browser, so it runs until the last agent holding it quits, as this one's exit, or
 * that of the agent a restart put in its place, which keeps its pid and finds its file, says.
 */
export function holdBrowser(folder: BrowserFolder): void {
	mkdirSync(folder.holders, { recursive: true });
	writeFileSync(join(folder.holders, String(process.pid)), "");
	releaseAtExit(folder);
}

/**
 * Has this agent let go of the browsers it held before a restart replaced its process, which kept its pid, as it exits.
 * It looks through the projects' folders rather than asking git which project this is, as it runs while the agent
 * starts.
 */
export function resumeHolding(home: string = homedir()): void {
	const projects = projectsDir(home);
	let names: string[];
	try {
		names = readdirSync(projects);
	} catch {
		return;
	}
	for (const name of names) {
		const folder = browserFolder(join(projects, name));
		if (existsSync(join(folder.holders, String(process.pid)))) releaseAtExit(folder);
	}
}

function releaseAtExit(folder: BrowserFolder): void {
	if (held.has(folder.dir)) return;
	held.add(folder.dir);
	// Synchronous, so the browser stops with an agent that exits without its shutdown.
	process.once("exit", () => releaseBrowser(folder));
}

/** Lets go of the browser, and stops it unless another agent that runs still holds it. */
export function releaseBrowser(folder: BrowserFolder, pid = process.pid): void {
	rmSync(join(folder.holders, String(pid)), { force: true });
	let others: string[] = [];
	try {
		others = readdirSync(folder.holders).filter((name) => {
			const holder = Number(name);
			if (Number.isInteger(holder) && processExists(holder)) return true;
			rmSync(join(folder.holders, name), { force: true });
			return false;
		});
	} catch {}
	if (others.length > 0) return;
	const record = liveRecord(folder);
	rmSync(folder.record, { force: true });
	if (record) {
		try {
			process.kill(record.pid, "SIGTERM");
		} catch {}
	}
}
