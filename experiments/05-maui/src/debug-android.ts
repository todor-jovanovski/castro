// Debugs a MAUI app on an Android emulator with .NET Meteor 6's debugger, through its Debug Adapter Protocol:
// launches it, sets a breakpoint, and on each hit reads the stack, the locals and an expression, then continues,
// as Castro's probes would. With --quiet it prints only numbers, so no code or value from the app leaves the machine.
//
//   node src/debug-android.ts --meteor <DotNet.Meteor.Debugger.dll> --project <App.csproj> --avd <AVD name>
//     --file <source file> (--line <n> | --find <regex>) [--hits 5] [--expression <expr>] [--quiet]
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Dap } from "./dap.ts";

type StackFrame = { id: number; name: string; line: number; source?: { path?: string } };
type Variable = { name: string; type?: string; value: string; variablesReference: number };

const { values: opts } = parseArgs({
	options: {
		meteor: { type: "string" },
		project: { type: "string" },
		avd: { type: "string" },
		file: { type: "string" },
		line: { type: "string" },
		find: { type: "string" },
		hits: { type: "string", default: "5" },
		expression: { type: "string" },
		framework: { type: "string", default: "net10.0-android" },
		quiet: { type: "boolean", default: false },
		uninstall: { type: "boolean", default: false },
	},
});

const quiet = opts.quiet;
const say = (text: string) => {
	if (!quiet) console.log(text);
};
const number = (name: string, value: number | string) => console.log(`${name} ${value}`);

const project = resolve(opts.project ?? fail("--project"));
const file = realpathSync(resolve(opts.file ?? fail("--file")));
const line = opts.line ? Number(opts.line) : findLine(file, new RegExp(opts.find ?? fail("--line or --find")));
number("breakpoint_line", line);

const properties = msbuildProperties(project, opts.framework, [
	"TargetPath",
	"ApplicationId",
	"MonoAndroidIntermediateAssemblyDir",
	"UseMonoRuntime",
]);
number("use_mono_runtime_false", properties.UseMonoRuntime?.toLowerCase() === "false" ? 1 : 0);
const program = resolve(dirname(properties.TargetPath), `${properties.ApplicationId}-Signed.apk`);

const dap = new Dap("dotnet", [opts.meteor ?? fail("--meteor")]);
dap.onEvent = (m) => {
	if (m.event === "output" && !quiet && m.body?.category !== "stdout")
		process.stderr.write(`  [${m.body?.category}] ${String(m.body?.output).trimEnd()}\n`);
};

