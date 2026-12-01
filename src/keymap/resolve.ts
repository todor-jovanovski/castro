// The keymap: the starter keymap with your keymap file's changes over it, and the clash rules (the spec's
// "Keybindings"). A key passes through macOS, then the terminal, then herdr, then the program in the pane, and one that
// a layer uses never reaches the layers after it. So global shortcuts, which are herdr bindings, take their key from
// Neovim and pi too, and clash with editor and agent shortcuts, which never clash with each other.
// A key of yours that is taken makes castro keys refuse; a starter key that anything takes is left out, so your keys
// always win, also over a key a later version adds.
import type { YourKeymap } from "./keymap-file.ts";
import { fromPiKey, type Key, keyId, parseKey } from "./keys.ts";
import { PI_ACTIONS } from "./pi-actions.ts";
import { SECTIONS, type Section, STARTER_KEYMAP } from "./starter.ts";

/** A key that something outside the keymap takes, and what. */
export interface TakenKey {
	key: Key;
	/** What takes it, as castro keys names it, such as "Spotlight". */
	by: string;
	/** How to free it, when it can be freed, as "turn it off in System Settings". */
	fix?: string;
}

/** The keys each layer the keymap's keys pass through takes, besides the keymap's own. */
export interface Layers {
	/** Keys macOS takes before any app. */
	macos: readonly TakenKey[];
	/** Keys the terminal takes: those your configuration of it adds, and those it keeps by convention. */
	terminal: readonly TakenKey[];
	/** herdr's direct keys: its prefix, and those your herdr configuration adds besides Castro's. */
	herdr: readonly TakenKey[];
	/** Keys Neovim or one of Castro's plugins uses in any mode. */
	neovim: readonly TakenKey[];
}

export const NO_LAYERS: Layers = { macos: [], terminal: [], herdr: [], neovim: [] };

export type Taker =
	| { layer: "macos" | "terminal" | "herdr" | "neovim"; by: string; fix?: string }
	/** pi's own key for one of its actions that your keymap file does not change. */
	| { layer: "pi"; action: string }
	| { layer: "keymap"; section: Section; action: string; yours: boolean };

export interface BoundKey {
	key: Key;
	/** Whether it is your keymap file's, rather than the starter keymap's. */
	yours: boolean;
}

export interface LeftOutKey {
	key: Key;
	takenBy: Taker[];
}

export interface KeymapAction {
	section: Section;
	name: string;
	description: string;
	/** The keys it is bound to; for one of pi's own actions your keymap file leaves alone, pi's own keys for it. */
	keys: BoundKey[];
	/** Its starter keys that something else takes. */
	leftOut: LeftOutKey[];
	/** Whether your keymap file changes it. */
	yours: boolean;
	/** Whether its keys take keys Neovim uses, on purpose. */
	overVim: boolean;
	/** Whether it is one of pi's own actions, whose keys are pi's unless your keymap file changes them. */
	pi: boolean;
}

/** A key of yours that is taken, which makes castro keys refuse. */
export interface Refusal {
	section: Section;
	action: string;
	key: Key;
	takenBy: Taker[];
}

export interface Keymap {
	actions: KeymapAction[];
	refusals: Refusal[];
}

interface Candidate {
	section: Section;
	action: string;
	key: Key;
	yours: boolean;
	overVim: boolean;
}

/** Which sections' keys clash with a section's: global with all, the others with global and themselves. */
function clashes(a: Section, b: Section): boolean {
	return a === "global" || b === "global" || a === b;
}

/** The starter keymap's keys for an action, which are its own to get right. */
function starterKeys(section: Section, name: string): Key[] {
	const action = STARTER_KEYMAP[section].find((candidate) => candidate.name === name);
	return (action?.keys ?? []).map((text) => {
		const parsed = parseKey(text);
		if ("error" in parsed) throw new Error(`The starter keymap's ${section} ${name} has a bad key: ${parsed.error}`);
		return parsed.key;
	});
}

