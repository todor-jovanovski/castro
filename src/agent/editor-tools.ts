// The agent's first editor tools (the spec's "Agent and editor"): definition, usages and diagnostics, answered by the
// language servers of the editor, which the agent shares with you: those of the workspace's editor server, or those of
// Casterm. A symbol is found by its name on a line, since models know the line and the name but miscount columns. While
// a tool is installed or a language server loads, the tools report progress rather than give up, and Esc abandons them.
import { resolve } from "node:path";
import {
	type AgentToolResult,
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	type ExtensionAPI,
	type ExtensionContext,
	type Theme,
	type ToolDefinition,
	type ToolRenderResultOptions,
	truncateHead,
} from "@earendil-works/pi-coding-agent";
import { type Component, getCapabilities, hyperlink, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { log } from "../log.ts";
import type { EditorLink, RequestOptions, SolutionQuestion } from "./editor-link.ts";
import { castroUrl } from "./links.ts";
import { displayPath } from "./location-line.ts";

/** A place in a file, as the tools answer it. */
export interface FoundLocation {
	/** Absolute. */
	path: string;
	line: number;
	/** 1-based, in characters. */
	column: number;
	/** The line's text. */
	text: string;
}

/** Where a symbol is defined or used: in files, and elsewhere by address, such as an assembly's metadata. */
export interface FoundLocations {
	files: FoundLocation[];
	others: string[];
}

/** A symbol by its name on a line of a file. */
export interface SymbolOnLine {
	/** Absolute. */
	path: string;
	line: number;
	symbol: string;
	/** Which one it is where the line has the name more than once, from 1. */
	occurrence?: number;
}

export interface FoundDiagnostic {
	line: number;
	column: number;
	severity: "error" | "warning";
	code?: string;
	source?: string;
	message: string;
	text: string;
}

export interface FileDiagnostics {
	path: string;
	diagnostics: FoundDiagnostic[];
	/** Why it was not checked, such as that it does not exist. */
	error?: string;
	/** Why there may be more to know, as when the language server reported nothing. */
	note?: string;
}

/** What answers the tools. */
export interface LanguageServers {
	definition(symbol: SymbolOnLine, options: RequestOptions): Promise<FoundLocations>;
	usages(symbol: SymbolOnLine, options: RequestOptions): Promise<FoundLocations>;
	diagnostics(paths: string[], options: RequestOptions): Promise<FileDiagnostics[]>;
}

/** The language servers of a workspace's editor server (nvim/lua/castro/request.lua). */
export function editorServerLanguages(link: EditorLink): LanguageServers {
	const find = (kind: string) => (symbol: SymbolOnLine, options: RequestOptions) =>
		link.request<FoundLocations>(kind, { ...symbol, occurrence: symbol.occurrence ?? null }, options);
	return {
		definition: find("definition"),
		usages: find("usages"),
		async diagnostics(paths, options) {
			type Files = { files: (FileDiagnostics & { missing?: boolean })[] };
			const { files } = await link.request<Files>("diagnostics", { paths }, options);
			return files.map(({ missing, ...file }) => (missing ? { ...file, error: "does not exist" } : file));
		},
	};
}

export interface EditorToolDetails {
	/** What the tool is waiting for, while it waits. */
	progress?: string;
	/** What a symbol tool's answer starts with. */
	heading?: string;
	locations?: FoundLocations;
	files?: FileDiagnostics[];
}

/** A line of a tool's answer, with the place it names, which the agent's pane links to. */
interface AnswerLine {
	text: string;
	at?: { path: string; line?: number; column?: number };
}

/** Some models put an @ before a path they mention. */
function withoutAt(path: string): string {
	return path.startsWith("@") ? path.slice(1) : path;
}

function plural(count: number, what: string, many = `${what}s`): string {
	return `${count} ${count === 1 ? what : many}`;
}

/** Locations grouped by file, each with its trimmed line. */
function locationLines(found: FoundLocations, heading: string, cwd: string, home?: string): AnswerLine[] {
	const byFile = new Map<string, FoundLocation[]>();
	for (const location of found.files) byFile.set(location.path, [...(byFile.get(location.path) ?? []), location]);
	const lines: AnswerLine[] = [{ text: heading }];
	for (const [path, locations] of byFile) {
		lines.push({ text: displayPath(path, cwd, home), at: { path } });
		for (const { line, column, text } of locations) {
			lines.push({ text: `  ${line}:${column}  ${text.trim()}`, at: { path, line, column } });
		}
	}
	if (found.others.length > 0) {
		lines.push({ text: "Outside the source files:" });
		for (const other of found.others) lines.push({ text: `  ${describeElsewhere(other)}` });
	}
	return lines;
}

/** Locations grouped by file, each with its trimmed line, cut to pi's output limits with the total stated. */
export function formatLocations(found: FoundLocations, heading: string, cwd: string, home?: string): string {
	const text = locationLines(found, heading, cwd, home)
		.map((line) => line.text)
		.join("\n");
	return truncated(text, `${found.files.length + found.others.length}`);
}

/** An address outside the source files, as Roslyn's decompiled metadata and generated sources have. */
function describeElsewhere(uri: string): string {
	if (uri.startsWith("csharp:/metadata/")) return `${uri} (decompiled from an assembly's metadata)`;
	if (uri.startsWith("roslyn-source-generated:")) return `${uri} (generated by a source generator)`;
	return uri;
}

function truncated(text: string, total: string): string {
	const cut = truncateHead(text, { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES });
	if (!cut.truncated) return text;
	return `${cut.content}\n\n[Cut to ${cut.outputLines} of ${cut.totalLines} lines; ${total} found in all. Ask about a narrower symbol or file for the rest.]`;
}

/** Each file's errors and warnings, with the line each is on. */
function diagnosticLines(files: FileDiagnostics[], cwd: string, home?: string): AnswerLine[] {
	return files.flatMap((file) => {
		const shown = displayPath(file.path, cwd, home);
		if (file.error) return [{ text: `${shown}: ${file.error}` }];
		const errors = file.diagnostics.filter((diagnostic) => diagnostic.severity === "error").length;
		const warnings = file.diagnostics.length - errors;
		const counts =
			file.diagnostics.length === 0
				? "no errors or warnings"
				: [errors > 0 && plural(errors, "error"), warnings > 0 && plural(warnings, "warning")]
						.filter(Boolean)
						.join(", ");
		const lines: AnswerLine[] = [
			{ text: `${shown}: ${counts}${file.note ? ` (${file.note})` : ""}`, at: { path: file.path } },
		];
		for (const diagnostic of file.diagnostics) {
			const code = diagnostic.code ? ` ${diagnostic.code}` : "";
			const source = diagnostic.source ? ` (${diagnostic.source})` : "";
			const at = { path: file.path, line: diagnostic.line, column: diagnostic.column };
			lines.push({
				text: `  ${diagnostic.line}:${diagnostic.column} ${diagnostic.severity}${code}${source}: ${diagnostic.message}`,
				at,
			});
			lines.push({ text: `    ${diagnostic.text.trim()}`, at });
		}
		return lines;
	});
}

/** Each file's errors and warnings, with the line each is on. */
export function formatDiagnostics(files: FileDiagnostics[], cwd: string, home?: string): string {
	const text = diagnosticLines(files, cwd, home)
		.map((line) => line.text)
		.join("\n");
	const total = files.reduce((sum, file) => sum + file.diagnostics.length, 0);
	return truncated(text, `${total}`);
}

/** How many lines of an answer the agent's pane shows until you expand it, as pi shows grep's. */
const COLLAPSED_LINES = 15;

type RenderContext = Parameters<NonNullable<ToolDefinition<typeof symbolParameters>["renderResult"]>>[3];

/** Draws a tool's answer, linking each line to the place it names, so Ctrl+click opens it in the editor. */
function renderAnswer(
	result: AgentToolResult<EditorToolDetails>,
	{ expanded, isPartial }: ToolRenderResultOptions,
	theme: Theme,
	context: Pick<RenderContext, "lastComponent" | "isError" | "cwd" | "keyHint">,
): Component {
	const component = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
	const details = result.details;
	const plain = result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
	if (isPartial) {
		component.setText(theme.fg("muted", details?.progress ?? plain));
		return component;
	}
	const lines = details?.locations
		? locationLines(details.locations, details.heading ?? "", context.cwd)
		: details?.files
			? diagnosticLines(details.files, context.cwd)
			: undefined;
	if (!lines || context.isError) {
		component.setText(`\n${theme.fg(context.isError ? "error" : "toolOutput", plain)}`);
		return component;
	}
	const shown = expanded ? lines : lines.slice(0, COLLAPSED_LINES);
	const links = getCapabilities().hyperlinks;
	let text = shown
		.map(({ text: line, at }) => {
			const styled = theme.fg("toolOutput", line);
			return at && links ? hyperlink(styled, castroUrl(at.path, at.line, at.column)) : styled;
		})
		.join("\n");
	const more = lines.length - shown.length;
	if (more > 0) {
		text += `${theme.fg("muted", `\n... (${more} more lines,`)} ${context.keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
	}
	component.setText(`\n${text}`);
	return component;
}

const symbolParameters = Type.Object({
	path: Type.String({ description: "The file, relative to the working folder or absolute" }),
	line: Type.Integer({ minimum: 1, description: "The 1-based line the symbol is on" }),
	symbol: Type.String({ description: "The symbol's name as written on that line" }),
	occurrence: Type.Optional(
		Type.Integer({
			minimum: 1,
			description: "Which occurrence of the name on the line, when it appears more than once",
		}),
	),
});

const diagnosticsParameters = Type.Object({
	paths: Type.Array(Type.String(), {
		minItems: 1,
		description: "The files to check, relative to the working folder or absolute",
	}),
});

/** Reports what a tool waits for, with the seconds it has waited, once a second. */
function progressReporter(onUpdate: ((result: AgentToolResult<EditorToolDetails>) => void) | undefined) {
	const started = Date.now();
	let current: string | undefined;
	const report = () => {
		if (!current || !onUpdate) return;
		const seconds = Math.round((Date.now() - started) / 1000);
		const text = seconds >= 1 ? `${current}, ${seconds} s` : current;
		onUpdate({ content: [{ type: "text", text }], details: { progress: text } });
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

/** Runs a tool's request, saying in Castro's log what it asked, how long it took and how it ended. */
async function logged<T>(
	tool: string,
	what: string,
	ask: () => Promise<T>,
	outcome: (answer: T) => string,
): Promise<T> {
	const started = Date.now();
	const took = () => `${((Date.now() - started) / 1000).toFixed(1)} s`;
	try {
		const answer = await ask();
		log("agent", `${tool} ${what}: ${outcome(answer)} in ${took()}`);
		return answer;
	} catch (error) {
		log("agent", `${tool} ${what} failed after ${took()}: ${(error as Error).message}`);
		throw error;
	}
}

/** Asks you, in the agent's pane, which C# solution the editor server should load. */
function askForSolution(ctx: ExtensionContext) {
	return async (question: SolutionQuestion, signal: AbortSignal): Promise<string | undefined> => {
		if (!ctx.hasUI) return undefined;
		const labels = question.solutions.map((solution) => solution.label);
		const chosen = await ctx.ui.select(question.prompt, labels, { signal, blockedKind: "question" });
		const path = question.solutions.find((solution) => solution.label === chosen)?.path;
		log(
			"agent",
			path ? `you chose the C# solution ${path} in the agent's pane` : "no C# solution was chosen in the agent's pane",
		);
		return path;
	};
}

export function registerEditorTools(pi: ExtensionAPI, languages: (ctx: ExtensionContext) => LanguageServers): void {
	const symbolTool = (
		name: "definition" | "usages",
		label: string,
		description: string,
		snippet: string,
		heading: (count: number, where: string) => string,
	) =>
		pi.registerTool({
			name,
			label,
			description,
			promptSnippet: snippet,
			parameters: symbolParameters,
			renderResult: renderAnswer,
			async execute(_toolCallId, params, signal, onUpdate, ctx) {
				const path = resolve(ctx.cwd, withoutAt(params.path));
				const progress = progressReporter(onUpdate);
				try {
					const found = await logged(
						name,
						`${path}:${params.line}`,
						() =>
							languages(ctx)[name](
								{ ...params, path },
								{ signal, onProgress: progress.update, onSolution: askForSolution(ctx) },
							),
						(answer) => `${answer.files.length + answer.others.length} found`,
					);
					const where = `${JSON.stringify(params.symbol)} at ${displayPath(path, ctx.cwd)}:${params.line}`;
					const count = found.files.length + found.others.length;
					const title = heading(count, where);
					const text = count === 0 ? title : formatLocations(found, title, ctx.cwd);
					return { content: [{ type: "text", text }], details: { heading: title, locations: found } };
				} finally {
					progress.stop();
				}
			},
		});

	symbolTool(
		"definition",
		"Definition",
		"Where the symbol at a place in a file is defined, from the editor's language server, with the line it is on. Name the symbol as it is written on the line.",
		"Find where a symbol is defined, from the editor's language server",
		(count, where) =>
			count === 0 ? `No definition found for ${where}.` : `${plural(count, "definition")} of ${where}:`,
	);
	symbolTool(
		"usages",
		"Usages",
		"Every usage of the symbol at a place in a file, from the editor's language server, with the line each is on, grouped by file. Name the symbol as it is written on the line.",
		"Find every usage of a symbol, from the editor's language server",
		(count, where) => (count === 0 ? `No usages found of ${where}.` : `${plural(count, "usage")} of ${where}:`),
	);

	pi.registerTool({
		name: "diagnostics",
		label: "Diagnostics",
		description:
			"The errors and warnings the editor's language servers report for files, as of their content on disk, with the line each is on. A build checks a whole project; this checks the files you name.",
		promptSnippet: "Check files for errors and warnings, from the editor's language servers",
		promptGuidelines: [
			"Use definition and usages, rather than grep or find, to find where a symbol is defined or used in a language the editor has a language server for.",
			"Use diagnostics to check the files you changed for errors before running a build.",
		],
		parameters: diagnosticsParameters,
		renderResult: renderAnswer,
		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			const paths = params.paths.map((path) => resolve(ctx.cwd, withoutAt(path)));
			const progress = progressReporter(onUpdate);
			try {
				const files = await logged(
					"diagnostics",
					paths.join(", "),
					() =>
						languages(ctx).diagnostics(paths, {
							signal,
							onProgress: progress.update,
							onSolution: askForSolution(ctx),
						}),
					(answer) => `${answer.reduce((sum, file) => sum + file.diagnostics.length, 0)} errors and warnings`,
				);
				return { content: [{ type: "text", text: formatDiagnostics(files, ctx.cwd) }], details: { files } };
			} finally {
				progress.stop();
			}
		},
	});
}
