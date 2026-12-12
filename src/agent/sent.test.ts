import { describe, expect, it } from "vitest";
import type { SentFromEditor } from "./editor-link.ts";
import { fenced, sentText } from "./sent.ts";

const cwd = "/Users/you/shop";
const base = { path: `${cwd}/src/app.ts`, filetype: "typescript", diagnostics: [] };

describe("what the editor sends", () => {
	it("is a selection's lines as a reference, then the selected text in a fenced block", () => {
		const sent: SentFromEditor = { ...base, from: 3, to: 4, text: "const a = 1;\nconst b = 2;" };
		expect(sentText(sent, cwd)).toEqual({
			reference: "src/app.ts:3-4",
			code: "```typescript\nconst a = 1;\nconst b = 2;\n```",
		});
		expect(sentText({ ...sent, from: 3, to: 3, text: "a" }, cwd).reference).toBe("src/app.ts:3");
	});

	it("is each error under the cursor, then its line", () => {
		const sent: SentFromEditor = {
			...base,
			from: 12,
			to: 12,
			column: 7,
			diagnostics: [
				{
					line: 12,
					column: 5,
					severity: "error",
					code: "2322",
					source: "typescript",
					message: "Type 'string' is not assignable to type 'number'.",
					text: '  const x: number = "a";',
				},
				{ line: 12, column: 5, severity: "warning", message: "Unused x.", text: '  const x: number = "a";' },
			],
		};
		expect(sentText(sent, cwd)).toEqual({
			reference:
				"src/app.ts:12:5: error 2322 (typescript): Type 'string' is not assignable to type 'number'.\nsrc/app.ts:12:5: warning: Unused x.",
			code: '```typescript\n  const x: number = "a";\n```',
		});
	});

	it("is the cursor's line as a reference alone, with neither", () => {
		expect(sentText({ ...base, from: 42, to: 42, column: 3 }, cwd)).toEqual({ reference: "src/app.ts:42:3" });
	});

	it("says first where a debugged app is stopped, and alone when what is sent is that line", () => {
		const frame = { path: `${cwd}/src/orders.ts`, line: 9, name: "total", app: "npm:api/dev, process 42" };
		expect(sentText({ ...base, from: 42, to: 42, column: 3, frame }, cwd)).toEqual({
			reference: "The debugger has npm:api/dev, process 42 stopped at src/orders.ts:9 in total.\nsrc/app.ts:42:3",
		});
		expect(sentText({ ...base, path: frame.path, from: 9, to: 9, frame }, cwd)).toEqual({
			reference: "The debugger has npm:api/dev, process 42 stopped at src/orders.ts:9 in total.",
		});
	});
});

describe("fenced", () => {
	it("takes a fence longer than any run of backticks in the code", () => {
		expect(fenced("a ``` b", "md")).toBe("````md\na ``` b\n````");
	});
});
