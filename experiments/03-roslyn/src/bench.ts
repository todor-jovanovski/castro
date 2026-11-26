// Measures Roslyn through the editor server: load time, definitions, usages, editor responsiveness and memory.
// It picks its own symbols and prints only numbers, so no code or names from the measured solution leave this machine.
//   node src/bench.ts <socket> <solution.sln> [files=15] [symbols-per-file=3]
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statfsSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { EditorClient, type LspDocumentSymbol, type Position } from "./editor-client.ts";

const [socket, solution, filesArg = "15", symbolsArg = "3"] = process.argv.slice(2);
if (!socket || !solution) throw new Error("usage: bench.ts <socket> <solution.sln> [files] [symbols-per-file]");
const SAMPLE_POSITION_FILE = "/tmp/castro-exp03/sample-position.json";
const MIN_FREE_BYTES = 1024 ** 3;
// Classes, methods, properties, constructors, enums, interfaces and structs.
const SYMBOL_KINDS = new Set([5, 6, 7, 9, 10, 11, 23]);

function projectsOf(sln: string): string[] {
	const text = readFileSync(sln, "utf8");
	const paths = [...text.matchAll(/^Project\([^)]*\)\s*=\s*"[^"]*",\s*"([^"]+\.csproj)"/gm)].map((m) => m[1]!.replaceAll("\\", "/"));
	return paths.map((p) => resolve(dirname(sln), p));
}

function sourceFiles(projectDir: string): string[] {
	return readdirSync(projectDir, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile() && e.name.endsWith(".cs"))
		.map((e) => join(e.parentPath, e.name))
		.filter((p) => !/\/(bin|obj)\//.test(p));
}

function spread<T>(items: T[], count: number): T[] {
	if (items.length <= count) return items;
	return Array.from({ length: count }, (_, i) => items[Math.floor((i * items.length) / count)]!);
}

function flatten(symbols: LspDocumentSymbol[]): LspDocumentSymbol[] {
	return symbols.flatMap((s) => [s, ...flatten(s.children ?? [])]);
}

function stats(values: number[]) {
	const sorted = [...values].sort((a, b) => a - b);
	const at = (q: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0);
	return { n: sorted.length, median: at(0.5), p90: at(0.9), max: at(1) };
}

function freeBytes(): number {
	const fs = statfsSync(dirname(solution));
	return fs.bavail * fs.bsize;
}

/** Resident memory in MB of the editor server and of the Roslyn processes (daemon, relay and build hosts). */
function memory(editorPid: number) {
	const rows = execFileSync("ps", ["-axo", "pid=,rss=,command="], { encoding: "utf8" }).split("\n");
	let editor = 0;
	let roslyn = 0;
	let roslynProcesses = 0;
	for (const row of rows) {
		const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(row);
		if (!m) continue;
		const [pid, rss, command] = [Number(m[1]), Number(m[2]) / 1024, m[3]!];
		if (pid === editorPid) editor = rss;
		else if (/roslyn-language-server|Microsoft\.CodeAnalysis\.|BuildHost/.test(command)) {
			roslyn += rss;
			roslynProcesses++;
		}
	}
	return { editorMb: Math.round(editor), roslynMb: Math.round(roslyn), roslynProcesses };
}

const editor = await EditorClient.connect(socket);
const editorPid = Number(await editor.call("nvim_call_function", ["getpid", []]));
const projects = projectsOf(solution);
const files = spread(projects.flatMap((p) => sourceFiles(dirname(p))).sort(), Number(filesArg));

let peak = memory(editorPid);
const sampler = setInterval(() => {
	const now = memory(editorPid);
	peak = { editorMb: Math.max(peak.editorMb, now.editorMb), roslynMb: Math.max(peak.roslynMb, now.roslynMb), roslynProcesses: Math.max(peak.roslynProcesses, now.roslynProcesses) };
	if (freeBytes() < MIN_FREE_BYTES) {
		console.error("Stopping: less than 1 GB of disk left.");
		process.exit(2);
	}
}, 1000);

const firstSymbols = await editor.documentSymbols(files[0]!);
let events: Record<string, number> = {};
while (!(events = (await editor.lua("return castro.events")) as Record<string, number>).project_initialization_complete) {
	await sleep(250);
}
const memoryAfterLoad = memory(editorPid);

// Symbols to ask about, spread over each sampled file.
const positions: Position[] = [];
for (const path of files) {
	const response = await editor.documentSymbols(path);
	const symbols = flatten(response.result ?? []).filter((s) => SYMBOL_KINDS.has(s.kind));
	for (const s of spread(symbols, Number(symbolsArg))) {
		positions.push({ path, line: s.selectionRange.start.line + 1, column: s.selectionRange.start.character + 1 });
	}
}

// While the queries run, ping the editor server the way an attached editor's input would reach it.
const pings: number[] = [];
let pinging = true;
const pinger = (async () => {
	while (pinging) {
		const start = performance.now();
		await editor.call("nvim_eval", ["1"]);
		pings.push(performance.now() - start);
		await sleep(100);
	}
})();

async function pass() {
	const usages: number[] = [];
	const usageCounts: number[] = [];
	const definitions: number[] = [];
	// Where a definition asked for at a usage leads, compared with the symbol the usages were asked for.
	const definitionLands = { backToSymbol: 0, sameFileOtherLine: 0, otherFile: 0, outsideSource: 0, nothing: 0 };
	let failures = 0;
	let best = { count: -1, position: positions[0] };
	for (const position of positions) {
		const used = await editor.usages(position);
		if (used.error) failures++;
		usages.push(used.ms);
		const found = used.result ?? [];
		usageCounts.push(found.length);
		if (found.length > best.count) best = { count: found.length, position };
		for (const usage of spread(found, 2)) {
			const defined = await editor.definition(usage);
			if (defined.error) failures++;
			definitions.push(defined.ms);
			const targets = defined.result ?? [];
			if (targets.some((d) => d.path === position.path && d.line === position.line)) definitionLands.backToSymbol++;
			else if (targets.some((d) => d.path === position.path)) definitionLands.sameFileOtherLine++;
			else if (targets.length > 0) definitionLands.otherFile++;
			else if (defined.skipped > 0) definitionLands.outsideSource++;
			else definitionLands.nothing++;
		}
	}
	return {
		usagesMs: stats(usages),
		usagesFound: stats(usageCounts),
		definitionsMs: stats(definitions),
		definitionLands,
		failures,
		best,
	};
}

const cold = await pass();
const warm = await pass();
pinging = false;
await pinger;
clearInterval(sampler);
writeFileSync(SAMPLE_POSITION_FILE, JSON.stringify(warm.best.position));

const sinceFirstRequest = (name: string) => Math.round((events[name] ?? NaN) - (events.first_request ?? NaN));
console.log(
	JSON.stringify(
		{
			solution: { projects: projects.length, sourceFiles: projects.flatMap((p) => sourceFiles(dirname(p))).length, sampledFiles: files.length, symbols: positions.length },
			loadMs: {
				attached: sinceFirstRequest("attached"),
				projectInitializationComplete: sinceFirstRequest("project_initialization_complete"),
				firstDocumentSymbols: Math.round(firstSymbols.ms),
			},
			cold: { ...cold, best: undefined },
			warm: { ...warm, best: undefined },
			editorPingMs: stats(pings),
			memory: { afterLoad: memoryAfterLoad, peak, end: memory(editorPid) },
		},
		null,
		2,
	),
);
editor.close();
