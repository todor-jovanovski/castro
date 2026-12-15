// The agent's debug tool (the spec's "Debugging", docs/phase-4-plan.md's step 2): the debugger of the workspace's
// editor server, which you see in the editor, attached to the project's runs or to processes. Probes record values
// where the app's code runs and let it go on at once; exceptions are recorded the same way; pauses stop it for the
// agent to inspect, step and continue. What the debugger records for the agent's own probes comes over its connection
// to the editor server (ADR-0020): into the answers of wait and the other actions, or else as a message once a second
// passes without another, so you can reproduce a problem yourself while the agent waits. run runs a command, above all
// tests, as bash runs it, with the debugger following its .NET, Node and Python processes and the programs go and cargo
// build (docs/phase-4-plan.md's steps 3 and 6).
import { relative, resolve } from "node:path";
import type { AgentToolResult, ExtensionAPI, ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { type Component, truncateToWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import type { BackgroundCommand } from "../background/commands.ts";
import { sourceMapping } from "../browser/web-root.ts";
import { workspaceOf } from "../editor/workspace.ts";
import { herdrPlace } from "../herdr/place.ts";
import { DEBUG_MESSAGE } from "../history/entries.ts";
import { log } from "../log.ts";
import { runOf } from "../runs/runs.ts";
import { backgroundCommands, type CommandHooks, runCommand, type ShellSettings } from "./background-tools.ts";
import {
	attachmentText,
	type DebugAttachment,
	type DebugEvent,
	type DebugList,
	type DebugMark,
	type DebugPlace,
	type DebugValue,
	eventLines,
	eventsText,
	type FormatContext,
	followedText,
	limited,
	listText,
	markText,
	placeText,
	type RunFollowed,
	valueLines,
	withoutDebuggerNoise,
} from "./debug-format.ts";
import type { EditorLink } from "./editor-link.ts";
import { callersEnvironment } from "./environment.ts";
import { handoffUnderWay, onHandoffEnd } from "./handoff.ts";
import { shellSettings } from "./package-environment.ts";
import { openProjectBrowser, projectBrowserFolder, workspaceFor } from "./ui.ts";

type Action =
	| "run"
	| "attach"
	| "detach"
	| "probe"
	| "break"
	| "exceptions"
	| "remove"
	| "wait"
	| "inspect"
	| "step"
	| "continue"
	| "list";

const DEFAULT_WAIT_SECONDS = 600;
/** How long the debugger's events gather, after the last, before the agent hears of them. */
const QUIET_MS = 1000;

const debugParameters = Type.Object({
	action: Type.Unsafe<Action>({
		type: "string",
		enum: [
			"run",
			"attach",
			"detach",
			"probe",
			"break",
			"exceptions",
			"remove",
			"wait",
			"inspect",
			"step",
			"continue",
			"list",
		],
		description:
			"run: a command, as bash runs it, with the debugger following its .NET, Node and Python processes and the programs go and cargo build, so probes set before it apply from its start; attach: the debugger to a run, a process or the project's browser, which stays attached across their restarts; detach; probe: record values each time a line runs, letting the app go on at once; break: set a pause, which stops the app at a line; exceptions: record thrown or unhandled exceptions; remove: a probe, a pause, or exceptions; wait: for hits, exceptions or a pause; inspect: values where the app is stopped; step: over, into or out; continue: a stopped app; list: what the debugger is attached to and has set, and the user's breakpoints",
	}),
	command: Type.Optional(
		Type.String({
			description: "run: the shell command, as bash takes it, such as dotnet test, npx vitest run, pytest or go test",
		}),
	),
	background: Type.Optional(
		Type.Boolean({
			description:
				"run: run the command in the background, as bash's run_in_background does; its hits and its end reach you as messages",
		}),
	),
	run: Type.Optional(Type.String({ description: "attach, detach: a run's name, as the runs tool lists them" })),
	pid: Type.Optional(Type.Integer({ description: "attach, detach: a process's id, for an app that is not a run" })),
	browser: Type.Optional(
		Type.Boolean({
			description:
				"attach, detach: the project's browser, which the ui tool drives, so probes apply to the front end's code through its source maps",
		}),
	),
	root: Type.Optional(
		Type.String({
			description:
				"attach browser: the folder the front end's dev server serves, relative to the working folder, which its scripts map to; found by itself where the checkout has one front end",
		}),
	),
	file: Type.Optional(
		Type.String({ description: "probe, break: the file, relative to the working folder or absolute" }),
	),
	line: Type.Optional(Type.Integer({ minimum: 1, description: "probe, break: the 1-based line" })),
	text: Type.Optional(
		Type.String({
			description: "probe, break: the line's text, by which a moved line is found and a stale line number refused",
		}),
	),
	expressions: Type.Optional(
		Type.Array(Type.String(), {
			description:
				"probe: what to record at each hit, the frame's locals if none; inspect: what to evaluate where the app is stopped",
		}),
	),
	condition: Type.Optional(
		Type.String({ description: "probe, break: an expression in the app's language; it applies only where it holds" }),
	),
	hits: Type.Optional(
		Type.Integer({
			minimum: 1,
			description: "probe: how many hits it records before it is removed, 5 by default; exceptions: how many, 10",
		}),
	),
	mode: Type.Optional(
		Type.Unsafe<"thrown" | "unhandled" | "off">({
			type: "string",
			enum: ["thrown", "unhandled", "off"],
			description: "exceptions: every exception thrown, only those nothing handles, or none",
		}),
	),
	id: Type.Optional(
		Type.String({ description: 'remove: a probe\'s or pause\'s id, as p1 or b1, "exceptions", or "all" of yours' }),
	),
	ref: Type.Optional(
		Type.Integer({ description: "inspect: a value's #reference from a paused answer, to read its members" }),
	),
	frame: Type.Optional(Type.Integer({ minimum: 1, description: "inspect: which frame of the stack, 1 for the top" })),
	how: Type.Optional(
		Type.Unsafe<"over" | "into" | "out">({
			type: "string",
			enum: ["over", "into", "out"],
			description: "step: over the line (the default), into its call, or out of the function",
		}),
	),
	timeout: Type.Optional(
		Type.Number({
			description: `wait: how many seconds to wait at most, ${DEFAULT_WAIT_SECONDS} by default; run: seconds before the command is stopped, none by default`,
		}),
	),
});

/**
 * The debugger's events the model has not been told of, the agent waiting for them, if one is, and the sessions this
 * agent has worked in, whose probes' hits it gets, as a continued session gets those of the session it carries on.
 */
const shared: {
	pi?: ExtensionAPI;
	cwd?: string;
	sessions: Set<string>;
	pending: DebugEvent[];
	waiter?: (event: DebugEvent) => void;
	timer?: NodeJS.Timeout;
	/** How many of the tool's calls are under way, whose answers take the events instead of a message. */
	calls: number;
	/** The commands running under the debugger, by the editor server's id for them, with how to stop each. */
	runs: Map<string, { stop: () => void }>;
} = { pending: [], sessions: new Set(), calls: 0, runs: new Map() };

function formatContext(): FormatContext | undefined {
	return shared.cwd ? { cwd: shared.cwd, sessions: shared.sessions } : undefined;
}

/** Whether an event should reach the agent at once rather than after a second without another. */
function urgent(event: DebugEvent): boolean {
	if (event.kind === "hit" || event.kind === "exception") return event.last;
	return true;
}

/** Takes one of the debugger's events, which the agent's editor connection received. */
export function receiveDebugEvent(event: unknown): void {
	const debugEvent = event as DebugEvent;
	if (debugEvent.kind === "run-stopped") shared.runs.get(debugEvent.run)?.stop();
	shared.pending.push(debugEvent);
	if (shared.waiter) {
		shared.waiter(debugEvent);
		return;
	}
	clearTimeout(shared.timer);
	shared.timer = setTimeout(flush, urgent(debugEvent) ? 0 : QUIET_MS);
}

function summary(events: DebugEvent[]): string {
	const counts = new Map<string, number>();
	const add = (what: string) => counts.set(what, (counts.get(what) ?? 0) + 1);
	for (const event of events) {
		if (event.kind === "hit") add(`${event.probe} hit`);
		else if (event.kind === "exception") add("exception");
		else if (event.kind === "paused")
			add(`paused at ${event.place.path ? `${event.place.path.split("/").at(-1)}:${event.place.line}` : "?"}`);
		else if (event.kind === "gone") add(`${event.mark}'s line gone`);
		else if (event.kind === "run-stopped") add(`stopped ${event.app}`);
		else add(`left ${event.app}`);
	}
	return [...counts].map(([what, count]) => (count > 1 ? `${what} ×${count}` : what)).join(", ");
}

/** Tells the model of the debugger's events, as a message that starts a turn when the agent is idle. */
function flush(): void {
	const { pi } = shared;
	const context = formatContext();
	if (!pi || !context || shared.waiter || shared.calls > 0 || shared.pending.length === 0) return;
	if (handoffUnderWay()) return;
	const events = shared.pending.splice(0);
	const text = eventsText(events, context);
	log("agent", `the debugger told the agent: ${summary(events)}`);
	pi.sendMessage(
		{ customType: DEBUG_MESSAGE, content: text, display: true, details: { summary: summary(events) } },
		{ triggerTurn: true, deliverAs: "steer" },
	);
}

/** The events the model has not been told of, which an answer carries. */
function takePending(context: FormatContext, heading = "Meanwhile"): string {
	clearTimeout(shared.timer);
	if (shared.pending.length === 0) return "";
	return `\n\n${heading}:\n${eventsText(shared.pending.splice(0), context)}`;
}

/** Waits for the debugger's events, then a second without another, or one that cannot wait. */
function waitForEvents(seconds: number, signal: AbortSignal | undefined): Promise<"events" | "timeout" | "stopped"> {
	clearTimeout(shared.timer);
	return new Promise((done) => {
		let quiet: NodeJS.Timeout | undefined;
		const finish = (how: "events" | "timeout" | "stopped") => {
			clearTimeout(quiet);
			clearTimeout(overall);
			signal?.removeEventListener("abort", abort);
			shared.waiter = undefined;
			done(how);
		};
		const heard = (event: DebugEvent) => {
			clearTimeout(quiet);
			if (urgent(event)) return finish("events");
			quiet = setTimeout(() => finish("events"), QUIET_MS);
		};
		const overall = setTimeout(() => finish("timeout"), seconds * 1000);
		const abort = () => finish("stopped");
		signal?.addEventListener("abort", abort, { once: true });
		shared.waiter = heard;
		const last = shared.pending.at(-1);
		if (last) heard(last);
	});
}

function text(value: string): AgentToolResult<undefined> {
	return { content: [{ type: "text", text: value }], details: undefined };
}

/** A run of the agent's herdr workspace, by its name. */
async function runFolder(ctx: ExtensionContext, name: string): Promise<{ name: string; dir: string }> {
	const place = await herdrPlace(process.env);
	if (!place) throw new Error("Runs need herdr, and this agent does not run in herdr; attach to a process by its pid");
	const run = runOf(
		{ place: { session: place.session, workspace: place.workspace, root: workspaceOf(ctx.cwd).root } },
		name,
	);
	if (!run) throw new Error(`No run of ${name} is in this herdr workspace; start it with the runs tool`);
	return { name, dir: run.dir };
}

function needs<T>(value: T | undefined, what: string): T {
	if (value === undefined || value === "") throw new Error(what);
	return value;
}

/** Reports what a request waits for, with the seconds it has waited, once a second. */
function progressReporter(onUpdate: ((result: AgentToolResult<undefined>) => void) | undefined) {
	const started = Date.now();
	let current: string | undefined;
	const report = () => {
		if (!current || !onUpdate) return;
		const seconds = Math.round((Date.now() - started) / 1000);
		onUpdate(text(seconds >= 1 ? `${current}, ${seconds} s` : current));
	};
	const timer = setInterval(report, 1000);
	return {
		update(progress: string) {
			current = progress;
			report();
		},
		stop() {
			clearInterval(timer);
		},
	};
}

interface StopResult {
	app: string;
	place?: DebugPlace;
	values: DebugValue[];
}

type DebugParams = Parameters<ToolDefinition<typeof debugParameters>["execute"]>[1];
type DebugExecute = ToolDefinition<typeof debugParameters>["execute"];

/**
 * The environment a command runs in under the debugger: the editor server's variables beside the command's own, with
 * js-debug's options first in NODE_OPTIONS and Castro's Python hook first on PYTHONPATH, before any of the command's,
 * and its -exec last in GOFLAGS, after them, so it is the one go takes.
 */
export function withDebugger(env: NodeJS.ProcessEnv, debuggers: Record<string, string>): NodeJS.ProcessEnv {
	const merged = { ...env, ...debuggers };
	const options = env.NODE_OPTIONS?.trim();
	if (debuggers.NODE_OPTIONS && options) merged.NODE_OPTIONS = `${debuggers.NODE_OPTIONS} ${options}`;
	const path = env.PYTHONPATH;
	if (debuggers.PYTHONPATH && path) merged.PYTHONPATH = `${debuggers.PYTHONPATH}:${path}`;
	const goFlags = env.GOFLAGS?.trim();
	if (debuggers.GOFLAGS && goFlags) merged.GOFLAGS = `${goFlags} ${debuggers.GOFLAGS}`;
	return merged;
}

/** A command's name in the answers, as the editor server gives it: its first line, cut short. */
function commandName(command: string): string {
	const first = (command.split("\n")[0] ?? "").trim();
	return first.length > 60 ? `${first.slice(0, 59)}…` : first;
}

/** A result's text with more after it, and the debugger's noise taken out of the command's output. */
function runResult(result: AgentToolResult<unknown>, more: string): AgentToolResult<undefined> {
	const said = result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
	return text(`${withoutDebuggerNoise(said)}${more}`);
}

/**
 * Runs a command under the debugger: the editor server gives the environment its debuggers need, the command runs as
 * bash's do, and the editor server follows its processes until it ends, when the answer says which it followed, with
 * what its probes recorded. A command the debugger cannot follow is stopped, since its test hosts would wait for it.
 */
async function runUnderDebugger(
	shell: ShellSettings,
	toolCallId: string,
	params: DebugParams,
	signal: Parameters<DebugExecute>[2],
	onUpdate: Parameters<DebugExecute>[3],
	ctx: Parameters<DebugExecute>[4],
	editor: EditorLink,
	context: FormatContext,
): Promise<AgentToolResult<undefined>> {
	const command = needs(params.command, "run needs the command to run, as bash takes it");
	const owner = ctx.sessionManager.getSessionId();
	const progress = progressReporter(onUpdate);
	const prepared = await editor
		.request<{ id: string; env: Record<string, string>; problem?: string; problems?: string[] }>(
			"debug",
			{ action: "run", command, cwd: ctx.cwd, owner },
			{ signal, onProgress: progress.update },
		)
		.finally(() => progress.stop());
	const id = prepared.id;
	const stopper = new AbortController();
	let running = true;
	let lost = false;
	// An editor server that stops, as one that crashed, leaves the command's .NET test hosts waiting for a debugger that
	// never comes, so the command is stopped, as one the debugger cannot follow is.
	void editor.whenDisconnected().then(() => {
		if (!running) return;
		lost = true;
		receiveDebugEvent({
			kind: "run-stopped",
			run: id,
			app: commandName(command),
			why: "the editor server stopped, so the debugger no longer follows it",
			at: Date.now(),
		});
	});
	let background: BackgroundCommand | undefined;
	// Why, the debugger's event says, which the answer or a message carries.
	shared.runs.set(id, {
		stop() {
			if (background) void backgroundCommands().stop(background.id, "agent");
			else stopper.abort();
		},
	});
	let started: Promise<unknown> = Promise.resolve();
	let ending: Promise<RunFollowed> | undefined;
	/** Tells the editor server the command ended, after it heard it started, and has which processes it followed. */
	const end = () => {
		running = false;
		ending ??=
			// A new editor server would know nothing of the command.
			(
				lost
					? Promise.resolve<RunFollowed>({ processes: [], node: [], problem: "the editor server stopped while it ran" })
					: started
							.catch(() => undefined)
							.then(() => editor.request<RunFollowed>("debug", { action: "run-ended", id, owner }))
							.catch((error: Error): RunFollowed => ({ processes: [], node: [], problem: error.message }))
			).finally(() => shared.runs.delete(id));
		return ending;
	};
	const hooks: CommandHooks = {
		environment: (env) => withDebugger(env, prepared.env),
		started: (pid) => {
			started = editor.request("debug", { action: "run-started", id, pid, owner });
			started.catch((error: Error) => log("agent", `the debugger could not follow ${command}: ${error.message}`));
		},
		inBackground: (moved) => {
			background = moved;
		},
		ended: () => void end(),
	};
	const problem = prepared.problem ? `\nIts Node processes run without the debugger: ${prepared.problem}.` : "";
	const hookProblems = (prepared.problems ?? []).map((each) => `\n${each}.`).join("");
	try {
		const result = await runCommand(
			shell,
			toolCallId,
			{ command, timeout: params.timeout, run_in_background: params.background },
			signal ? AbortSignal.any([signal, stopper.signal]) : stopper.signal,
			onUpdate,
			ctx,
			hooks,
		);
		if (background) {
			return runResult(
				result,
				`\nThe debugger follows it until it ends; its probes' hits reach you as messages.${problem}${hookProblems}${takePending(context)}`,
			);
		}
		const followed = await end();
		return runResult(result, `\n\n${followedText(followed)}${hookProblems}${takePending(context, "While it ran")}`);
	} catch (error) {
		const followed = await end();
		const message = withoutDebuggerNoise((error as Error).message);
		throw new Error(`${message}\n\n${followedText(followed)}${hookProblems}${takePending(context, "While it ran")}`);
	}
}

export function debugTool(
	link: (ctx: ExtensionContext) => EditorLink,
	shell: ShellSettings,
): ToolDefinition<typeof debugParameters> {
	return {
		name: "debug",
		label: "debug",
		description:
			"Debug the project's apps, in .NET, Node, Python, Go, Rust, C and C++, its front end in the browser, and its tests with the editor's debugger, which the user sees. run runs a command as bash does, such as dotnet test, npx vitest run, pytest, go test or cargo test, with the debugger following its .NET test hosts, Node and Python processes and the programs go and cargo build, so probes set before it apply from its start: the answer has its output and what its probes recorded. attach to a run (as the runs tool names it), a process, or the project's browser, which the ui tool drives, where probes on the front end's source files (.tsx, .vue and the like) apply through its source maps; it stays attached across restarts. A Python process takes the debugger only in a run or a command run under it. A MAUI app's run on Android takes the debugger as it runs; on an iOS simulator, attaching starts the app again. A probe records values each time a line runs and lets the app go on at once, so it costs the app milliseconds: use probes to see what code does with real values, rather than adding logging. exceptions records exceptions the same way. A pause (break) stops the app so you can inspect values, step and continue; the app's requests may time out meanwhile, so pause only to follow code step by step. Hits and exceptions you are not waiting for reach you as a message, so the user can reproduce a problem while you wait.",
		promptSnippet:
			"Run tests and commands under the debugger, attach it to runs, set probes and pauses, record exceptions, inspect and step",
		promptGuidelines: [
			"Use the debug tool's probes to see the values a running app's code works with, rather than adding logging to the code.",
			"To see what a test's code does, set probes with the debug tool, then run the test with debug run rather than bash.",
		],
		parameters: debugParameters,
		async execute(toolCallId, params, signal, onUpdate, ctx) {
			const session = ctx.sessionManager.getSessionId();
			shared.sessions.add(session);
			shared.cwd = ctx.cwd;
			const context: FormatContext = { cwd: ctx.cwd, sessions: shared.sessions };
			if (params.action === "wait") {
				const seconds = params.timeout ?? DEFAULT_WAIT_SECONDS;
				const how = shared.pending.length > 0 ? "events" : await waitForEvents(seconds, signal);
				const events = shared.pending.splice(0);
				if (events.length > 0) return text(eventsText(events, context));
				return text(how === "stopped" ? "Stopped waiting; nothing came." : `Nothing came in ${seconds} s.`);
			}
			if (params.action === "run") {
				shared.calls += 1;
				try {
					return await runUnderDebugger(shell, toolCallId, params, signal, onUpdate, ctx, link(ctx), context);
				} finally {
					shared.calls -= 1;
					if (shared.pending.length > 0) shared.timer = setTimeout(flush, QUIET_MS);
				}
			}
			const progress = progressReporter(onUpdate);
			shared.calls += 1;
			const ask = <T>(request: Record<string, unknown>) =>
				link(ctx).request<T>(
					"debug",
					{ ...request, action: params.action, owner: session },
					{
						signal,
						onProgress: progress.update,
					},
				);
			try {
				const answer = await answerFor(params, ctx, context, ask);
				return text(`${answer}${takePending(context)}`);
			} finally {
				progress.stop();
				shared.calls -= 1;
				// What came after the answer took the rest.
				if (shared.pending.length > 0) shared.timer = setTimeout(flush, QUIET_MS);
			}
		},
	};
}

type Ask = <T>(request: Record<string, unknown>) => Promise<T>;

async function answerFor(
	params: DebugParams,
	ctx: ExtensionContext,
	context: FormatContext,
	ask: Ask,
): Promise<string> {
	switch (params.action) {
		case "attach": {
			if (params.browser) return attachBrowser(params, ctx, ask);
			const target =
				params.pid !== undefined
					? { pid: params.pid }
					: { run: await runFolder(ctx, needs(params.run, "attach needs a run's name or a pid")) };
			const answer = await ask<{ attachment: DebugAttachment; marks: number }>(target);
			const marks = answer.marks > 0 ? `; its ${answer.marks} probes and pauses apply` : "";
			return `${attachmentText(answer.attachment)}${marks}. It stays attached across restarts until you detach.`;
		}
		case "detach": {
			const target =
				params.pid !== undefined
					? { pid: params.pid }
					: params.run
						? { run: await runFolder(ctx, params.run) }
						: params.browser
							? { browser: { dir: projectBrowserFolder(ctx.cwd).dir } }
							: {};
			const answer = await ask<{ detached: string[] }>(target);
			return answer.detached.length > 0
				? `Detached from ${answer.detached.join(", ")}; the apps run on.`
				: "The debugger was attached to none of them.";
		}
		case "probe":
		case "break": {
			const file = needs(params.file, `${params.action} needs a file, a line and the line's text`);
			const answer = await ask<{ mark: DebugMark; note?: string }>({
				path: resolve(ctx.cwd, file.startsWith("@") ? file.slice(1) : file),
				line: needs(params.line, `${params.action} needs the line`),
				text: needs(params.text, `${params.action} needs the line's text`),
				condition: params.condition ?? null,
				expressions: params.action === "probe" && params.expressions?.length ? params.expressions : null,
				hits: params.hits ?? null,
			});
			const note = answer.note ? ` (${answer.note})` : "";
			const what = params.action === "probe" ? "Probe" : "Pause";
			const after =
				params.action === "probe"
					? "Its hits come back in wait's answer, or as a message."
					: "It stops the app there until you continue it; wait tells when it does.";
			return `${what} ${markText(answer.mark, context)}${note}. ${after}`;
		}
		case "exceptions": {
			const mode = params.mode ?? "thrown";
			const answer = await ask<{ mode: string; count?: number; sessions: number }>({
				mode,
				hits: params.hits ?? null,
			});
			if (mode === "off") return "No longer recording exceptions.";
			const where = answer.sessions === 0 ? "; no debugger is attached yet" : ` in ${answer.sessions} debug sessions`;
			return `Recording the next ${answer.count} exceptions ${mode === "thrown" ? "thrown" : "nothing handles"}${where}; the app goes on after each.`;
		}
		case "remove": {
			const answer = await ask<{ removed: string[] }>({ id: needs(params.id, "remove needs an id, as list shows") });
			return `Removed ${answer.removed.join(", ")}.`;
		}
		case "list":
			return listText(await ask<DebugList>({}), context);
		case "inspect": {
			const answer = await ask<StopResult>({
				expressions: params.expressions?.length ? params.expressions : null,
				ref: params.ref ?? null,
				frame: params.frame ?? null,
			});
			const at = answer.place ? ` at ${placeText(answer.place, context)}` : "";
			const shown = valueLines(answer.values, true);
			return limited([`${answer.app}${at}:`, ...(shown.length > 0 ? shown : ["  (nothing)"])].join("\n"));
		}
		case "step":
		case "continue": {
			const answer = await ask<{
				stopped?: DebugEvent;
				running?: boolean;
				ended?: boolean;
				continued?: string;
				app?: string;
			}>({
				how: params.how ?? "over",
			});
			if (answer.stopped) return limited(eventLines(answer.stopped, context).join("\n"));
			if (answer.continued) return `${answer.continued} goes on.`;
			if (answer.ended) return `${answer.app}'s debug session ended before it stopped again.`;
			return `${answer.app} runs on and has not stopped again in 10 s; wait tells when it does.`;
		}
		case "wait":
		case "run":
			throw new Error(`${params.action} is answered before it gets here`);
	}
}

/**
 * Attaches the debugger to the project's browser, starting it unseen if it does not run: js-debug maps its scripts to
 * the front end's folder through their source maps, so probes on its source files apply.
 */
async function attachBrowser(params: DebugParams, ctx: ExtensionContext, ask: Ask): Promise<string> {
	const { folder } = await openProjectBrowser(ctx.cwd, () => {});
	const root = workspaceFor(ctx.cwd).root;
	const mapping = await sourceMapping(root, params.root ? resolve(ctx.cwd, params.root) : undefined);
	const answer = await ask<{ attachment: DebugAttachment; marks: number }>({
		browser: {
			dir: folder.dir,
			record: folder.record,
			webRoot: mapping.webRoot,
			sourceMapPathOverrides: mapping.sourceMapPathOverrides,
		},
	});
	const shown = (folder: string) => relative(ctx.cwd, folder) || ".";
	const marks = answer.marks > 0 ? `; its ${answer.marks} probes and pauses apply` : "";
	const others =
		mapping.others.length > 0
			? ` The checkout's other front ends are in ${mapping.others.map(shown).join(", ")}; attach with root to map to one.`
			: "";
	return `${attachmentText(answer.attachment)}${marks}. Its pages' scripts map to ${shown(mapping.webRoot)} through their source maps; it stays attached as the browser is shown or hidden, until you detach.${others}`;
}

/** A message of the debugger's in the transcript: one line, with what it recorded when you expand tool output. */
class DebugMessage implements Component {
	readonly #lines: (width: number) => string[];

	constructor(lines: (width: number) => string[]) {
		this.#lines = lines;
	}

	invalidate(): void {}

	render(width: number): string[] {
		return this.#lines(width).map((line) => truncateToWidth(line, width, "…"));
	}
}

let listening = false;

export function debugInterface(pi: ExtensionAPI, link: (ctx: ExtensionContext) => EditorLink): void {
	pi.registerTool(debugTool(link, { settings: () => shellSettings(pi), environment: callersEnvironment }));
	pi.registerMessageRenderer<{ summary: string }>(DEBUG_MESSAGE, (message, options, theme) => {
		const content = typeof message.content === "string" ? message.content : "";
		return new DebugMessage(() => {
			const pad = " ".repeat(options.outputPad);
			const head = `${pad}${theme.fg("accent", "◇ debug")} ${theme.fg("muted", message.details?.summary ?? "")}`;
			if (!options.expanded) return [head];
			return [head, ...content.split("\n").map((line) => theme.fg("dim", `${pad}  ${line}`))];
		});
	});
	pi.on("session_start", (_event, ctx) => {
		shared.pi = pi;
		shared.cwd = ctx.cwd;
		shared.sessions.add(ctx.sessionManager.getSessionId());
		flush();
		if (listening) return;
		listening = true;
		onHandoffEnd(flush);
	});
	pi.on("session_shutdown", () => {
		if (shared.pi === pi) shared.pi = undefined;
	});
}