/** The keymap from the starter keymap, your keymap file and what each layer takes. */
export function resolveKeymap(yours: YourKeymap, layers: Layers): Keymap {
	const candidates: Candidate[] = [];
	for (const section of SECTIONS) {
		for (const action of STARTER_KEYMAP[section]) {
			const entry = yours[section].get(action.name);
			const keys = entry ? entry.keys : starterKeys(section, action.name);
			const overVim = entry ? entry.overVim : !!action.overVim;
			for (const key of keys) candidates.push({ section, action: action.name, key, yours: !!entry, overVim });
		}
	}
	for (const [action, entry] of yours.agent) {
		if (!PI_ACTIONS.some((pi) => pi.id === action)) continue;
		for (const key of entry.keys) candidates.push({ section: "agent", action, key, yours: true, overVim: false });
	}

	const piTakers = piDefaults(yours);
	const takersOf = (candidate: Candidate): Taker[] => {
		const id = keyId(candidate.key);
		const outside = (layer: keyof Layers) =>
			layers[layer]
				.filter((taken) => keyId(taken.key) === id)
				.map((taken): Taker => (taken.fix ? { layer, by: taken.by, fix: taken.fix } : { layer, by: taken.by }));
		const takers: Taker[] = [...outside("macos"), ...outside("terminal"), ...outside("herdr")];
		if (candidate.section !== "agent" && !candidate.overVim) takers.push(...outside("neovim"));
		// A global shortcut takes its key from pi, and Castro's own agent shortcuts share pi's keys, so both clash with
		// the keys pi keeps for its own actions.
		const isPiAction = PI_ACTIONS.some((action) => action.id === candidate.action);
		if (candidate.section === "global" || (candidate.section === "agent" && !isPiAction))
			takers.push(...(piTakers.get(id) ?? []));
		for (const other of candidates) {
			if (other === candidate || keyId(other.key) !== id || !clashes(candidate.section, other.section)) continue;
			if (other.section === candidate.section && other.action === candidate.action) continue;
			takers.push({ layer: "keymap", section: other.section, action: other.action, yours: other.yours });
		}
		return takers;
	};

	const bound = new Map<Candidate, BoundKey>();
	const leftOut = new Map<Candidate, LeftOutKey>();
	const refusals: Refusal[] = [];
	for (const candidate of candidates) {
		const takers = takersOf(candidate);
		if (candidate.yours) {
			// A starter key that clashes with yours is the one left out.
			const blocking = takers.filter((taker) => taker.layer !== "keymap" || taker.yours);
			if (blocking.length > 0) {
				refusals.push({ section: candidate.section, action: candidate.action, key: candidate.key, takenBy: blocking });
			} else bound.set(candidate, { key: candidate.key, yours: true });
			continue;
		}
		const starter = takers.find((taker) => taker.layer === "keymap" && !taker.yours);
		if (starter && starter.layer === "keymap") {
			throw new Error(
				`The starter keymap gives ${keyId(candidate.key)} to both ${candidate.section} ${candidate.action} and ${starter.section} ${starter.action}`,
			);
		}
		if (takers.length > 0) leftOut.set(candidate, { key: candidate.key, takenBy: takers });
		else bound.set(candidate, { key: candidate.key, yours: false });
	}

	const actions: KeymapAction[] = [];
	for (const section of SECTIONS) {
		const names = [
			...STARTER_KEYMAP[section].map((action) => ({ name: action.name, description: action.description, pi: false })),
			...(section === "agent"
				? PI_ACTIONS.map((action) => ({ name: action.id, description: action.description, pi: true }))
				: []),
		];
		for (const { name, description, pi } of names) {
			const own = candidates.filter((candidate) => candidate.section === section && candidate.action === name);
			const entry = yours[section].get(name);
			const starter = STARTER_KEYMAP[section].find((action) => action.name === name);
			const piOwn = pi && !entry;
			actions.push({
				section,
				name,
				description,
				keys: piOwn ? piOwnKeys(name) : own.flatMap((candidate) => bound.get(candidate) ?? []),
				leftOut: own.flatMap((candidate) => leftOut.get(candidate) ?? []),
				yours: entry !== undefined,
				overVim: entry ? entry.overVim : !!starter?.overVim,
				pi,
			});
		}
	}
	return { actions, refusals };
}

/** The keys pi keeps for its own actions, those your keymap file leaves as pi has them, by key. */
function piDefaults(yours: YourKeymap): Map<string, Taker[]> {
	const takers = new Map<string, Taker[]>();
	for (const action of PI_ACTIONS) {
		if (yours.agent.has(action.id)) continue;
		for (const text of action.keys) {
			const key = fromPiKey(text);
			if (!key) continue;
			const id = keyId(key);
			takers.set(id, [...(takers.get(id) ?? []), { layer: "pi", action: action.id }]);
		}
	}
	return takers;
}

function piOwnKeys(id: string): BoundKey[] {
	const action = PI_ACTIONS.find((candidate) => candidate.id === id);
	return (action?.keys ?? []).flatMap((text) => {
		const key = fromPiKey(text);
		return key ? [{ key, yours: false }] : [];
	});
}
