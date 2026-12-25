// What the agent's tools are called on the page: what a step does while it goes on and what it did, to what, and what
// came of it in a few words. A tool Castro has no words for is called by its own name, or as its extension draws it.
import { homedir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { BACKGROUND_MOVED, BACKGROUND_STARTED } from "../../history/entries.ts";
import type { ToolData, ToolResult } from "./pi-screen.ts";

export interface StepWords {
	/** What it does and what it did, as Reading and Read. */
	doing: string;
	did: string;
	/** What it does as a status says it, without what it does it to, where `doing` alone does not. */
	status?: string;
	/** What it does it to. */
	target?: string;
	/** The file the target names, and the line in it. */
	file?: { path: string; line?: number };
	/** Where it looks, as the folder of a search. */
	within?: { name: string; path?: string }[];
	/** What the paths it finds are relative to, where that is not the session's folder. */
	from?: string;
	/** What came of it, once it is over. */
	figure?: string;
	/** `run` for a command, shown as one, and `change` for what changes a file, whose mark lasts. */
	kind: "look" | "run" | "change" | "say";
}

type Args = Record<string, unknown>;
const string = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const count = (value: number, name: string, names = `${name}s`) =>
	`${value.toLocaleString("en-US")} ${value === 1 ? name : names}`;

/** The text of a result, without pi's own notes at its end where they say what the step says itself. */
export function outputOf(result: ToolResult | undefined): string {
	const text = (result?.content ?? [])
		.flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
		.join("\n");
	return stripTerminalSequences(text).replace(/\r\n?/g, "\n");
}

/** A path as the page shows it: relative to the session's folder, or under ~. */
export function shownPath(path: string, cwd: string, home = homedir()): string {
	const full = path.startsWith("~/") ? resolve(home, path.slice(2)) : resolve(cwd, path);
	const inside = relative(cwd, full);
	if (inside === "") return ".";
	if (!inside.startsWith(`..${sep}`) && inside !== ".." && !isAbsolute(inside)) return inside;
	const under = relative(home, full);
	return under && !under.startsWith("..") && !isAbsolute(under) ? `~/${under}` : full;
}

function fileOf(args: Args, cwd: string, line?: number): Pick<StepWords, "target" | "file"> {
	const path = string(args.path) ?? string(args.file_path);
	if (!path) return {};
	const full = path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : resolve(cwd, path.replace(/^@/, ""));
	return { target: shownPath(full, cwd), file: { path: full, ...(line ? { line } : {}) } };
}

/** The folder a search is in, where it is not the session's own. */
function folderOf(args: Args, cwd: string): { name: string; path: string }[] {
	const { target: name = ".", file } = fileOf(args, cwd);
	return file && name !== "." ? [{ name, path: file.path }] : [];
}

/** The lines a read asked for, as :12-40. */
function rangeOf(args: Args): string {
	const [offset, limit] = [args.offset, args.limit].map((value) => (value == null ? undefined : Number(value)));
	if (offset === undefined && limit === undefined) return "";
	const from = offset && offset > 0 ? offset : 1;
	return limit && limit > 0 ? `:${from}-${from + limit - 1}` : `:${from}`;
}

const lines = (text: string) => text.split("\n").filter((line) => line.trim() !== "");
/** The note pi ends a cut output with. */
const PI_NOTE =
	/\n*\[(?:Showing|Output truncated|Truncated|\d[\d,]* more|Use offset|Full output|First line)[^\n]*\]\s*$/i;

/** What a test run, a build or a linter says of itself at the end of its output. */
const SUMMARIES = [
	/^test result: (?:ok|FAILED)\. (\d+ passed; \d+ failed)/,
	/^\s*(?:Tests?|Test Files)[: ]+(.*\b(?:passed|failed)\b.*?)(?:\s*\(\d+\))?$/i,
	/^\s*(\d+ (?:passing|passed|failing|failed)\b[^,;(]*)/i,
	/^=+ ?(.*\b(?:passed|failed)\b.*?) ?=+$/,
	/\b(Found \d+ errors?)\b/,
	/^\s*(\d+ (?:errors?|warnings?|problems?)\b.*)$/i,
	/^(Build succeeded|BUILD SUCCESSFUL|Compiled successfully)\b/i,
];

/** What came of a command in a few words: what it says of itself, its one line, or how many lines it wrote. */
export function outcomeOf(output: string): string | undefined {
	const said = lines(output);
	if (said.length === 0) return undefined;
	for (const line of said.slice(-14).reverse()) {
		for (const summary of SUMMARIES) {
			const found = summary.exec(line)?.[1]?.trim();
			if (found && found.length <= 48) return found.replace(/\s+/g, " ").replace(/\s*\|\s*/g, ", ");
		}
	}
	const [only = ""] = said;
	if (said.length === 1 && only.trim().length <= 56) return only.trim();
	return count(said.length, "line");
}

/** How a failed command ended, off the line pi puts after its output. */
function failureOf(output: string): { said: string; output: string } {
	const ends: [RegExp, (match: RegExpExecArray) => string][] = [
		[/\n*Command exited with code (-?\d+)\s*$/, (match) => `exit ${match[1]}`],
		[/\n*Command timed out after ([\d.]+) seconds?\s*$/, (match) => `timed out after ${match[1]}s`],
		[/\n*(?:Command|Operation) aborted\s*$/, () => "stopped"],
	];
	for (const [pattern, said] of ends) {
		const match = pattern.exec(output);
		if (match) return { said: said(match), output: output.slice(0, match.index) };
	}
	return { said: "failed", output };
}

export interface CommandOutput {
	/** What it wrote, without what pi adds. */
	text: string;
	figure?: string;
	/** Where all of it is, where pi cut it. */
	log?: string;
}

/** What a command wrote, and what came of it. */
export function commandOutput(result: ToolResult | undefined, isOver: boolean): CommandOutput {
	const details = result?.details as { fullOutputPath?: string } | undefined;
	const all = outputOf(result);
	const failure = isOver && result?.isError ? failureOf(all) : undefined;
	const id = [BACKGROUND_STARTED, BACKGROUND_MOVED].flatMap((said) =>
		all.startsWith(said) ? [/^\w+/.exec(all.slice(said.length))?.[0]] : [],
	)[0];
	if (id)
		return { text: "", figure: `${all.startsWith(BACKGROUND_MOVED) ? "moved to" : "in"} the background as ${id}` };
	const text = (failure?.output ?? all).replace(PI_NOTE, "").replace(/\s+$/, "");
	const none = text === "(no output)";
	return {
		text: none ? "" : text,
		figure: isOver ? (failure?.said ?? (none ? undefined : outcomeOf(text))) : undefined,
		...(details?.fullOutputPath ? { log: details.fullOutputPath } : {}),
	};
}

/** A command as the page shows it: without a step into the folder it runs in anyway. */
export function shownCommand(command: string, cwd: string): string {
	const into = /^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))\s*(?:&&|;)\s*/.exec(command);
	const folder = into && (into[1] ?? into[2] ?? into[3]);
	return (
		folder && resolve(cwd, folder.replace(/^~(?=\/|$)/, homedir())) === cwd ? command.slice(into[0].length) : command
	).trim();
}

