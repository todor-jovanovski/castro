// The agent's ui tool (the spec's "Driving apps", docs/phase-4-plan.md's step 4): it drives the project's browser
// (src/browser/browser.ts) through Playwright's core library, connected over the Chrome DevTools Protocol. The page reads
// as Playwright's snapshot for AI, a tree of elements with references, and actions name an element by its reference,
// waiting until it can be acted on, as Playwright does; an action answers with what it changed on the page, so the
// agent sees the effect without the whole page again. The console's messages and the failed requests of the agent's
// pages gather until it asks for them.
//
// The agent has a page of its own, the tab it opened or went to, and follows the tabs its actions open; the connection
// and what the agent gathered live at module level, so they outlive the extension runtime pi rebuilds on /reload.
import { resolve } from "node:path";
import {
	type AgentToolResult,
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	type ExtensionAPI,
	type ExtensionContext,
	formatDimensionNote,
	resizeImage,
	type ToolDefinition,
	truncateHead,
} from "@earendil-works/pi-coding-agent";
import type { Browser, ConsoleMessage, Dialog, Locator, Page, Request, Response } from "playwright-core";
import { Type } from "typebox";
import {
	type BrowserFolder,
	type BrowserRecord,
	browserFolder,
	connectBrowser,
	ensureBrowser,
	holdBrowser,
	liveRecord,
	profileContext,
	restartBrowser,
	resumeHolding,
} from "../browser/browser.ts";
import { chromeProgram } from "../browser/chrome.ts";
import { snapshotChange } from "../browser/snapshot.ts";
import { ensureProjectDir, folderOnly, type Workspace, workspaceOf } from "../editor/workspace.ts";
import { log } from "../log.ts";
import { hasPhoneApp } from "../phone/phone-apps.ts";
import { Phones } from "../phone/phone-ui.ts";

type Action = "open" | "look" | "act" | "screenshot" | "logs" | "evaluate" | "show" | "hide" | "devices";
type Gesture =
	| "click"
	| "double-click"
	| "right-click"
	| "hover"
	| "type"
	| "press"
	| "select"
	| "check"
	| "uncheck"
	| "scroll"
	| "upload"
	| "drag"
	| "back"
	| "forward"
	| "reload"
	| "long-press";

const GESTURES: Gesture[] = [
	"click",
	"double-click",
	"right-click",
	"hover",
	"type",
	"press",
	"select",
	"check",
	"uncheck",
	"scroll",
	"upload",
	"drag",
	"back",
	"forward",
	"reload",
];
/** The gestures that need an element. */
const ON_ELEMENT = new Set<Gesture>([
	"click",
	"double-click",
	"right-click",
	"hover",
	"type",
	"select",
	"check",
	"uncheck",
	"upload",
	"drag",
]);

/** How long an action waits for its element to be ready, and a look for its text, by default. */
const ACTION_SECONDS = 10;
/** How long an action waits for the requests it started, and a navigation, before it answers. */
const SETTLE_MS = 5000;
/** How many log entries are kept between asks, the oldest dropped first. */
const LOG_ENTRIES = 500;
/** How much of one log entry, and of an evaluated value, an answer gives. */
const ENTRY_CHARS = 1000;
const VALUE_CHARS = 20_000;

const BROWSER_ACTIONS: Action[] = ["open", "look", "act", "screenshot", "logs", "evaluate", "show", "hide"];
const BROWSER_ACTIONS_TEXT =
	"open: an address, or another tab; look: the page as a tree of elements with references; act: on an element by its reference, or on the page; screenshot: an image of the page or an element; logs: console messages and failed requests since you last asked; evaluate: JavaScript in the page; show: the browser as a window the user sees; hide: make it unseen again";
const PHONE_ACTIONS_TEXT =
	"; devices: the emulators, simulators and phones, or with device, start an emulator or simulator that is off. With device, open, look, act, screenshot and logs work on that phone's screen instead of the browser: open starts app or opens url as a deep link, and logs gives the app's log since you last asked";

