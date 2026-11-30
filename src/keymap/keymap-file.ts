// Your keymap file, ~/.castro/keymap.toml: your changes to the starter keymap, and nothing else (CONTEXT.md). Each
// entry gives an action other keys, or none, which unbinds it, and may take a key from Vim on purpose with
// over-vim = true. castro keys creates it with only comments when it is missing, and Castro never changes it after.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse, TomlError } from "smol-toml";
import { closestName, herdrKey, type Key, keyId, parseKey } from "./keys.ts";
import { PI_ACTIONS } from "./pi-actions.ts";
import { SECTIONS, type Section, STARTER_KEYMAP } from "./starter.ts";

export function keymapFilePath(home: string = homedir()): string {
	return join(home, ".castro", "keymap.toml");
}

/** One action's entry in your keymap file. */
export interface YourEntry {
	/** Its keys, none when it unbinds the action. */
	keys: Key[];
	/** Whether it takes keys Neovim uses, on purpose. */
	overVim: boolean;
}

/** Your keymap file's entries, by section and action. */
export type YourKeymap = Readonly<Record<Section, ReadonlyMap<string, YourEntry>>>;

export const NO_CHANGES: YourKeymap = { global: new Map(), editor: new Map(), agent: new Map() };

/** The actions each section of the keymap knows: Castro's own, and in the agent section pi's too. */
export function sectionActions(section: Section): string[] {
	const castro = STARTER_KEYMAP[section].map((action) => action.name);
	return section === "agent" ? [...castro, ...PI_ACTIONS.map((action) => action.id)] : castro;
}

/** Your keymap file, or no changes when there is none; throws with every problem the file has. */
export function readKeymapFile(path: string): YourKeymap {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return NO_CHANGES;
		throw error;
	}
	return parseKeymapFile(text, path);
}

/** Your keymap file's problems, each naming where in the file it is. */
export class KeymapFileError extends Error {
	readonly problems: readonly string[];

	constructor(path: string, problems: readonly string[]) {
		super(
			`${path} has ${problems.length === 1 ? "a problem" : "problems"}:\n${problems.map((p) => `  ${p}`).join("\n")}`,
		);
		this.name = "KeymapFileError";
		this.problems = problems;
	}
}

export function parseKeymapFile(text: string, path: string): YourKeymap {
	let document: Record<string, unknown>;
	try {
		document = parse(text);
	} catch (error) {
		if (error instanceof TomlError) {
			throw new KeymapFileError(path, [`line ${error.line}, column ${error.column}: ${error.message.split("\n")[0]}`]);
		}
		throw error;
	}
	const problems: string[] = [];
	const keymap = { global: new Map(), editor: new Map(), agent: new Map() } satisfies Record<
		Section,
		Map<string, YourEntry>
	>;
	for (const [name, value] of Object.entries(document)) {
		const section = SECTIONS.find((known) => known === name);
		if (!section) {
			const closest = closestName(name, SECTIONS);
			problems.push(
				`[${name}] is not a section${closest ? `; did you mean [${closest}]?` : ""}; the sections are [global], [editor] and [agent]`,
			);
			continue;
		}
		if (!isTable(value)) {
			problems.push(`${section} must be a section, [${section}]`);
			continue;
		}
		for (const [action, entry] of sectionEntries(section, value)) {
			const where = `[${section}] ${action}`;
			const known = checkAction(section, action);
			if (known) {
				problems.push(`${where}: ${known}`);
				continue;
			}
			const parsed = parseEntry(section, entry);
			if ("problems" in parsed) problems.push(...parsed.problems.map((problem) => `${where}: ${problem}`));
			else keymap[section].set(action, parsed.entry);
		}
	}
	if (problems.length > 0) throw new KeymapFileError(path, problems);
	return keymap;
}