type Teller = (args: Args, context: { cwd: string; output: string; result?: ToolResult }) => StepWords;

const quoted = (text: string | undefined) => (text ? `“${text}”` : undefined);

const WORDS: Record<string, Teller> = {
	read: (args, { cwd, output, result }) => {
		const { target, file } = fileOf(args, cwd, Number(args.offset) || undefined);
		const cutting = (
			result?.details as { truncation?: { truncated?: boolean; outputLines?: number; totalLines?: number } }
		)?.truncation;
		const text = output.replace(PI_NOTE, "").replace(/\n$/, "");
		const isImage = result?.content.some((part) => part.type === "image");
		const all = text === "" ? 0 : text.split("\n").length;
		return {
			doing: "Reading",
			did: "Read",
			target: target && `${target}${rangeOf(args)}`,
			file,
			figure: isImage
				? "a picture"
				: cutting?.truncated && cutting.totalLines
					? `${(cutting.outputLines ?? all).toLocaleString("en-US")} of ${count(cutting.totalLines, "line")}`
					: count(all, "line"),
			kind: "look",
		};
	},
	grep: (args, { cwd, output, result }) => {
		const glob = string(args.glob);
		const found = lines(output.replace(PI_NOTE, "")).filter((line) => /^.+?:\d+:/.test(line)).length;
		const isCut = (result?.details as { matchLimitReached?: number })?.matchLimitReached;
		return {
			doing: "Searching for",
			did: "Searched for",
			target: string(args.pattern),
			within: [...folderOf(args, cwd), ...(glob ? [{ name: glob }] : [])],
			from: fileOf(args, cwd).file?.path,
			figure: `${count(found, "match", "matches")}${isCut ? " and more" : ""}`,
			kind: "look",
		};
	},
	find: (args, { cwd, output }) => {
		const files = /^No files found/.test(output.trim()) ? 0 : lines(output.replace(PI_NOTE, "")).length;
		return {
			doing: "Looking for",
			did: "Looked for",
			target: string(args.pattern),
			within: folderOf(args, cwd),
			from: fileOf(args, cwd).file?.path,
			figure: count(files, "file"),
			kind: "look",
		};
	},
	ls: (args, { cwd, output }) => ({
		doing: "Listing",
		did: "Listed",
		...fileOf({ path: string(args.path) ?? "." }, cwd),
		from: fileOf(args, cwd).file?.path,
		figure: count(lines(output.replace(PI_NOTE, "")).length, "entry", "entries"),
		kind: "look",
	}),
	edit: (args, { cwd, result }) => ({
		doing: "Editing",
		did: "Edited",
		...fileOf(args, cwd, (result?.details as { firstChangedLine?: number })?.firstChangedLine),
		kind: "change",
	}),
	write: (args, { cwd }) => ({ doing: "Writing", did: "Wrote", ...fileOf(args, cwd), kind: "change" }),
	definition: (args, { cwd, output }) => ({
		doing: "Finding the definition of",
		did: "Found the definition of",
		target: string(args.symbol),
		file: fileOf(args, cwd, Number(args.line) || undefined).file,
		figure: /^No definition/.test(output) ? "none" : /^(\d+ definitions?)/.exec(output)?.[1],
		kind: "look",
	}),
	usages: (args, { cwd, output }) => ({
		doing: "Finding the usages of",
		did: "Found the usages of",
		target: string(args.symbol),
		file: fileOf(args, cwd, Number(args.line) || undefined).file,
		figure: /^No usages/.test(output) ? "none" : /^(\d[\d,]* usages?)/.exec(output)?.[1],
		kind: "look",
	}),
	diagnostics: (args, { cwd, result }) => {
		const files = Array.isArray(args.paths) ? (args.paths as string[]).filter((path) => typeof path === "string") : [];
		const found = (result?.details as { files?: { diagnostics: { severity?: unknown }[] }[] })?.files;
		const problems = found?.reduce((sum, file) => sum + file.diagnostics.length, 0);
		return {
			doing: "Checking",
			did: "Checked",
			target: files.length > 2 ? count(files.length, "file") : files.map((path) => shownPath(path, cwd)).join(", "),
			figure: problems === undefined ? undefined : problems === 0 ? "no errors" : count(problems, "problem"),
			kind: "look",
		};
	},
	history: (args, { output }) =>
		args.action === "read"
			? { doing: "Reading the session", did: "Read the session", target: string(args.session), kind: "look" }
			: {
					doing: "Searching the history for",
					did: "Searched the history for",
					target: string(args.words),
					figure: count((output.match(/^- Session /gm) ?? []).length, "session"),
					kind: "look",
				},
	task: (args) => {
		const name = string(args.name);
		const kept = ["goal", "plan", "decisions", "questions", "files", "line"].filter((each) => args[each] !== undefined);
		switch (args.action) {
			case "create":
				return {
					doing: "Creating the task",
					did: "Created the task",
					target: name,
					figure: string(args.goal),
					kind: "look",
				};
			case "switch":
				return { doing: "Going to the task", did: "Went to the task", target: name, kind: "look" };
			case "finish":
				return { doing: "Finishing the task", did: "Finished the task", figure: string(args.outcome), kind: "look" };
			case "list":
				return { doing: "Listing the tasks", did: "Listed the tasks", kind: "look" };
			default:
				return kept.length === 1 && kept[0] === "line"
					? {
							doing: "Keeping the session's line",
							did: "Kept the session's line",
							figure: string(args.line),
							kind: "look",
						}
					: { doing: "Updating the task", did: "Updated the task", figure: kept.join(", "), kind: "look" };
		}
	},
	idea: (args, { output }) =>
		args.action === "add"
			? { doing: "Noting an idea", did: "Noted an idea", figure: string(args.title) ?? string(args.text), kind: "look" }
			: args.action === "read"
				? {
						doing: "Reading the idea",
						did: "Read the idea",
						target: string(args.id),
						figure: lines(output)[0],
						kind: "look",
					}
				: { doing: "Listing the ideas", did: "Listed the ideas", kind: "look" },
	lesson: (args) =>
		args.action === "propose"
			? { doing: "Proposing a lesson", did: "Proposed a lesson", figure: string(args.title), kind: "look" }
			: args.action === "read"
				? { doing: "Reading the lesson", did: "Read the lesson", target: string(args.id), kind: "look" }
				: { doing: "Listing the lessons", did: "Listed the lessons", kind: "look" },
	background: (args) => {
		const id = string(args.id);
		const [doing, did] = {
			output: ["Reading the output of", "Read the output of"],
			wait: ["Waiting for", "Waited for"],
			stop: ["Stopping", "Stopped"],
		}[String(args.action)] ?? ["Listing", "Listed"];
		return { doing: doing as string, did: did as string, target: id ?? "the background commands", kind: "look" };
	},
	runs: (args) => {
		const [doing, did] = {
			start: ["Starting", "Started"],
			restart: ["Restarting", "Restarted"],
			stop: ["Stopping", "Stopped"],
			read: ["Reading the output of", "Read the output of"],
			wait: ["Waiting for", "Waited for"],
		}[String(args.action)] ?? ["Listing", "Listed"];
		return { doing: doing as string, did: did as string, target: string(args.name) ?? "the runs", kind: "look" };
	},
	ui: (args) => {
		const on = string(args.ref);
		const acts: Record<string, [string, string]> = {
			click: ["Clicking", "Clicked"],
			type: ["Typing into", "Typed into"],
			press: ["Pressing", "Pressed"],
			hover: ["Pointing at", "Pointed at"],
			select: ["Choosing in", "Chose in"],
			scroll: ["Scrolling", "Scrolled"],
		};
		switch (args.action) {
			case "open":
				return { doing: "Opening", did: "Opened", target: string(args.url) ?? "a page", kind: "look" };
			case "screenshot":
				return { doing: "Taking a picture of", did: "Took a picture of", target: on ?? "the page", kind: "look" };
			case "act": {
				const [doing, did] = acts[String(args.do)] ?? [
					`Doing ${args.do ?? "something"} on`,
					`Did ${args.do ?? "something"} on`,
				];
				const what = args.do === "press" ? string(args.text) : on;
				return { doing, did, target: what ?? "the page", kind: "look" };
			}
			case "evaluate":
				return { doing: "Running a script in the page", did: "Ran a script in the page", kind: "look" };
			case "logs":
				return { doing: "Reading the page's logs", did: "Read the page's logs", kind: "look" };
			case "show":
				return { doing: "Showing the browser", did: "Showed the browser", kind: "look" };
			case "hide":
				return { doing: "Hiding the browser", did: "Hid the browser", kind: "look" };
			case "devices":
				return { doing: "Listing the devices", did: "Listed the devices", kind: "look" };
			default:
				return { doing: "Looking at the page", did: "Looked at the page", target: on, kind: "look" };
		}
	},
	debug: (args, { cwd }) => {
		const at = string(args.file) && `${shownPath(args.file as string, cwd)}${args.line ? `:${args.line}` : ""}`;
		const file = string(args.file) ? fileOf({ path: args.file }, cwd, Number(args.line) || undefined).file : undefined;
		switch (args.action) {
			case "run":
				return { doing: "Debugging", did: "Debugged", target: string(args.command), kind: "look" };
			case "attach":
				return {
					doing: "Attaching the debugger to",
					did: "Attached the debugger to",
					target: string(args.run) ?? (args.browser ? "the browser" : args.pid ? `process ${args.pid}` : "it"),
					kind: "look",
				};
			case "detach":
				return { doing: "Detaching the debugger", did: "Detached the debugger", kind: "look" };
			case "probe":
				return { doing: "Setting a probe at", did: "Set a probe at", target: at, file, kind: "look" };
			case "break":
				return { doing: "Setting a pause at", did: "Set a pause at", target: at, file, kind: "look" };
			case "wait":
				return { doing: "Waiting for the debugger", did: "Waited for the debugger", kind: "look" };
			case "inspect":
				return { doing: "Inspecting", did: "Inspected", target: "where it stopped", kind: "look" };
			default: {
				const did = `Debugger: ${args.action ?? "…"}`;
				return { doing: did, did, status: "Debugging", kind: "look" };
			}
		}
	},
};