const commonParameters = {
	url: Type.Optional(
		Type.String({ description: "open: the address, as http://localhost:5173/login; localhost:5173 works too" }),
	),
	tab: Type.Optional(
		Type.Integer({ minimum: 1, description: "open: go to this tab, by its number in look's list, or open url in it" }),
	),
	newTab: Type.Optional(Type.Boolean({ description: "open: open url in a new tab" })),
	ref: Type.Optional(
		Type.String({
			description:
				"act, screenshot, look: an element's reference, as e5, from the last look or act; look gives that element's part of the page",
		}),
	),
	do: Type.Optional(
		Type.Unsafe<Gesture>({
			type: "string",
			enum: GESTURES,
			description:
				"act: what to do; type replaces the element's text with text, press presses keys (on the element, or the page without ref), select chooses values, upload sets files, drag drops the element on to, scroll brings the element into view or scrolls the page",
		}),
	),
	text: Type.Optional(
		Type.String({
			description:
				"act type: the text; act press: keys, as Enter, Escape, Control+A or ArrowDown; look: wait until the page shows this text",
		}),
	),
	values: Type.Optional(
		Type.Array(Type.String(), {
			description: "act select: the options, by value or label; act upload: the files, relative to the working folder",
		}),
	),
	to: Type.Optional(Type.String({ description: "act drag: the reference of the element to drop on" })),
	submit: Type.Optional(Type.Boolean({ description: "act type: press Enter after typing" })),
	direction: Type.Optional(
		Type.Unsafe<"down" | "up" | "top" | "bottom">({
			type: "string",
			enum: ["down", "up", "top", "bottom"],
			description: "act scroll without ref: which way to scroll the page, down a screen by default",
		}),
	),
	dialog: Type.Optional(
		Type.Unsafe<"accept" | "dismiss">({
			type: "string",
			enum: ["accept", "dismiss"],
			description: "act, open: what to do with alerts, confirms and prompts the action opens, accept by default",
		}),
	),
	expression: Type.Optional(
		Type.String({
			description:
				"evaluate: a JavaScript expression, or a function's source, run in the page; its value comes back as JSON, a promise's once it settles",
		}),
	),
	full: Type.Optional(Type.Boolean({ description: "screenshot: the whole page rather than what the window shows" })),
	timeout: Type.Optional(
		Type.Number({
			description: `act: seconds to wait for the element, ${ACTION_SECONDS} by default; look with text: seconds to wait for it`,
		}),
	),
};

const browserParameters = Type.Object({
	action: Type.Unsafe<Action>({ type: "string", enum: BROWSER_ACTIONS, description: BROWSER_ACTIONS_TEXT }),
	...commonParameters,
});

/** The ui tool's parameters in a project with a phone app, which reach its emulators, simulators and phones too. */
const phoneParameters = Type.Object({
	action: Type.Unsafe<Action>({
		type: "string",
		enum: [...BROWSER_ACTIONS, "devices"],
		description: `${BROWSER_ACTIONS_TEXT}${PHONE_ACTIONS_TEXT}`,
	}),
	...commonParameters,
	do: Type.Optional(
		Type.Unsafe<Gesture>({
			type: "string",
			enum: [...GESTURES, "long-press"],
			description:
				"act: what to do; type replaces the element's text with text, press presses keys (on the element, or the page without ref), select chooses values, upload sets files, drag drops the element on to, scroll brings the element into view or scrolls the page; on a phone: click, double-click, long-press, type, press (Enter, Back, Home), scroll, back, check and uncheck",
		}),
	),
	direction: Type.Optional(
		Type.Unsafe<"down" | "up" | "top" | "bottom" | "left" | "right">({
			type: "string",
			enum: ["down", "up", "top", "bottom", "left", "right"],
			description: "act scroll: which way to scroll the page, or on a phone the screen or ref, down by default",
		}),
	),
	device: Type.Optional(
		Type.String({
			description:
				"An emulator, simulator or phone, by its id or name from devices; with it, the action works on that phone",
		}),
	),
	app: Type.Optional(
		Type.String({
			description:
				"With device: the app, by its Android package or iOS bundle id; open starts it, open with url opens the link in it, logs reads its log",
		}),
	),
});

type UiParams = Parameters<ToolDefinition<typeof phoneParameters>["execute"]>[1];

interface LogEntry {
	page: Page;
	kind: "error" | "warning" | "message" | "failed";
	text: string;
	/** How often it came. */
	times: number;
}

/** The agent's browser: its connection, its own page, what it last saw of each page, and what gathered in the logs. */
const shared: {
	folder?: BrowserFolder;
	browser?: Browser;
	record?: BrowserRecord;
	page?: Page;
	/** The address of the agent's page, to find it again after the connection was lost. */
	address?: string;
	snapshots: WeakMap<Page, { url: string; text: string }>;
	/** The agent's pages, whose logs it gets and whose dialogs it answers. */
	watched: WeakSet<Page>;
	logs: LogEntry[];
	dropped: number;
	/** What the logs gathered since an answer last said so. */
	unsaid: { errors: number; warnings: number; failed: number };
	/** What an action under way does with dialogs, and what it met. */
	acting?: { dialog: "accept" | "dismiss"; met: string[]; opened: Page[] };
	queue: Promise<unknown>;
} = {
	snapshots: new WeakMap(),
	watched: new WeakSet(),
	logs: [],
	dropped: 0,
	unsaid: { errors: 0, warnings: 0, failed: 0 },
	queue: Promise.resolve(),
};

function text(value: string): AgentToolResult<undefined> {
	return { content: [{ type: "text", text: value }], details: undefined };
}

/** The workspace of a folder, or the folder alone outside git. */
export function workspaceFor(cwd: string): Workspace {
	try {
		return workspaceOf(cwd);
	} catch {
		return folderOnly(cwd);
	}
}

/** The project's browser's folder, for a folder of the project. */
export function projectBrowserFolder(cwd: string): BrowserFolder {
	return browserFolder(ensureProjectDir(workspaceFor(cwd)));
}

