import { describe, expect, it } from "vitest";
import {
	attachmentText,
	type DebugEvent,
	type DebugMark,
	eventLines,
	followedText,
	listText,
	markText,
	renderValue,
	withoutDebuggerNoise,
} from "./debug-format.ts";

const cwd = "/Users/you/shop";
const context = { cwd, sessions: new Set(["mine"]), home: "/Users/you" };

describe("the debugger's values", () => {
	it("are one line each: members in braces, items in brackets, as deep as they were gathered", () => {
		const order = {
			name: "order",
			value: "{Order}",
			type: "Order",
			ref: 7,
			children: [
				{ name: "Id", value: "6", type: "int" },
				{ name: "Customer", value: '"customer-6"', type: "string" },
				{
					name: "Lines",
					value: "{decimal[2]}",
					type: "decimal[]",
					ref: 8,
					children: [
						{ name: "[0]", value: "9", type: "decimal" },
						{ name: "[1]", value: "2", type: "decimal" },
					],
				},
				{ name: "Meta", value: "{Meta}", type: "Meta", ref: 9 },
			],
		};
		expect(renderValue(order, false)).toBe(
			'Order {Id: 6, Customer: "customer-6", Lines: decimal[] [9, 2], Meta: {Meta}}',
		);
		expect(renderValue(order, true)).toContain("Meta: {Meta} #9");
	});

	it("leave out a JavaScript array's length and the type every object has, and say how many items were left out", () => {
		const lines = {
			name: "lines",
			value: "Array(12)",
			type: "Array",
			children: [
				{ name: "0", value: "1" },
				{ name: "1", value: "2" },
				{ name: "length", value: "12" },
			],
			more: 10,
		};
		expect(renderValue(lines, false)).toBe("[1, 2, … 10 more]");
		expect(renderValue({ name: "x", value: "", error: "x is not defined" }, false)).toBe("(x is not defined)");
	});
});

describe("the debugger's events", () => {
	const recorded = {
		app: "npm:api/dev, process 42",
		thread: 0,
		place: { path: `${cwd}/src/orders.js`, line: 5, name: "total" },
		frames: [
			{ name: "total", path: `${cwd}/src/orders.js`, line: 5 },
			{ name: "<anonymous>", path: `${cwd}/src/orders.js`, line: 21 },
		],
		values: [{ name: "sum", value: "3.5", type: "number" }],
		at: Date.UTC(2026, 11, 12, 9, 30, 1, 250),
	};

	it("tell of a probe's hit with its values and stack, and that it is removed after its last", () => {
		const hit: DebugEvent = { kind: "hit", probe: "p1", number: 2, count: 2, last: true, ...recorded };
		expect(eventLines(hit, context)).toEqual([
			"Probe p1 hit 2 of 2 at src/orders.js:5 in total, 09:30:01.250, in npm:api/dev, process 42; it had its hits, so it is removed:",
			"  sum = 3.5",
			"  stack: total src/orders.js:5 ← <anonymous> src/orders.js:21",
		]);
	});

	it("tell of an exception and of a pause", () => {
		const exception: DebugEvent = {
			kind: "exception",
			exception: { type: "InvalidOperationException", message: "no customer", unhandled: true },
			number: 1,
			count: 10,
			last: false,
			...recorded,
		};
		expect(eventLines(exception, context)[0]).toBe(
			"Exception 1 of 10, InvalidOperationException: no customer (unhandled), at src/orders.js:5 in total, 09:30:01.250, in npm:api/dev, process 42:",
		);
		const paused: DebugEvent = { kind: "paused", reason: "breakpoint", pause: "b1", ...recorded };
		expect(eventLines(paused, context)[0]).toBe(
			"npm:api/dev, process 42 is paused at pause b1, src/orders.js:5 in total, until you continue it:",
		);
		expect(eventLines({ kind: "detached", app: "npm:api/dev", why: "its run was closed", at: 0 }, context)).toEqual([
			"The debugger left npm:api/dev: its run was closed.",
		]);
	});
});