const started = performance.now();
const since = (t: number) => Math.round(performance.now() - t);
try {
	const capabilities = await dap.request("initialize", {
		adapterID: "dotnet-meteor.debugger",
		clientID: "castro-exp05",
		linesStartAt1: true,
		columnsStartAt1: true,
		pathFormat: "path",
		supportsVariableType: true,
	});
	say(
		`capabilities: ${Object.keys(capabilities)
			.filter((k) => capabilities[k] === true)
			.join(", ")}`,
	);

	const initialized = dap.event("initialized", 10 * 60_000);
	const launched = dap.request("launch", {
		type: "maui",
		request: "launch",
		reloadHost: 9988,
		project: {
			name: basename(project, extname(project)),
			path: project,
			frameworks: [opts.framework],
			configurations: ["Debug"],
		},
		device: {
			name: opts.avd ?? fail("--avd"),
			serial: "",
			platform: "android",
			runtime_id: "",
			is_emulator: true,
			is_running: true,
			is_mobile: true,
		},
		program,
		assets: resolve(dirname(project), properties.MonoAndroidIntermediateAssemblyDir),
		configuration: "Debug",
		uninstallApp: opts.uninstall,
		env: {},
	});
	await Promise.race([initialized, launched]);
	await launched;
	number("launch_ms", since(started));
	await initialized;
	number("initialized_ms", since(started));

	const set = await dap.request<{ breakpoints: { verified: boolean }[] }>("setBreakpoints", {
		source: { path: file },
		breakpoints: [{ line }],
	});
	number("breakpoint_verified", set.breakpoints?.[0]?.verified ? 1 : 0);
	await dap.request("setExceptionBreakpoints", { filters: [] });
	const configured = performance.now();
	// Meteor 6 does not claim configurationDone, and a request for it ends the debugger with a fatal error.
	if (capabilities.supportsConfigurationDoneRequest) await dap.request("configurationDone");

	const wanted = Number(opts.hits);
	const cycles: number[] = [];
	const gaps: number[] = [];
	let lastContinue = 0;
	for (let hit = 1; hit <= wanted; hit++) {
		const stopped = await dap.event("stopped", 5 * 60_000);
		const stoppedAt = performance.now();
		if (hit === 1) number("first_hit_ms", since(configured));
		else gaps.push(Math.round(stoppedAt - lastContinue));
		const threadId = stopped.body?.threadId;
		const { stackFrames } = await dap.request<{ stackFrames: StackFrame[] }>("stackTrace", {
			threadId,
			startFrame: 0,
			levels: 20,
		});
		const top = stackFrames[0];
		const { scopes } = await dap.request<{ scopes: { variablesReference: number }[] }>("scopes", { frameId: top.id });
		const variablesOf = async (variablesReference: number) =>
			(await dap.request<{ variables: Variable[] }>("variables", { variablesReference })).variables;
		const variables = await variablesOf(scopes[0].variablesReference);
		const withChildren = variables.find((v) => v.variablesReference > 0);
		const children = withChildren ? await variablesOf(withChildren.variablesReference) : [];
		const evaluated = opts.expression
			? await dap
					.request<{ result: string }>("evaluate", { expression: opts.expression, frameId: top.id, context: "watch" })
					.catch(() => undefined)
			: undefined;
		if (hit === 1) {
			number("stopped_reason_breakpoint", stopped.body?.reason === "breakpoint" ? 1 : 0);
			number("frames", stackFrames.length);
			number(
				"top_frame_on_line",
				top.line === line && top.source?.path && realpathSync(top.source.path) === file ? 1 : 0,
			);
			number("locals", variables.length);
			number("locals_with_value", variables.filter((v) => v.value !== undefined && v.value !== "").length);
			number("children_of_first_object", children.length);
			if (opts.expression) number("expression_evaluated", evaluated?.result !== undefined ? 1 : 0);
			say(`stopped: ${stopped.body?.reason} at ${top.name} ${top.source?.path}:${top.line}`);
			for (const frame of stackFrames.slice(0, 5))
				say(`  frame ${frame.name} ${frame.source?.path ?? ""}:${frame.line}`);
			for (const v of variables) say(`  local ${v.name}: ${v.type} = ${v.value}`);
			for (const v of children.slice(0, 10)) say(`    ${withChildren?.name}.${v.name}: ${v.type} = ${v.value}`);
			if (evaluated) say(`  ${opts.expression} = ${evaluated.result}`);
		}
		cycles.push(since(stoppedAt));
		lastContinue = performance.now();
		await dap.request("continue", { threadId });
	}
	number("hits", cycles.length);
	number("read_cycle_ms_median", median(cycles));
	if (gaps.length) number("continue_to_next_hit_ms_median", median(gaps));

	await dap.request("setBreakpoints", { source: { path: file }, breakpoints: [] });
	await dap.request("disconnect", { terminateDebuggee: false }).catch(() => {});
} finally {
	dap.kill();
}
process.exit(0);

function findLine(path: string, pattern: RegExp): number {
	const lines = readFileSync(path, "utf8").split("\n");
	const index = lines.findIndex((text) => pattern.test(text));
	if (index < 0) throw new Error("no line matches --find");
	return index + 1;
}

function msbuildProperties(csproj: string, framework: string, names: string[]): Record<string, string> {
	const out = execFileSync(
		"dotnet",
		[
			"msbuild",
			csproj,
			`-p:TargetFramework=${framework}`,
			"-p:Configuration=Debug",
			...names.map((n) => `-getProperty:${n}`),
		],
		{ encoding: "utf8" },
	);
	return JSON.parse(out).Properties;
}

function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)];
}

function fail(what: string): never {
	throw new Error(`missing ${what}`);
}
