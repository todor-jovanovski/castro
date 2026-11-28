import { describe, expect, it } from "vitest";
import { editorSocketOf } from "./editor-pane.ts";

describe("editorSocketOf", () => {
	it("finds the editor server a Neovim attached with --remote-ui is an editor of", () => {
		const neovim = "/Users/me/.castro/install/versions/0.1.0+abc/neovim/bin/nvim";
		expect(editorSocketOf([neovim, "--clean", "--server", "/s/a.sock", "--remote-ui"])).toBe("/s/a.sock");
		expect(editorSocketOf(["nvim", "--remote-ui", "--server", "/s/b.sock"])).toBe("/s/b.sock");
	});

	it("finds none in an editor server itself, another program, or a Neovim of its own", () => {
		expect(editorSocketOf(["nvim", "--headless", "--listen", "/s/a.sock"])).toBeUndefined();
		expect(editorSocketOf(["node", "castro.js", "editor", "--remote-ui", "--server", "/s/a.sock"])).toBeUndefined();
		expect(editorSocketOf(["nvim", "notes.md"])).toBeUndefined();
	});
});
