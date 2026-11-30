// The starter keymap: the keymap this version of Castro ships with (CONTEXT.md), as docs/phase-1-plan.md's "Starter
// keymap" lays it out, Rider's macOS shortcuts where Rider has one without a function key. Your keymap file holds only
// your changes to it, so keys for actions a later version adds reach you without touching your file.
// The agent keeps pi's own shortcuts (pi-actions.ts), so the agent section has no actions of Castro's own yet.

export type Section = "global" | "editor" | "agent";

export const SECTIONS: readonly Section[] = ["global", "editor", "agent"];

export interface Action {
	/** Its stable name in its section, which your keymap file and the tools' configurations use. */
	name: string;
	description: string;
	/** The starter keymap's keys for it, as the keymap writes keys. */
	keys: readonly string[];
	/** Whether its keys take keys Neovim uses, on purpose, as a Rider shortcut that clashes with Vim does. */
	overVim?: boolean;
}

export const STARTER_KEYMAP: Readonly<Record<Section, readonly Action[]>> = {
	// Shortcuts that work in any pane, as herdr bindings that call the herdr plugin's action of the same name.
	global: [
		{
			name: "switch-editor-agent",
			description: "Switch between this workspace's editor and agent, opening either if it is missing",
			keys: ["cmd+esc"],
		},
		{
			name: "open-editor-beside",
			description: "Bring the editor beside this pane, or send it back to its tab",
			keys: ["cmd+shift+esc"],
		},
		{ name: "go-to-file", description: "Go to file", keys: ["cmd+shift+o"] },
		{ name: "search-everywhere", description: "Search everywhere: files, symbols and actions", keys: ["cmd+t"] },
		{ name: "find-in-files", description: "Find in files", keys: ["cmd+shift+f"] },
	],
	// IDE actions in Neovim, in every mode (nvim/lua/castro/actions.lua).
	editor: [
		{ name: "go-to-declaration", description: "Go to declaration", keys: ["cmd+b"] },
		{ name: "find-usages", description: "Find usages", keys: ["cmd+u"] },
		{ name: "go-to-symbol", description: "Go to symbol", keys: ["cmd+alt+o"] },
		{ name: "go-to-type", description: "Go to type", keys: ["cmd+o"] },
		{ name: "recent-files", description: "Recent files", keys: ["cmd+e"] },
		{ name: "file-structure", description: "File structure", keys: ["cmd+7"] },
		{ name: "back", description: "Back", keys: ["cmd+["] },
		{ name: "forward", description: "Forward", keys: ["cmd+]"] },
		{ name: "next-error", description: "Next error, or warning in a file without errors", keys: ["cmd+j"] },
		{
			name: "previous-error",
			description: "Previous error, or warning in a file without errors",
			keys: ["cmd+shift+j"],
		},
		{ name: "error-description", description: "Error description", keys: ["cmd+i"] },
		{ name: "quick-documentation", description: "Quick documentation", keys: ["cmd+d"] },
		{ name: "parameter-info", description: "Parameter info", keys: ["cmd+p"] },
		{ name: "context-actions", description: "Context actions and quick fixes", keys: ["alt+enter"] },
		{ name: "reformat", description: "Reformat the file, or the selection", keys: ["cmd+alt+l"] },
		{ name: "comment", description: "Comment or uncomment the line, or the selection", keys: ["cmd+/"] },
		{ name: "go-to-line", description: "Go to line", keys: ["cmd+l"] },
		{ name: "find-action", description: "Find action", keys: ["cmd+shift+a"] },
		{ name: "close-tab", description: "Close the file, keeping its window", keys: ["cmd+w"] },
		// Vim's Ctrl+Tab goes to the last tab page, and Castro's editor shows no tab pages.
		{ name: "switcher", description: "Switcher: open files", keys: ["ctrl+tab"], overVim: true },
		{ name: "file-explorer", description: "File explorer", keys: ["cmd+1"] },
		{ name: "problems", description: "Problems", keys: ["cmd+6"] },
		{ name: "git", description: "Git changes", keys: ["cmd+9"] },
		{ name: "switch-solution", description: "Switch C# solution", keys: ["cmd+shift+s"] },
	],
	agent: [],
};
