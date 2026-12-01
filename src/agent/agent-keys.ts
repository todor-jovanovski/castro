// Castro's own shortcuts in the agent, from the keymap's agent section: castro keys writes their keys into a key file
// (src/keymap/pi.ts), which the agent registers as pi shortcuts as it starts and on /reload. A Castro run without its
// key file, as from a build that was never installed, takes the starter keymap's keys.
import { readFileSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";
import { parseKey, piKey } from "../keymap/keys.ts";
import type { AgentKeyFile } from "../keymap/pi.ts";
import { keysPaths } from "../keymap/places.ts";
import { STARTER_KEYMAP } from "../keymap/starter.ts";
import { log } from "../log.ts";

function agentKeys(path: string): AgentKeyFile["actions"] {
	try {
		return (JSON.parse(readFileSync(path, "utf8")) as AgentKeyFile).actions;
	} catch {
		return STARTER_KEYMAP.agent.map((action) => ({
			name: action.name,
			description: action.description,
			keys: action.keys.flatMap((text) => {
				const parsed = parseKey(text);
				return "key" in parsed ? [piKey(parsed.key)] : [];
			}),
		}));
	}
}

/** Registers each of Castro's agent actions that has a handler on its keys. */
export function registerAgentKeys(
	pi: ExtensionAPI,
	handlers: Record<string, (ctx: ExtensionContext) => void | Promise<void>>,
	path: string = keysPaths().agent,
): void {
	for (const action of agentKeys(path)) {
		const handler = handlers[action.name];
		if (!handler) {
			log("keys", `the agent has no action ${action.name}, which the key file ${path} names`);
			continue;
		}
		for (const key of action.keys) {
			pi.registerShortcut(key as KeyId, { description: action.description, handler });
		}
	}
}
