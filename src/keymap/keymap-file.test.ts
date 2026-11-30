import { describe, expect, it } from "vitest";
import { KEYMAP_FILE_TEMPLATE, KeymapFileError, NO_CHANGES, parseKeymapFile, type YourKeymap } from "./keymap-file.ts";
import { keyId } from "./keys.ts";

function entries(keymap: YourKeymap): Record<string, Record<string, unknown>> {
	return Object.fromEntries(
		Object.entries(keymap).map(([section, actions]) => [
			section,
			Object.fromEntries(
				[...actions].map(([action, entry]) => [action, { keys: entry.keys.map(keyId), overVim: entry.overVim }]),
			),
		]),
	);
}

function problems(text: string): readonly string[] {
	try {
		parseKeymapFile(text, "keymap.toml");
	} catch (error) {
		if (error instanceof KeymapFileError) return error.problems;
		throw error;
	}
	throw new Error("the file parsed");
}

describe("parseKeymapFile", () => {
	it("reads one key, several, none and over-vim, and pi's dotted action names quoted or not", () => {
		const keymap = parseKeymapFile(
			`
[global]
go-to-file = "Cmd+P"
[editor]
find-usages = ["cmd+u", "alt+f7", "cmd+u"]
file-structure = []
go-to-line = { keys = "ctrl+g", over-vim = true }
[agent]
"app.model.select" = "cmd+m"
app.thinking.cycle = []
[agent.tui.editor]
undo = "cmd+z"
`,
			"keymap.toml",
		);
		expect(entries(keymap)).toEqual({
			global: { "go-to-file": { keys: ["cmd+p"], overVim: false } },
			editor: {
				"find-usages": { keys: ["cmd+u", "alt+f7"], overVim: false },
				"file-structure": { keys: [], overVim: false },
				"go-to-line": { keys: ["ctrl+g"], overVim: true },
			},
			agent: {
				"app.model.select": { keys: ["cmd+m"], overVim: false },
				"app.thinking.cycle": { keys: [], overVim: false },
				"tui.editor.undo": { keys: ["cmd+z"], overVim: false },
			},
		});
	});

	it("makes no changes from the file castro keys creates", () => {
		expect(entries(parseKeymapFile(KEYMAP_FILE_TEMPLATE, "keymap.toml"))).toEqual(entries(NO_CHANGES));
	});

	it("says what is wrong with each entry, naming what was meant", () => {
		expect(
			problems(`
[editor]
go-to-declartion = "cmd+b"
find-in-files = "cmd+shift+f"
find-usages = "command+u"
reformat = { keys = "cmd+alt+l", over-vim = "yes" }
comment = { key = "cmd+/" }
problems = 6
[global]
go-to-file = "cmd+home"
[agent]
"app.model.select" = { keys = "cmd+m", over-vim = true }
app.model.selct = "cmd+m"
[edtor]
`),
		).toEqual([
			"[editor] go-to-declartion: the editor section has no action go-to-declartion; did you mean go-to-declaration?; castro keys --list shows them all",
			"[editor] find-in-files: it is an action of the global section, so it goes under [global]",
			"[editor] find-usages: command+u has no key command; did you mean cmd+u?",
			"[editor] reformat: over-vim is true or false",
			"[editor] comment: an entry takes keys and over-vim, not key",
			'[editor] problems: its keys are a key, such as "ctrl+alt+b", a list of them, or [] for none',
			"[global] go-to-file: herdr cannot bind cmd+home, and global shortcuts are herdr bindings",
			"[agent] app.model.select: over-vim is for keys Neovim uses, which agent keys never reach",
			"[agent] app.model.selct: the agent section has no action app.model.selct; did you mean app.model.select?; castro keys --list shows them all",
			"[edtor] is not a section; did you mean [editor]?; the sections are [global], [editor] and [agent]",
		]);
	});

	it("says where TOML it cannot read goes wrong", () => {
		expect(problems('[editor]\ngo-to-line = "cmd+l\n')).toEqual([expect.stringMatching(/^line 2, column \d+: /)]);
	});
});