function addLog(page: Page, kind: LogEntry["kind"], entry: string): void {
	const text = entry.length > ENTRY_CHARS ? `${entry.slice(0, ENTRY_CHARS)}…` : entry;
	// A page that tries something again and again would push everything else out.
	const same = shared.logs.find((it) => it.page === page && it.text === text);
	if (same) same.times += 1;
	else shared.logs.push({ page, kind, text, times: 1 });
	if (shared.logs.length > LOG_ENTRIES) {
		shared.logs.shift();
		shared.dropped += 1;
	}
	if (kind === "error") shared.unsaid.errors += 1;
	else if (kind === "warning") shared.unsaid.warnings += 1;
	else if (kind === "failed") shared.unsaid.failed += 1;
}

function consoleEntry(page: Page, message: ConsoleMessage): void {
	const type = message.type();
	// Chrome's own line for a request that failed, which the request's entry says better.
	if (type === "error" && message.text().startsWith("Failed to load resource: ")) return;
	const where = message.location();
	const at = where.url ? ` (${where.url}:${where.lineNumber + 1})` : "";
	const kind = type === "error" ? "error" : type === "warning" ? "warning" : "message";
	addLog(page, kind, `console.${type}: ${message.text()}${at}`);
}

function failedEntry(page: Page, request: Request): void {
	addLog(page, "failed", `${request.method()} ${request.url()} failed: ${request.failure()?.errorText ?? "no answer"}`);
}

function responseEntry(page: Page, response: Response): void {
	if (response.status() < 400) return;
	const request = response.request();
	addLog(
		page,
		"failed",
		`${request.method()} ${response.url()} answered ${response.status()} ${response.statusText()}`,
	);
}

/** Makes a page the agent's: its logs gather, and the tabs it opens become the agent's too. */
function watch(page: Page): void {
	if (shared.watched.has(page)) return;
	shared.watched.add(page);
	page.on("console", (message) => consoleEntry(page, message));
	page.on("pageerror", (error) => addLog(page, "error", `uncaught ${error.stack?.split("\n")[0] ?? error.message}`));
	page.on("requestfailed", (request) => failedEntry(page, request));
	page.on("response", (response) => responseEntry(page, response));
	page.on("popup", (popup) => {
		watch(popup);
		shared.acting?.opened.push(popup);
	});
	page.on("close", () => {
		if (shared.page !== page) return;
		shared.page = undefined;
	});
}

/**
 * Answers the dialogs of the agent's pages: as the action under way asks, or, in an unseen browser, accepted, as no one
 * else could answer them; a shown browser's are the user's to answer. Others' pages are left to their agents.
 */
async function onDialog(dialog: Dialog): Promise<void> {
	const page = dialog.page();
	if (!page || !shared.watched.has(page)) return;
	const said = `${dialog.type()} "${dialog.message()}"`;
	if (shared.acting) {
		shared.acting.met.push(`A ${said} was ${shared.acting.dialog === "accept" ? "accepted" : "dismissed"}.`);
		await (shared.acting.dialog === "accept" ? dialog.accept() : dialog.dismiss()).catch(() => undefined);
		return;
	}
	if (shared.record?.shown) return;
	addLog(page, "message", `${said}, which Castro accepted, since the browser is unseen`);
	await dialog.accept().catch(() => undefined);
}

function dropConnection(): void {
	const browser = shared.browser;
	shared.browser = undefined;
	shared.page = undefined;
	// Leaves Chrome running: a browser Playwright connected to over CDP only disconnects.
	if (browser?.isConnected()) void browser.close().catch(() => undefined);
}

/** Takes up a connection to the browser, finding the agent's page again by its address. */
function adopt(browser: Browser, record: BrowserRecord, folder: BrowserFolder): void {
	shared.browser = browser;
	shared.record = record;
	shared.folder = folder;
	holdBrowser(folder);
	browser.on("disconnected", () => {
		if (shared.browser !== browser) return;
		shared.browser = undefined;
		shared.page = undefined;
	});
	const context = profileContext(browser);
	context.on("dialog", (dialog) => void onDialog(dialog));
	const found = shared.address ? context.pages().find((page) => page.url() === shared.address) : undefined;
	if (found) {
		watch(found);
		shared.page = found;
	}
}

/**
 * The connection to the project's browser: the one the agent has, or a new one, starting the browser unseen when the
 * action opens a page and it does not run.
 */
async function connection(cwd: string, start: boolean, progress: (line: string) => void): Promise<Browser> {
	const folder = projectBrowserFolder(cwd);
	if (shared.folder && shared.folder.dir !== folder.dir) dropConnection();
	if (shared.browser?.isConnected()) {
		const record = liveRecord(folder);
		if (record && record.pid === shared.record?.pid) return shared.browser;
		dropConnection();
	}
	// Starting it takes a Chrome that runs and answers, and starts another in place of one that does not answer.
	const record = start
		? await ensureBrowser(folder, () => {
				progress("starting the browser");
				return chromeProgram(progress);
			})
		: liveRecord(folder);
	if (!record) throw new Error("The browser is not open; ui open opens an address in it");
	const browser = await connectBrowser(record);
	adopt(browser, record, folder);
	return browser;
}

