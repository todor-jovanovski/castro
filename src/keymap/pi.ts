// The agent section in pi: pi's keybindings.json in Castro's agent folder, which pi reads as it starts and on /reload,
// for pi's own actions, and a key file of Castro's own agent actions, which Castro's agent registers as pi shortcuts.
// keybindings.json is Castro's own file, written whole from the keymap, with only the pi actions your keymap file
// changes, so the rest keep pi's own keys; a keybindings.json Castro did not write is kept as a backup the first time.
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { writeFileAtomicallyIfChanged } from "../atomic-write.ts";
import { piKey } from "./keys.ts";
import { freeBackupPath, type KeysPaths, readKeysState, updateKeysState } from "./places.ts";
import type { Keymap } from "./resolve.ts";

export function piKeybindings(keymap: Keymap): string {
	const bindings: Record<string, string[]> = {};
	for (const action of keymap.actions) {
		if (action.section === "agent" && action.pi && action.yours)
			bindings[action.name] = action.keys.map((bound) => piKey(bound.key));
	}
	return `${JSON.stringify(bindings, null, "\t")}\n`;
}

/** The key file of Castro's own agent actions, which Castro's agent reads as it starts and on /reload. */
export interface AgentKeyFile {
	/** Each of Castro's agent actions, with its keys in pi's notation. */
	actions: { name: string; description: string; keys: string[] }[];
}

export function agentKeyFile(keymap: Keymap): string {
	const file: AgentKeyFile = {
		actions: keymap.actions
			.filter((action) => action.section === "agent" && !action.pi)
			.map((action) => ({
				name: action.name,
				description: action.description,
				keys: action.keys.map((bound) => piKey(bound.key)),
			})),
	};
	return `${JSON.stringify(file, null, "\t")}\n`;
}

/** Writes pi's keybindings.json; says whether it changed it, and where it kept the one it replaced, if it kept one. */
export function writePiKeybindings(paths: KeysPaths, keymap: Keymap): { changed: boolean; backup?: string } {
	const content = piKeybindings(keymap);
	const path = paths.piKeybindings;
	let backup: string | undefined;
	if (!readKeysState(paths).piWritten && existsSync(path) && readFileSync(path, "utf8") !== content) {
		backup = freeBackupPath(path);
		copyFileSync(path, backup);
	}
	const changed = writeFileAtomicallyIfChanged(path, content);
	updateKeysState(paths, (state) => ({
		...state,
		piWritten: true,
		backups: backup ? { ...state.backups, pi: backup } : state.backups,
	}));
	return { changed, backup };
}
