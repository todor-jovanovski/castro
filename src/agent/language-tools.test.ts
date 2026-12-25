import { describe, expect, it } from "vitest";
import { formatDiagnostics, formatLocations } from "./language-tools.ts";

const cwd = "/Users/you/shop";

describe("formatLocations", () => {
	it("groups locations by file, each with its trimmed line, and names those outside the source files", () => {
		const text = formatLocations(
			{
				files: [
					{ path: `${cwd}/src/a.ts`, line: 3, column: 5, text: "    greet(name);" },
					{ path: `${cwd}/src/a.ts`, line: 9, column: 1, text: "greet(other);" },
					{ path: `${cwd}/src/b.ts`, line: 1, column: 10, text: "import { greet } from './a';" },
				],
				others: ["csharp:/metadata/projects/App/assemblies/System.Runtime/symbols/System.String.cs"],
			},
			'4 usages of "greet":',
			cwd,
		);
		expect(text).toBe(
			[
				'4 usages of "greet":',
				"src/a.ts",
				"  3:5  greet(name);",
				"  9:1  greet(other);",
				"src/b.ts",
				"  1:10  import { greet } from './a';",
				"Outside the source files:",
				"  csharp:/metadata/projects/App/assemblies/System.Runtime/symbols/System.String.cs (decompiled from an assembly's metadata)",
			].join("\n"),
		);
	});

	it("cuts a long list to pi's limits, with the total", () => {
		const files = Array.from({ length: 3000 }, (_, index) => ({
			path: `${cwd}/src/a.ts`,
			line: index + 1,
			column: 1,
			text: "greet();",
		}));
		const text = formatLocations({ files, others: [] }, "3000 usages:", cwd);
		expect(text).toMatch(/\[Cut to 2000 of 3002 lines; 3000 found in all\./);
	});
});

describe("formatDiagnostics", () => {
	it("counts each file's errors and warnings, and lists them with their lines", () => {
		const text = formatDiagnostics(
			[
				{
					path: `${cwd}/src/a.ts`,
					diagnostics: [
						{
							line: 3,
							column: 7,
							severity: "error",
							code: "2322",
							source: "ts",
							message: "Type 'string' is not assignable to type 'number'.",
							text: '  const n: number = "x";',
						},
						{ line: 5, column: 1, severity: "warning", message: "Unused.", text: "let x;" },
					],
				},
				{ path: `${cwd}/src/b.ts`, diagnostics: [] },
				{ path: `${cwd}/src/c.ts`, diagnostics: [], note: "its language server reported nothing about it" },
				{ path: `${cwd}/src/gone.ts`, diagnostics: [], error: "does not exist" },
			],
			cwd,
		);
		expect(text).toBe(
			[
				"src/a.ts: 1 error, 1 warning",
				"  3:7 error 2322 (ts): Type 'string' is not assignable to type 'number'.",
				'    const n: number = "x";',
				"  5:1 warning: Unused.",
				"    let x;",
				"src/b.ts: no errors or warnings",
				"src/c.ts: no errors or warnings (its language server reported nothing about it)",
				"src/gone.ts: does not exist",
			].join("\n"),
		);
	});
});