/** Starts the project's browser if it does not run, and holds it for this agent, as the debugger needs it. */
export async function openProjectBrowser(
	cwd: string,
	progress: (line: string) => void,
): Promise<{ folder: BrowserFolder; record: BrowserRecord }> {
	await serialized(() => connection(cwd, true, progress));
	const { folder, record } = shared;
	if (!folder || !record) throw new Error("The browser did not start");
	return { folder, record };
}

/** The agent's page, or the browser's newest when the agent has none. */
function currentPage(browser: Browser): Page {
	const page = shared.page && !shared.page.isClosed() ? shared.page : profileContext(browser).pages().at(-1);
	if (!page) throw new Error("The browser has no tab open; ui open opens an address");
	usePage(page);
	return page;
}

function usePage(page: Page): void {
	watch(page);
	shared.page = page;
	shared.address = page.url();
}

/** Runs the tool's calls one at a time, as two would act on one page at once. */
function serialized<T>(fn: () => Promise<T>): Promise<T> {
	const run = shared.queue.then(fn, fn);
	shared.queue = run.catch(() => undefined);
	return run;
}

function stoppable<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
	if (!signal) return work;
	return new Promise((resolve, reject) => {
		const abort = () => reject(new Error("Stopped"));
		if (signal.aborted) return abort();
		signal.addEventListener("abort", abort, { once: true });
		work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
	});
}

/** An address with its scheme, as localhost:5173 or a host name alone means http:// there. */
export function withScheme(url: string): string {
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url) || /^(about|data|blob|javascript|view-source):/i.test(url)) return url;
	return `http://${url}`;
}

/** Playwright's error, without its call log but the lines that say what it waited for. */
function playwrightError(error: unknown): Error {
	const message = (error as Error).message ?? String(error);
	const [first, ...rest] = message.split("\n");
	const waited = rest
		.filter((line) => /^\s+- /.test(line))
		.slice(-3)
		.map((line) => line.trim());
	const stale = /aria-ref|ref=/.test(message) ? " References come from the last look or act; look again." : "";
	return new Error(
		`${(first ?? message).replace(/^\w+\.\w+: /, "")}${waited.length > 0 ? `\n${waited.join("\n")}` : ""}${stale}`,
	);
}

/**
 * Runs an action on a page, then waits until what it started settles: the requests it made, up to a few seconds, and a
 * navigation's load; meanwhile the dialogs it opens are answered as asked, and the tabs it opens noted.
 */
async function settled(page: Page, dialog: "accept" | "dismiss", action: () => Promise<void>) {
	const pending = new Set<Request>();
	const started = (request: Request) => {
		if (!["websocket", "eventsource", "media"].includes(request.resourceType())) pending.add(request);
	};
	const done = (request: Request) => pending.delete(request);
	let navigated = false;
	const onNavigated = (frame: { parentFrame(): unknown }) => {
		if (!frame.parentFrame()) navigated = true;
	};
	page.on("request", started);
	page.on("requestfinished", done);
	page.on("requestfailed", done);
	page.on("framenavigated", onNavigated);
	const acting = { dialog, met: [] as string[], opened: [] as Page[] };
	shared.acting = acting;
	try {
		await action();
		await new Promise((resolve) => setTimeout(resolve, 100));
		const deadline = Date.now() + SETTLE_MS;
		while (pending.size > 0 && Date.now() < deadline && !page.isClosed()) {
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		if (navigated && !page.isClosed()) await page.waitForLoadState("load", { timeout: SETTLE_MS }).catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, 200));
	} finally {
		shared.acting = undefined;
		page.off("request", started);
		page.off("requestfinished", done);
		page.off("requestfailed", done);
		page.off("framenavigated", onNavigated);
	}
	return acting;
}

/** The page's title and address, with the browser's other tabs, numbered as open takes them. */
async function pageHeading(browser: Browser, page: Page): Promise<string> {
	const pages = profileContext(browser).pages();
	const title = await page.title().catch(() => "");
	const number = pages.indexOf(page) + 1;
	const lines = [`Tab ${number}: "${title}" at ${page.url()}${shared.record?.shown ? ", shown to the user" : ""}`];
	const others = await Promise.all(
		pages
			.filter((other) => other !== page)
			.map(async (other) => `${pages.indexOf(other) + 1} "${await other.title().catch(() => "")}" at ${other.url()}`),
	);
	if (others.length > 0) lines.push(`Other tabs: ${others.join("; ")}`);
	return lines.join("\n");
}

/** A snapshot cut to pi's output limits, saying how to see the rest. */
function cutSnapshot(snapshot: string): string {
	const cut = truncateHead(snapshot, { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES });
	if (!cut.truncated) return snapshot;
	return `${cut.content}\n[Cut to ${cut.outputLines} of ${cut.totalLines} lines; look with an element's ref gives its part.]`;
}

async function snapshotOf(page: Page): Promise<string> {
	const snapshot = await page.ariaSnapshot({ mode: "ai", timeout: ACTION_SECONDS * 1000 });
	shared.snapshots.set(page, { url: page.url(), text: snapshot });
	return snapshot;
}