/** Whether Castro has words for a tool, rather than its extension drawing it. */
export const hasWords = (tool: string): boolean => Object.hasOwn(WORDS, tool);

export const isCommand = (tool: string): boolean => tool === "bash" || tool === "powershell";

/** What a step says of itself. */
export function wordsOf(tool: ToolData): StepWords {
	const args = (tool.args ?? {}) as Args;
	if (isCommand(tool.toolName)) {
		return {
			doing: "Running",
			did: "Ran",
			status: "Running a command",
			target: shownCommand(string(args.command) ?? "", tool.cwd),
			kind: "run",
		};
	}
	const output = tool.isPartial ? "" : outputOf(tool.result);
	const tell = WORDS[tool.toolName];
	if (tell) return tell(args, { cwd: tool.cwd, output, result: tool.isPartial ? undefined : tool.result });
	const label = tool.toolDefinition?.label ?? tool.toolName;
	return { doing: label, did: label, status: "Working", target: quotedArguments(args), kind: "say" };
}

/** What a step does in a word or a few, never to what: a command or a path is the page's to show. */
export function statusOf(tool: ToolData): string {
	const { status, doing } = wordsOf(tool);
	return status ?? doing.replace(/ (?:for|of|to|at|on|in|into)$/, "");
}

/** The arguments of a call in a few words: the one that says most, or all of them. */
function quotedArguments(args: Args): string | undefined {
	for (const name of ["command", "query", "path", "file_path", "url", "pattern", "name", "id", "prompt", "text"]) {
		const value = string(args[name]);
		if (value) return name === "query" ? quoted(value) : value.split("\n")[0];
	}
	const pairs = Object.entries(args).map(
		([name, value]) => `${name}=${typeof value === "string" ? value : JSON.stringify(value)}`,
	);
	return pairs.length > 0 ? pairs.join(" ").replace(/\s+/g, " ") : undefined;
}
