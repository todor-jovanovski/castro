// The agent's runs (the spec's "Running and debugging", docs/phase-4-plan.md's step 1): the runs tool, which lists run
// configurations and runs, and starts, restarts, stops, reads and waits on runs in the herdr workspace the agent works
// in; and the end of a run the agent started, which reaches it as a message, as a background command's end does.
import { join } from "node:path";
import {
	type AgentToolResult,
	DEFAULT_MAX_BYTES,
	type ExtensionAPI,
	type ExtensionContext,
	getShellConfig,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { type Component, truncateToWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { lastLines } from "../background/describe.ts";
import { workspaceOf } from "../editor/workspace.ts";
import { HerdrApi } from "../herdr/api.ts";
import { herdrPlace } from "../herdr/place.ts";
import { type BackgroundEndDetails, RUN_MESSAGE } from "../history/entries.ts";
import { log } from "../log.ts";
import type { RunConfiguration } from "../runs/configuration.ts";
import {
	configurationsBySource,
	describeConfiguration,
	describeGroup,
	describeRun,
	readinessText,
	runState,
} from "../runs/describe.ts";
import { type Discovery, discover } from "../runs/discover.ts";
import { RECORD_FILE, type RunRecord, readJson } from "../runs/records.ts";
import {
	isRunning,
	lineMatcher,
	liveRuns,
	type Run,
	type RunsContext,
	readOutput,
	runOf,
	startRun,
	stopRun,
	waitFor,
} from "../runs/runs.ts";
import { callersEnvironment } from "./environment.ts";
import { handoffUnderWay, onHandoffEnd } from "./handoff.ts";
import { shellEnvironment, shellSettings } from "./package-environment.ts";

const DEFAULT_WAIT_SECONDS = 600;
/** How long a run waits for one it comes after that has no readiness signal of its own. */
const UNSIGNALLED_WAIT_SECONDS = 60;
/** How many lines a run's end message carries, and read gives by default with lines. */
const END_LINES = 20;
/** How many matching lines read gives at most. */
const MATCHES = 200;
/** How many run configurations list names before it asks for a filter. */
const LISTED = 150;
const WATCH_MS = 1000;

type Action = "list" | "start" | "restart" | "stop" | "read" | "wait";

const runsParameters = Type.Object({
	action: Type.Unsafe<Action>({
		type: "string",
		enum: ["list", "start", "restart", "stop", "read", "wait"],
		description:
			"list: run configurations, groups and runs, or one configuration in full; start: a run configuration or group, with what it comes after; restart; stop; read: what a run wrote since you last read it, its last lines, or the lines matching a pattern; wait: until a run is ready, writes a pattern or ends",
	}),
	name: Type.Optional(
		Type.String({
			description: "A run configuration's or group's name, as npm:web/dev; list takes one to show it in full",
		}),
	),
	filter: Type.Optional(Type.String({ description: "list: only names containing this" })),
	pattern: Type.Optional(
		Type.String({ description: "read: the lines matching this regular expression; wait: until a line matches it" }),
	),
	lines: Type.Optional(Type.Number({ description: "read: the run's last lines, this many" })),
	until: Type.Optional(
		Type.Unsafe<"ready" | "end">({
			type: "string",
			enum: ["ready", "end"],
			description: "wait: until the run is ready (the default) or ends",
		}),
	),
	timeout: Type.Optional(
		Type.Number({ description: `wait: how many seconds to wait at most, ${DEFAULT_WAIT_SECONDS} by default` }),
	),
});

function text(value: string): AgentToolResult<undefined> {
	return { content: [{ type: "text", text: value }], details: undefined };
}

/** What the runs tool needs of the agent: its herdr place, checkout and project, and how it runs commands. */
async function runsContext(pi: ExtensionAPI, ctx: ExtensionContext): Promise<RunsContext & { projectDir: string }> {
	const place = await herdrPlace(process.env);
	if (!place) {
		throw new Error(
			"Runs need herdr, where each run gets a pane of its own; this agent does not run in herdr. Use bash's run_in_background instead.",
		);
	}
	const workspace = workspaceOf(ctx.cwd);
	const shellPath = shellSettings(pi).getShellPath();
	return {
		api: new HerdrApi(place.session),
		place: { session: place.session, workspace: place.workspace, root: workspace.root },
		env: callersEnvironment(shellEnvironment()),
		shell: getShellConfig(shellPath),
		by: "agent",
		agent: { pid: process.pid, session: ctx.sessionManager.getSessionId() },
		projectDir: workspace.projectDir,
	};
}

/** What the agent last read of each run, by its folder and generation, in bytes. */
const readUpTo = new Map<string, number>();
/** The runs whose end the agent waits on with the tool, which tells it of the end itself. */
const waitedOn = new Set<string>();

/** The runs tool. */
export function runsTool(pi: ExtensionAPI): ToolDefinition<typeof runsParameters> {
	return {
		name: "runs",
		label: "runs",
		description:
			"Run the project's apps: list the run configurations Castro finds (launchSettings.json, npm scripts, Makefile and just targets, VS Code's tasks and launch configurations, docker compose services) and the run file's, and start, restart, stop, read and wait on runs. Each run has a pane of its own in the herdr workspace's runs tab, which the user sees, and runs on after you quit; a run you started that ends on its own reaches you as a message. Write what you work out about running the project, such as a readiness signal, what a run waits for or a group, in the run file that list names, so later sessions need not work it out again.",
		promptSnippet: "List, start, restart, stop, read and wait on the project's runs, in herdr panes the user sees",
		promptGuidelines: [
			"Use the runs tool, rather than bash's run_in_background, for the project's apps and servers, which should keep running for the user and later sessions.",
		],
		parameters: runsParameters,
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const context = await runsContext(pi, ctx);
			const named = () => {
				if (!params.name) throw new Error(`${params.action} needs a name, as list shows them`);
				return params.name;
			};
			switch (params.action) {
				case "list":
					return text(await listText(context, params.name, params.filter));
				case "start":
				case "restart":
					return text(await startText(context, named(), params.action, signal));
				case "stop": {
					const run = runNamed(context, named());
					const record = await stopRun(context, run);
					return text(describeRun(record, Date.now()));
				}
				case "read":
					return text(readText(runNamed(context, named()), params));
				case "wait":
					return text(await waitText(runNamed(context, named()), params, signal));
			}
		},
	};
}

function discoverFor(context: RunsContext & { projectDir: string }): Promise<Discovery> {
	return discover(context.place.root, { projectDir: context.projectDir, env: context.env });
}

function runNamed(context: RunsContext, name: string): Run {
	const run = runOf(context, name);
	if (!run) throw new Error(`No run of ${name} is in this herdr workspace; start it, or list the runs there are`);
	return run;
}

async function listText(
	context: RunsContext & { projectDir: string },
	name: string | undefined,
	filter: string | undefined,
): Promise<string> {
	const discovery = await discoverFor(context);
	const now = Date.now();
	if (name) {
		const configuration = discovery.configurations.find((each) => each.name === name);
		const group = discovery.groups.find((each) => each.name === name);
		const run = runOf(context, name);
		if (!configuration && !group && !run) throw new Error(`There is no run configuration or group ${name}`);
		return [
			...(configuration ? [describeConfiguration(configuration)] : []),
			...(group ? [`Group${describeGroup(group)}`] : []),
			...(run ? [`Its run: ${describeRun(run.record, now)}`, `Its output: ${run.record.log}`] : []),
		].join("\n");
	}
	const matches = (each: { name: string }) => !filter || each.name.toLowerCase().includes(filter.toLowerCase());
	const runs = (await liveRuns(context)).filter(({ record }) => matches(record));
	const configurations = discovery.configurations.filter(matches);
	const groups = discovery.groups.filter(matches);
	const lines = [
		runs.length > 0 ? "Runs in this herdr workspace:" : "No runs in this herdr workspace.",
		...runs.map(({ record }) => `  ${describeRun(record, now)}`),
	];
	if (configurations.length > LISTED) {
		lines.push(`${configurations.length} run configurations; list with a filter to narrow them.`);
	} else if (configurations.length > 0) {
		lines.push("Run configurations, by where they come from:", ...configurationsBySource(configurations));
	} else {
		lines.push(filter ? `No run configurations match ${filter}.` : "No run configurations found.");
	}
	if (groups.length > 0) lines.push("Groups:", ...groups.map(describeGroup));
	if (discovery.problems.length > 0)
		lines.push("Left out or mistaken:", ...discovery.problems.map((line) => `  ${line}`));
	lines.push(`The run file, your notes on running this project: ${discovery.runFiles.private}`);
	return lines.join("\n");
}

async function startText(
	context: RunsContext & { projectDir: string },
	name: string,
	action: "start" | "restart",
	signal: AbortSignal | undefined,
): Promise<string> {
	const discovery = await discoverFor(context);
	const byName = new Map(discovery.configurations.map((each) => [each.name, each]));
	const group = discovery.groups.find((each) => each.name === name);
	const said: string[] = [];
	const started = new Set<string>();
	const start = async (wanted: string, how: "start" | "restart") => {
		if (started.has(wanted)) return;
		started.add(wanted);
		const configuration = byName.get(wanted) ?? fromRecord(context, wanted);
		if (!configuration) throw new Error(`There is no run configuration ${wanted}; list shows them`);
		for (const before of configuration.after) {
			await start(before, "start");
			said.push(await untilReadyForOthers(context, before, wanted, signal));
		}
		const { run, already } = await startRun(context, configuration, how);
		if (!already) watchEnd(run);
		said.push(
			already
				? `${describeRun(run.record, Date.now())}; it was running already.`
				: `Started ${configuration.name}: $ ${configuration.command}, ready on ${readinessText(configuration.ready)}.`,
		);
	};
	if (group) {
		for (const member of group.runs) await start(member, action);
	} else {
		await start(name, action);
	}
	said.push("wait tells when it is ready, and read gives its output.");
	return said.join("\n");
}

/** A run configuration that is no longer discovered, as its run last ran it, so it can still be restarted. */
function fromRecord(context: RunsContext, name: string): RunConfiguration | undefined {
	const run = runOf(context, name);
	if (!run) return undefined;
	const spec = readJson<{ command: string; cwd: string; env: Record<string, string> }>(join(run.dir, "spec.json"));
	if (!spec) return undefined;
	return {
		name,
		source: "its last run",
		command: spec.command,
		cwd: spec.cwd,
		env: spec.env,
		after: [],
		...(run.record.ready ? { ready: run.record.ready } : {}),
	};
}

/**
 * Waits until a run another waits for is ready, or ended well, as a build another run needs does. One without a
 * readiness signal of its own, which no known server's line may ever make ready, is waited on for a minute at most.
 */
async function untilReadyForOthers(
	context: RunsContext,
	name: string,
	waiting: string,
	signal: AbortSignal | undefined,
): Promise<string> {
	const run = runNamed(context, name);
	const ownSignal = !!run.record.ready;
	const seconds = ownSignal ? DEFAULT_WAIT_SECONDS : UNSIGNALLED_WAIT_SECONDS;
	let record: RunRecord;
	try {
		record = await waitFor(run.dir, (each) => !!each.readyAt || !isRunning(each), seconds * 1000, signal);
	} catch (error) {
		if (!ownSignal && !signal?.aborted) {
			const now = readJson<RunRecord>(join(run.dir, RECORD_FILE)) ?? run.record;
			return `${describeRun(now, Date.now())}; it printed no line Castro knows a server is ready by, so ${waiting} started after ${seconds}s. Give ${name} a readiness signal in the run file.`;
		}
		throw new Error(
			`${waiting} waits for ${name}, which is not ready: ${(error as Error).message}. Give ${name} a readiness signal in the run file, or wait for a pattern of its own.`,
		);
	}
	if (record.readyAt || (record.state === "exited" && record.exitCode === 0)) return describeRun(record, Date.now());
	throw new Error(`${waiting} was not started: ${name} ${runState(record, Date.now())}`);
}

function readText(run: Run, params: { pattern?: string; lines?: number }): string {
	const now = Date.now();
	const head = [describeRun(run.record, now)];
	if (params.pattern) {
		const pattern = new RegExp(params.pattern);
		const all = readOutput(run.record, 0, 32 * 1024 * 1024).text.split("\n");
		const matching = all.filter((line) => pattern.test(line));
		const shown = matching.slice(-MATCHES);
		head.push(
			matching.length === 0
				? `No lines match /${params.pattern}/.`
				: `${matching.length} lines match${matching.length > MATCHES ? `, the last ${MATCHES} shown` : ""}:\n${shown.join("\n")}`,
		);
	} else if (params.lines) {
		const tail = lastLines(readOutput(run.record, 0, DEFAULT_MAX_BYTES).text, Math.max(1, Math.floor(params.lines)));
		head.push(tail ? `Its last lines:\n${tail}` : "It wrote no output.");
	} else {
		const key = `${run.dir}#${run.record.generation}`;
		const read = readOutput(run.record, readUpTo.get(key) ?? 0, DEFAULT_MAX_BYTES);
		readUpTo.set(key, read.size);
		const skipped = read.skipped ? `[${read.skipped} earlier bytes are in ${run.record.log}]\n` : "";
		head.push(read.text.trim() ? `New output:\n${skipped}${read.text.replace(/\n+$/, "")}` : "No new output.");
	}
	head.push(`Full output: ${run.record.log}`);
	return head.join("\n");
}

async function waitText(
	run: Run,
	params: { pattern?: string; until?: "ready" | "end"; timeout?: number },
	signal: AbortSignal | undefined,
): Promise<string> {
	const seconds = params.timeout ?? DEFAULT_WAIT_SECONDS;
	const matching = params.pattern ? lineMatcher(new RegExp(params.pattern)) : undefined;
	const generation = run.record.generation;
	let matched: string | undefined;
	const done = (record: RunRecord) => {
		if (record.generation !== generation) return true;
		if (matching) {
			matched = matching(record);
			return matched !== undefined || !isRunning(record);
		}
		if (params.until === "end") return !isRunning(record);
		return !!record.readyAt || !isRunning(record);
	};
	const key = run.dir;
	waitedOn.add(key);
	let record: RunRecord;
	let why = "";
	try {
		record = await waitFor(run.dir, done, seconds * 1000, signal);
	} catch {
		record = readJson<RunRecord>(join(run.dir, RECORD_FILE)) ?? run.record;
		why = signal?.aborted ? "Stopped waiting; it runs on.\n" : `Not done after ${seconds}s; it runs on.\n`;
	} finally {
		waitedOn.delete(key);
	}
	if (!isRunning(record)) forget(run.dir);
	const found = matched ? `Matched: ${matched}\n` : "";
	const tail = lastLines(readOutput(record, 0, DEFAULT_MAX_BYTES).text, END_LINES);
	return `${why}${found}${describeRun(record, Date.now())}\n${tail ? `Its last lines:\n${tail}` : "It wrote no output."}\nFull output: ${record.log}`;
}

// The ends of the runs this agent started, told as messages.

interface Watched {
	name: string;
	generation: number;
	request: string;
}

const watched = new Map<string, Watched>();
const shared: { pi?: ExtensionAPI; timer?: NodeJS.Timeout; endedBetween: RunRecord[] } = { endedBetween: [] };

function watchEnd(run: Run): void {
	watched.set(run.dir, { name: run.record.name, generation: run.record.generation, request: run.record.request.id });
	shared.timer ??= setInterval(checkEnds, WATCH_MS).unref();
}

function forget(dir: string): void {
	watched.delete(dir);
	if (watched.size === 0 && shared.timer) {
		clearInterval(shared.timer);
		shared.timer = undefined;
	}
}

function checkEnds(): void {
	for (const [dir, watch] of watched) {
		const record = readJson<RunRecord>(join(dir, RECORD_FILE));
		if (!record || record.request.id !== watch.request || record.generation !== watch.generation) {
			forget(dir);
			continue;
		}
		if (isRunning(record) || waitedOn.has(dir)) continue;
		forget(dir);
		if (record.state === "exited") reportEnd(record);
	}
}

function reportEnd(record: RunRecord): void {
	const { pi } = shared;
	if (!pi || handoffUnderWay()) {
		shared.endedBetween.push(record);
		return;
	}
	const said = runState(record, Date.now());
	log("runs", `${record.name} ${said}`);
	const tail = lastLines(readOutput(record, 0, DEFAULT_MAX_BYTES).text, END_LINES);
	const content = [
		`Run ${record.name} ${said}.`,
		`$ ${record.command}`,
		tail ? `Its last lines:\n${tail}` : "It wrote no output.",
		`Full output: ${record.log}`,
	].join("\n");
	const details: BackgroundEndDetails = { id: record.name, command: record.command, state: record.state, said, tail };
	pi.sendMessage(
		{ customType: RUN_MESSAGE, content, display: true, details },
		{ triggerTurn: true, deliverAs: "steer" },
	);
}

/** A run's end in the transcript: one line, with its last lines when you expand tool output. */
class EndMessage implements Component {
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

export function runsInterface(pi: ExtensionAPI): void {
	pi.registerTool(runsTool(pi));
	pi.registerMessageRenderer<BackgroundEndDetails>(RUN_MESSAGE, (message, options, theme) => {
		const details = message.details;
		if (!details) return undefined;
		const ok = details.said.startsWith("exited with code 0 ");
		const mark = theme.fg(ok ? "success" : "error", ok ? "✓" : "✗");
		return new EndMessage(() => {
			const pad = " ".repeat(options.outputPad);
			const head = `${pad}${mark} ${theme.fg("accent", `run ${details.id}`)} ${theme.fg("muted", details.said)} ${theme.fg("dim", `$ ${details.command}`)}`;
			if (!options.expanded || !details.tail) return [head];
			return [head, ...details.tail.split("\n").map((line) => theme.fg("dim", `${pad}  ${line}`))];
		});
	});
	pi.on("session_start", () => {
		shared.pi = pi;
		for (const record of shared.endedBetween.splice(0)) reportEnd(record);
		if (listening) return;
		listening = true;
		onHandoffEnd(() => {
			for (const record of shared.endedBetween.splice(0)) reportEnd(record);
		});
	});
	pi.on("session_shutdown", () => {
		if (shared.pi === pi) shared.pi = undefined;
	});
}