/** The page after an action: what changed since the agent last saw it, or the whole of it when that reads better. */
async function pageAfter(page: Page): Promise<string> {
	if (page.isClosed()) return "The page closed.";
	const before = shared.snapshots.get(page);
	const snapshot = await snapshotOf(page);
	if (!before || before.url !== page.url()) return `The page now:\n${cutSnapshot(snapshot)}`;
	const change = snapshotChange(before.text, snapshot);
	if (change === undefined) return "The page did not change.";
	if (change === "most") return `The page now:\n${cutSnapshot(snapshot)}`;
	const lines = [`The page changed; + marks what is new or changed, with the elements around it:`, change.text];
	if (change.gone.length > 0) {
		lines.push("Gone:", ...change.gone.slice(0, 20).map((line) => `  ${line.trim()}`));
		if (change.gone.length > 20) lines.push(`  and ${change.gone.length - 20} more`);
	}
	return cutSnapshot(lines.join("\n"));
}

/** What gathered in the logs since an answer last said so, as a line, if anything did. */
function logsNote(): string {
	const { errors, warnings, failed } = shared.unsaid;
	shared.unsaid = { errors: 0, warnings: 0, failed: 0 };
	const parts = [
		errors > 0 ? `${errors} console error${errors === 1 ? "" : "s"}` : "",
		warnings > 0 ? `${warnings} warning${warnings === 1 ? "" : "s"}` : "",
		failed > 0 ? `${failed} failed request${failed === 1 ? "" : "s"}` : "",
	].filter(Boolean);
	return parts.length > 0 ? `\nNew in the logs: ${parts.join(", ")}; ui logs gives them.` : "";
}

function needs<T>(value: T | undefined, what: string): T {
	if (value === undefined || value === "") throw new Error(what);
	return value;
}

async function open(browser: Browser, params: UiParams): Promise<string> {
	const context = profileContext(browser);
	const pages = context.pages();
	let page: Page;
	if (params.tab !== undefined) {
		const tab = pages[params.tab - 1];
		if (!tab) throw new Error(`There is no tab ${params.tab}; the browser has ${pages.length}`);
		page = tab;
	} else if (params.newTab || !shared.page || shared.page.isClosed()) {
		// The tab Chrome opened with is the first agent's, while it shows nothing.
		const blank = pages.find((each) => each.url() === "about:blank" && !shared.watched.has(each));
		page = params.newTab || !blank ? await context.newPage() : blank;
	} else {
		page = shared.page;
	}
	usePage(page);
	if (params.url) {
		const url = withScheme(params.url);
		const acting = await settled(page, params.dialog ?? "accept", async () => {
			const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
			if (response && response.status() >= 400) {
				addLog(page, "failed", `GET ${url} answered ${response.status()} ${response.statusText()}`);
			}
		}).catch((error) => {
			throw playwrightError(error);
		});
		shared.address = page.url();
		const met = acting.met.length > 0 ? `\n${acting.met.join("\n")}` : "";
		return `${await pageHeading(browser, page)}${met}\n${cutSnapshot(await snapshotOf(page))}${logsNote()}`;
	}
	if (params.tab === undefined) throw new Error("open needs a url, or a tab to go to");
	await page.bringToFront().catch(() => undefined);
	return `${await pageHeading(browser, page)}\n${cutSnapshot(await snapshotOf(page))}${logsNote()}`;
}

async function look(browser: Browser, params: UiParams): Promise<string> {
	const page = currentPage(browser);
	if (params.text) {
		const seconds = params.timeout ?? ACTION_SECONDS;
		await page
			.getByText(params.text)
			.first()
			.waitFor({ timeout: seconds * 1000 })
			.catch(() => {
				throw new Error(`The page did not show "${params.text}" within ${seconds} s`);
			});
	}
	if (params.ref) {
		const element = await referenced(page, params.ref);
		const part = await element.ariaSnapshot({ mode: "ai", timeout: ACTION_SECONDS * 1000 }).catch((error) => {
			throw playwrightError(error);
		});
		return `${await pageHeading(browser, page)}\nThe part of ${params.ref}:\n${cutSnapshot(part)}${logsNote()}`;
	}
	return `${await pageHeading(browser, page)}\n${cutSnapshot(await snapshotOf(page))}${logsNote()}`;
}

/** Sets files on a file input, or on the file chooser a button opens. */
async function upload(page: Page, element: Locator, files: string[], timeout: number): Promise<void> {
	const isInput = await element.evaluate(
		(node) => node instanceof HTMLInputElement && node.type === "file",
		undefined,
		{ timeout },
	);
	if (isInput) return element.setInputFiles(files, { timeout });
	const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout }), element.click({ timeout })]);
	await chooser.setFiles(files, { timeout });
}

/** The element a reference names, which must be on the page, as one the last look or act gave is. */
async function referenced(page: Page, ref: string): Promise<Locator> {
	const element = page.getByRef(ref);
	if ((await element.count()) === 0) {
		throw new Error(`No element on the page has the reference ${ref} now; look again for the current references.`);
	}
	return element;
}