describe("a command under the debugger", () => {
	it("says which processes the debugger followed, those it could not attach to, and why Node went without it", () => {
		expect(
			followedText({
				processes: [
					{ pid: 41, kind: "dotnet", name: "testhost", attached: true },
					{
						pid: 42,
						kind: "dotnet",
						name: "Orders.Tests",
						attached: false,
						error: "the debugger did not attach within 30 s",
					},
					{ pid: 43, kind: "python", name: "Python", attached: true },
					{ pid: 44, kind: "python", name: "Python", attached: true },
				],
				node: ["vitest.mjs [7]", "forks.js [8]"],
			}),
		).toBe(
			[
				"The debugger followed 1 .NET process (testhost 41), 2 Python processes (Python 43, Python 44) and 2 Node processes (vitest.mjs [7], forks.js [8]).",
				"It could not attach to Orders.Tests 42: the debugger did not attach within 30 s.",
			].join("\n"),
		);
		expect(followedText({ processes: [], node: [], problem: "js-debug did not start within 30 s" })).toBe(
			[
				"The debugger found no process in the command to follow.",
				"Its Node processes ran without the debugger: js-debug did not start within 30 s.",
			].join("\n"),
		);
	});

	it("leaves out of the command's output what the debugger made Node print", () => {
		const output = [
			"Error in the js-debug bootloader, please report to https://aka.ms/js-dbg-issue: Error: This Environment was initialized without a V8::Inspector",
			"    at Object.inspectorOpen (node:inspector:191:3)",
			"    at ml (bootloader.bundle.cdp:8:7233)",
			"Debugger attached.",
			"✔ total adds the lines (15.5ms)",
			"Waiting for the debugger to disconnect...",
			"ℹ tests 1",
			"",
		].join("\n");
		expect(withoutDebuggerNoise(output)).toBe("✔ total adds the lines (15.5ms)\nℹ tests 1\n");
	});

	it("tells that Castro stopped a command the debugger could not follow", () => {
		const stopped: DebugEvent = {
			kind: "run-stopped",
			run: "c1",
			app: "dotnet test",
			why: "the debugger could not attach to process 42: it failed",
			at: 0,
		};
		expect(eventLines(stopped, context)).toEqual([
			"Castro stopped dotnet test, which ran under the debugger: the debugger could not attach to process 42: it failed.",
		]);
	});
});

describe("what the debugger has set", () => {
	const mark: DebugMark = {
		id: "p1",
		kind: "probe",
		owner: "mine",
		place: { path: `${cwd}/src/orders.js`, line: 5, text: "return sum;" },
		expressions: ["order.id"],
		count: 5,
		hits: 1,
		sessions: 1,
		verified: 0,
		pending: 1,
		messages: ["breakpoint.provisionalBreakpoint"],
	};

	it("names each probe's line, what it records, its hits, and where the adapters have not verified it", () => {
		expect(markText(mark, context)).toBe(
			"p1 src/orders.js:5: return sum;, records order.id, 1 of 5 hits, set in 0 of 1 debug sessions, pending in the rest: breakpoint.provisionalBreakpoint",
		);
		expect(markText({ ...mark, owner: "theirs", sessions: 0, pending: 0 }, context)).toContain(
			"no debugger is attached yet, another session's",
		);
	});

	it("lists attachments, marks, recordings, the user's breakpoints and stopped apps", () => {
		const text = listText(
			{
				attachments: [
					{
						name: "dotnet:Api/https",
						owner: "mine",
						targets: [{ pid: 7, kind: "dotnet", state: "failed", error: "the debugger could not attach" }],
					},
				],
				commands: [
					{
						name: "dotnet test",
						owner: "mine",
						processes: [{ pid: 9, kind: "dotnet", state: "attached" }],
						node: ["vitest.mjs [3]"],
					},
				],
				marks: [mark, { ...mark, id: "b1", kind: "pause", hits: 0, condition: "id > 3" }],
				breakpoints: [{ path: `${cwd}/src/a.cs`, line: 9, condition: "x == 1" }],
				stops: [{ app: "npm:api/dev", reason: "yours", place: { path: `${cwd}/src/a.cs`, line: 9 } }],
				exceptions: [{ owner: "mine", mode: "thrown", count: 10, recorded: 2 }],
			},
			context,
		);
		expect(text.split("\n")).toEqual([
			"Attached:",
			"  dotnet:Api/https: process 7 (.NET) not attached: the debugger could not attach",
			"Commands under the debugger:",
			"  dotnet test: process 9 (.NET) attached, 1 Node process",
			"Probes:",
			`  ${markText(mark, context)}`,
			"Pauses:",
			"  b1 src/orders.js:5: return sum;, when id > 3, set in 0 of 1 debug sessions, pending in the rest: breakpoint.provisionalBreakpoint",
			"Recording exceptions thrown: 2 of 10",
			"The user's breakpoints:",
			"  src/a.cs:9 (when x == 1)",
			"Stopped for the user: npm:api/dev at src/a.cs:9",
		]);
		expect(attachmentText({ name: "npm:web/dev", owner: "mine", targets: [] })).toContain(
			"no process the debugger attaches to",
		);
	});
});