function isTable(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

/**
 * A section's entries by action. pi's action ids have dots, which TOML reads as tables within tables unless the name is
 * quoted, so in the agent section app.model.select = "..." counts as "app.model.select" = "...".
 */
function sectionEntries(section: Section, table: Record<string, unknown>): [string, unknown][] {
	if (section !== "agent") return Object.entries(table);
	const entries: [string, unknown][] = [];
	const walk = (prefix: string, value: Record<string, unknown>) => {
		for (const [name, entry] of Object.entries(value)) {
			const action = prefix ? `${prefix}.${name}` : name;
			if (isTable(entry) && !("keys" in entry) && !sectionActions("agent").includes(action)) walk(action, entry);
			else entries.push([action, entry]);
		}
	};
	walk("", table);
	return entries;
}

/** Why an action is not one of the section's, naming the one meant, or undefined if it is. */
function checkAction(section: Section, action: string): string | undefined {
	const actions = sectionActions(section);
	if (actions.includes(action)) return undefined;
	const elsewhere = SECTIONS.find((other) => sectionActions(other).includes(action));
	if (elsewhere) return `it is an action of the ${elsewhere} section, so it goes under [${elsewhere}]`;
	const closest = closestName(action, actions);
	return `the ${section} section has no action ${action}${closest ? `; did you mean ${closest}?` : ""}; castro keys --list shows them all`;
}

function parseEntry(section: Section, value: unknown): { entry: YourEntry } | { problems: string[] } {
	let keys: unknown = value;
	let overVim = false;
	if (isTable(value)) {
		const unknown = Object.keys(value).filter((field) => field !== "keys" && field !== "over-vim");
		if (unknown.length > 0) {
			return { problems: [`an entry takes keys and over-vim, not ${unknown.join(" or ")}`] };
		}
		if (!("keys" in value)) return { problems: ['an entry needs its keys, such as keys = "cmd+b"'] };
		keys = value.keys;
		if ("over-vim" in value) {
			if (typeof value["over-vim"] !== "boolean") return { problems: ["over-vim is true or false"] };
			if (section === "agent") return { problems: ["over-vim is for keys Neovim uses, which agent keys never reach"] };
			overVim = value["over-vim"];
		}
	}
	const texts = typeof keys === "string" ? [keys] : keys;
	if (!Array.isArray(texts) || texts.some((text) => typeof text !== "string")) {
		return { problems: ['its keys are a key, such as "cmd+b", a list of them, or [] for none'] };
	}
	const problems: string[] = [];
	const parsed = new Map<string, Key>();
	for (const text of texts as string[]) {
		const result = parseKey(text);
		if ("error" in result) problems.push(result.error);
		else if (section === "global" && herdrKey(result.key) === undefined) {
			problems.push(`herdr cannot bind ${keyId(result.key)}, and global shortcuts are herdr bindings`);
		} else parsed.set(keyId(result.key), result.key);
	}
	return problems.length > 0 ? { problems } : { entry: { keys: [...parsed.values()], overVim } };
}

/** What castro keys writes when your keymap file is missing: only comments, so it changes nothing yet. */
export const KEYMAP_FILE_TEMPLATE = `# Your changes to Castro's starter keymap. castro keys writes them, with the starter keymap, into WezTerm, herdr,
# Neovim and pi. Every action you leave out keeps its starter keys, also the actions later versions of Castro add.
#
# Keys are written one way for every tool: the modifiers cmd, ctrl, alt (or option) and shift, then one key, such as
# cmd+shift+o, ctrl+tab, alt+enter or cmd+[. Name the key as it is without shift: cmd+shift+/ rather than cmd+?.
# A shortcut has cmd, ctrl or alt, or is a function key, f1 to f12.
#
# An entry gives an action one key, several, or none, which unbinds it:
#
# [global]                  # shortcuts that work in any pane
# go-to-file = "cmd+p"
#
# [editor]                  # IDE actions in the editor, in every mode
# find-usages = ["cmd+u", "alt+f7"]
# file-structure = []
# go-to-line = { keys = "ctrl+g", over-vim = true }   # over-vim takes a key Vim uses, on purpose
#
# [agent]                   # the agent's shortcuts, by pi's own action names
# "app.model.select" = "cmd+m"
#
# castro keys --list shows every action's name with its keys, and castro keys writes the changes you make here.
`;