async function perform(page: Page, params: UiParams, cwd: string, gesture: Gesture): Promise<string> {
	const timeout = (params.timeout ?? ACTION_SECONDS) * 1000;
	const ref = params.ref;
	if (ON_ELEMENT.has(gesture) && !ref) throw new Error(`${gesture} needs the element's ref, from look`);
	const element = ref ? await referenced(page, ref) : undefined;
	const on = element as Locator;
	switch (gesture) {
		case "click":
			await on.click({ timeout });
			return `Clicked ${ref}.`;
		case "double-click":
			await on.dblclick({ timeout });
			return `Double-clicked ${ref}.`;
		case "right-click":
			await on.click({ button: "right", timeout });
			return `Right-clicked ${ref}.`;
		case "hover":
			await on.hover({ timeout });
			return `Hovered over ${ref}.`;
		case "type": {
			const typed = params.text ?? "";
			await on.fill(typed, { timeout });
			if (params.submit) await on.press("Enter", { timeout });
			return `Typed ${JSON.stringify(typed)} into ${ref}${params.submit ? " and pressed Enter" : ""}.`;
		}
		case "press": {
			const keys = needs(params.text, "press needs the keys in text, as Enter or Control+A");
			if (element) await element.press(keys, { timeout });
			else await page.keyboard.press(keys);
			return `Pressed ${keys}${ref ? ` on ${ref}` : ""}.`;
		}
		case "select": {
			const values = needs(params.values, "select needs values, the options by value or label");
			await on.selectOption(values, { timeout });
			return `Selected ${values.map((value) => JSON.stringify(value)).join(", ")} in ${ref}.`;
		}
		case "check":
			await on.check({ timeout });
			return `Checked ${ref}.`;
		case "uncheck":
			await on.uncheck({ timeout });
			return `Unchecked ${ref}.`;
		case "scroll": {
			if (element) {
				await element.scrollIntoViewIfNeeded({ timeout });
				return `Scrolled ${ref} into view.`;
			}
			const direction = params.direction ?? "down";
			await page.evaluate((which) => {
				if (which === "top") window.scrollTo(0, 0);
				else if (which === "bottom") window.scrollTo(0, document.documentElement.scrollHeight);
				else window.scrollBy(0, (which === "up" ? -0.8 : 0.8) * window.innerHeight);
			}, direction);
			return `Scrolled the page ${direction === "top" || direction === "bottom" ? `to the ${direction}` : direction}.`;
		}
		case "upload": {
			const files = needs(params.values, "upload needs values, the files").map((file) => resolve(cwd, file));
			await upload(page, on, files, timeout);
			return `Set ${files.length} file${files.length === 1 ? "" : "s"} on ${ref}.`;
		}
		case "drag": {
			const to = needs(params.to, "drag needs to, the element to drop on");
			await on.dragTo(await referenced(page, to), { timeout });
			return `Dragged ${ref} to ${to}.`;
		}
		case "back":
			await page.goBack({ waitUntil: "domcontentloaded", timeout });
			return "Went back.";
		case "forward":
			await page.goForward({ waitUntil: "domcontentloaded", timeout });
			return "Went forward.";
		case "reload":
			await page.reload({ waitUntil: "domcontentloaded", timeout });
			return "Reloaded the page.";
		case "long-press":
			throw new Error("long-press is a phone's; on a page, click or right-click");
	}
}

async function act(browser: Browser, params: UiParams, cwd: string): Promise<string> {
	const gesture = needs(params.do, "act needs do, what to do, as click or type");
	let page = currentPage(browser);
	let done = "";
	const acting = await settled(page, params.dialog ?? "accept", async () => {
		done = await perform(page, params, cwd, gesture);
	}).catch((error) => {
		throw playwrightError(error);
	});
	const lines = [done, ...acting.met];
	const opened = acting.opened.at(-1);
	if (opened && !opened.isClosed()) {
		await opened.waitForLoadState("domcontentloaded", { timeout: SETTLE_MS }).catch(() => undefined);
		usePage(opened);
		page = opened;
		lines.push(`It opened a new tab, which you now act on; open with tab goes back.`);
		lines.push(await pageHeading(browser, page), cutSnapshot(await snapshotOf(page)));
		return `${lines.join("\n")}${logsNote()}`;
	}
	if (page.isClosed()) {
		shared.page = undefined;
		lines.push("The page closed.");
		const next = profileContext(browser).pages().at(-1);
		if (next) lines.push(await pageHeading(browser, next));
		return `${lines.join("\n")}${logsNote()}`;
	}
	shared.address = page.url();
	const before = shared.snapshots.get(page);
	if (before && before.url !== page.url()) lines.push(await pageHeading(browser, page));
	lines.push(await pageAfter(page));
	return `${lines.join("\n")}${logsNote()}`;
}

