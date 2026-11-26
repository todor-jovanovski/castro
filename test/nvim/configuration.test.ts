import { describe, expect } from "vitest";
import { test } from "./fixtures.ts";

const within = <T>(promise: Promise<T>, ms: number) =>
	Promise.race([
		promise,
		new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms)),
	]);

describe("Castro's Neovim configuration", () => {
	// Neovim's default would hold this request, and every one after it, behind a hit-enter prompt in the attached editor.
	test("never holds requests behind a hit-enter prompt while an editor is attached", async ({
		editorServer,
		editor,
	}) => {
		const attachedEditor = await editorServer.connect();
		await attachedEditor.request("nvim_ui_attach", [80, 24, { ext_linegrid: true }]);
		await within(editor.request("nvim_exec2", ['echo "one\\ntwo\\nthree"', {}]), 2000);
		expect(await within(editor.request("nvim_eval", ["1 + 1"]), 2000)).toBe(2);
		await attachedEditor.close();
	});
});
