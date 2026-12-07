// pi prints the help for `castro --help`, since most of it is pi's own options. Castro corrects the line about
// `update`, which it handles, and adds the commands that are Castro's alone.

const PI_UPDATE_LINE = /^( {2}castro )update \[source\|self\|pi\]( +)Update pi, extensions, or model catalogs$/m;
const PI_COMMAND_HELP_LINE = /^( {2}castro <command> --help +Show help for .*)update\//m;

const CASTRO_COMMANDS: readonly [string, string][] = [
	["update [source|self]", "Update Castro, extensions, or model catalogs (--from <folder> installs a local build)"],
	["rollback", "Return to the version of Castro that was current before the last update or rollback"],
	["import [--list|--yes]", "Bring over what you choose from your pi and Claude Code setups"],
	[
		"editor [<file>[:line]]",
		"Open the editor on this workspace's editor server, starting it if needed, with a file open at its line",
	],
	[
		"sessions [--list]",
		"Every open session, those waiting for you first, and every open task: go to a session, stop or message it, or start an agent on a task",
	],
	[
		"history [--all] <words>",
		"Search what this project's sessions said and ran, or with --all every project's, and how to resume each",
	],
	["idea [--general] [<text>]", "Note an idea for this project, or for none; without text, write it in the editor"],
	["keys [--list|--remove]", "Write Castro's keymap, with your changes in ~/.castro/keymap.toml, into every tool"],
	["doctor", "Check where Castro reaches into other tools, such as its herdr plugin, and fix what drifted"],
];

/** pi's help with Castro's commands in it, or undefined if text is not pi's help. */
export function castroHelp(text: string): string | undefined {
	const update = PI_UPDATE_LINE.exec(text);
	if (!update) return undefined;
	const [line, indent = "", gap = ""] = update;
	const width = indent.length + "update [source|self|pi]".length + gap.length;
	const castroLines = CASTRO_COMMANDS.map(([command, description]) =>
		`${indent}${command}`.padEnd(width - 1).concat(" ", description),
	);
	return text
		.replace(line, castroLines.join("\n"))
		.replace(PI_COMMAND_HELP_LINE, "$1update/rollback/import/editor/sessions/history/idea/keys/doctor/");
}

/** Rewrites pi's help as pi prints it, for the rest of this process, which pi ends once its help is printed. */
export function rewritePiHelp(): void {
	const log = console.log;
	console.log = (...data: unknown[]) => {
		log(...data.map((item) => (typeof item === "string" ? (castroHelp(item) ?? item) : item)));
	};
}