async function screenshot(browser: Browser, params: UiParams): Promise<AgentToolResult<undefined>> {
	const page = currentPage(browser);
	// A shown browser draws only the tab in front.
	if (shared.record?.shown) await page.bringToFront().catch(() => undefined);
	const shot = params.ref
		? await (await referenced(page, params.ref)).screenshot({ timeout: ACTION_SECONDS * 1000 }).catch((error) => {
				throw playwrightError(error);
			})
		: await page.screenshot({ fullPage: params.full ?? false, timeout: 30_000 });
	const resized = await resizeImage(shot, "image/png").catch(() => null);
	const note = resized ? formatDimensionNote(resized) : undefined;
	const what = params.ref ? `${params.ref} on ${page.url()}` : `${page.url()}${params.full ? ", the whole page" : ""}`;
	return {
		content: [
			{ type: "text", text: `Screenshot of ${what}.${note ? ` ${note}` : ""}` },
			{ type: "image", data: resized?.data ?? shot.toString("base64"), mimeType: resized?.mimeType ?? "image/png" },
		],
		details: undefined,
	};
}

function logsText(browser: Browser | undefined): string {
	shared.unsaid = { errors: 0, warnings: 0, failed: 0 };
	const entries = shared.logs.splice(0);
	const dropped = shared.dropped;
	shared.dropped = 0;
	if (entries.length === 0) return "No console messages or failed requests since you last asked.";
	const pages = browser ? profileContext(browser).pages() : [];
	const several = new Set(entries.map((entry) => entry.page)).size > 1;
	const lines = entries.map((entry) => {
		const tab = several && pages.includes(entry.page) ? `[tab ${pages.indexOf(entry.page) + 1}] ` : "";
		return `${tab}${entry.text}${entry.times > 1 ? ` (${entry.times} times)` : ""}`;
	});
	if (dropped > 0) lines.unshift(`(${dropped} earlier entries were dropped)`);
	const cut = truncateHead(lines.join("\n"), { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES });
	return cut.truncated ? `${cut.content}\n[Cut to ${cut.outputLines} of ${cut.totalLines} lines.]` : cut.content;
}

async function evaluate(browser: Browser, params: UiParams): Promise<string> {
	const page = currentPage(browser);
	const expression = needs(params.expression, "evaluate needs the expression");
	const isFunction = /^\s*(async\s+)?(function\b|\([^)]*\)\s*=>|[\w$]+\s*=>)/.test(expression);
	const source = isFunction ? `(${expression})()` : expression;
	// Playwright evaluates a string as an expression in the page, and gives a promise's value once it settles.
	const result: unknown = await page.evaluate(source).catch((error) => {
		throw playwrightError(error);
	});
	const value = result === undefined ? "undefined" : (JSON.stringify(result, null, 2) ?? String(result));
	const shown =
		value.length > VALUE_CHARS ? `${value.slice(0, VALUE_CHARS)}\n[Cut to ${VALUE_CHARS} characters.]` : value;
	return `${shown}${logsNote()}`;
}

/** Starts the browser again, shown or unseen, keeping the agent's pages by their place among the tabs. */
async function showOrHide(cwd: string, shown: boolean, progress: (line: string) => void): Promise<string> {
	const folder = projectBrowserFolder(cwd);
	const record = liveRecord(folder);
	if (record?.shown === shown) {
		return shown ? "The browser is already shown." : "The browser is already unseen.";
	}
	if (!record && !shown) return "The browser is not open.";
	const before = shared.browser?.isConnected() ? profileContext(shared.browser).pages() : [];
	const mine = shared.page ? before.indexOf(shared.page) : -1;
	const watched = before.map((page) => shared.watched.has(page));
	progress(shown ? "showing the browser" : "hiding the browser");
	const browser = record ? await connection(cwd, false, progress) : undefined;
	const restarted = await restartBrowser(folder, browser, shown, () => chromeProgram(progress));
	shared.browser = undefined;
	adopt(restarted.browser, restarted.record, folder);
	const pages = profileContext(restarted.browser).pages();
	pages.forEach((page, index) => {
		if (watched[index]) watch(page);
	});
	const page = pages[mine];
	if (page) usePage(page);
	log("agent", `${shown ? "showed" : "hid"} the project's browser`);
	const tabs = pages.length === 1 ? "its tab" : `its ${pages.length} tabs`;
	return shown
		? `The browser is shown as a window, with ${tabs} and its cookies; the user can log in or watch there. hide makes it unseen again.`
		: `The browser is unseen again, with ${tabs} and its cookies.`;
}

const BROWSER_DESCRIPTION =
	"Drive the project's web front end in its own Chrome, which runs unseen unless shown, with a profile of the project's own, so logins stay. open an address; look gives the page as a tree of elements with references (e5); act clicks, types, selects, presses keys, scrolls and more on an element by its reference, waiting until it can, and answers with what changed on the page; screenshot gives an image, for when the look matters; logs gives the console's messages and the failed requests since you last asked; evaluate runs JavaScript in the page; show opens the browser as a window the user sees, as to log in, and hide makes it unseen again. To probe the front end's code, attach the debugger to the browser with debug attach browser.";
const PHONE_DESCRIPTION =
	" The project has a phone app, so ui drives emulators, simulators and phones too: devices lists them and starts one; with device, open starts an app or opens a deep link, look reads the screen as elements with references, act taps, types, presses keys, scrolls and goes back by reference, screenshot gives an image and logs reads the app's log. The runs tool installs and starts the app itself, from its MAUI run configuration, and debug attaches to that run.";

/** The ui tool: the browser alone, or with phones in a project that has a phone app. */
export function uiTool(phones = false): ToolDefinition<typeof phoneParameters> {
	return {
		name: "ui",
		label: "ui",
		description: phones ? `${BROWSER_DESCRIPTION}${PHONE_DESCRIPTION}` : BROWSER_DESCRIPTION,
		promptSnippet: phones
			? "Open, look at and act on the project's web pages in its own Chrome, and its app on emulators, simulators and phones, with screenshots and logs"
			: "Open, look at and act on the project's web pages in its own Chrome, with screenshots, console logs and failed requests",
		promptGuidelines: [
			"Use the ui tool to check a front-end change or reproduce a bug in the browser yourself, rather than asking the user to.",
			"In the ui tool, act on elements by the references the last look or act gave; look again when one is stale.",
		],
		parameters: (phones ? phoneParameters : browserParameters) as typeof phoneParameters,
		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			const progress = (line: string) => onUpdate?.(text(line));
			return stoppable(
				serialized(() =>
					params.action === "devices" || params.device ? phoneAnswer(params, progress) : answer(params, ctx, progress),
				),
				signal,
			);
		},
	};
}

const phones = new Phones();

async function phoneAnswer(params: UiParams, progress: (line: string) => void): Promise<AgentToolResult<undefined>> {
	if (params.action === "evaluate" || params.action === "show" || params.action === "hide") {
		throw new Error(`${params.action} works on the browser alone, not on a phone`);
	}
	const answered = await phones.answer(
		{
			action: params.action,
			...(params.device ? { device: params.device } : {}),
			...(params.app ? { app: params.app } : {}),
			...(params.url ? { url: params.url } : {}),
			...(params.ref ? { ref: params.ref } : {}),
			...(params.do ? { do: params.do } : {}),
			...(params.text !== undefined ? { text: params.text } : {}),
			...(params.submit !== undefined ? { submit: params.submit } : {}),
			...(params.direction ? { direction: params.direction } : {}),
			...(params.timeout !== undefined ? { timeout: params.timeout } : {}),
		},
		progress,
	);
	if (!("image" in answered)) return text(cutSnapshot(answered.text));
	const resized = await resizeImage(answered.image, "image/png").catch(() => null);
	const note = resized ? formatDimensionNote(resized) : undefined;
	return {
		content: [
			{ type: "text", text: `${answered.text}${note ? ` ${note}` : ""}` },
			{
				type: "image",
				data: resized?.data ?? answered.image.toString("base64"),
				mimeType: resized?.mimeType ?? "image/png",
			},
		],
		details: undefined,
	};
}

async function answer(
	params: UiParams,
	ctx: ExtensionContext,
	progress: (line: string) => void,
): Promise<AgentToolResult<undefined>> {
	if (params.action === "show" || params.action === "hide") {
		return text(await showOrHide(ctx.cwd, params.action === "show", progress));
	}
	if (params.action === "logs") {
		const browser = await connection(ctx.cwd, false, progress).catch(() => undefined);
		return text(logsText(browser));
	}
	const browser = await connection(ctx.cwd, params.action === "open", progress);
	switch (params.action) {
		case "open":
			return text(await open(browser, params));
		case "look":
			return text(await look(browser, params));
		case "act":
			return text(await act(browser, params, ctx.cwd));
		case "screenshot":
			return screenshot(browser, params);
		case "evaluate":
			return text(await evaluate(browser, params));
		case "devices":
			throw new Error("devices lists the phones of a project with a phone app");
	}
}

export function uiInterface(pi: ExtensionAPI): void {
	pi.registerTool(uiTool());
	// The phone part is offered only in a project with a phone app.
	pi.on("session_start", (_event, ctx) => {
		if (hasPhoneApp(workspaceFor(ctx.cwd).root)) pi.registerTool(uiTool(true));
	});
	pi.registerCommand("browser", {
		description: "Show the project's browser as a window, as to log in where the agent works; /browser hide hides it",
		handler: async (args, ctx) => {
			const hide = args.trim() === "hide";
			try {
				const said = await serialized(() => showOrHide(ctx.cwd, !hide, () => {}));
				ctx.ui.notify(said, "info");
			} catch (error) {
				ctx.ui.notify(`Could not ${hide ? "hide" : "show"} the browser: ${(error as Error).message}`, "error");
			}
		},
	});
	pi.on("session_start", () => {
		resumeHolding();
	});
	// The connection would keep an agent that quits, as at the end of print mode, from exiting; its exit lets go of the
	// browser.
	pi.on("session_shutdown", async (event) => {
		if (event.reason !== "quit") return;
		const browser = shared.browser;
		shared.browser = undefined;
		shared.page = undefined;
		await browser?.close().catch(() => undefined);
	});
}
