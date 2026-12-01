// Writing the keymap into every tool (ADR-0010, the spec's "Keybindings"). Castro's own files are written whole: the
// editor section for Neovim, pi's keybindings.json and the Lua file WezTerm's line loads. WezTerm's and herdr's
// configuration are yours, so Castro touches them in one marked place each, only once you agree, keeping a backup
// before its first change to each. Then every running herdr server reloads its configuration and every running editor
// server its keys; WezTerm reloads Castro's file on its own, and agents take new keys on /reload or their next start.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { lock } from "proper-lockfile";
import { writeFileAtomically, writeFileAtomicallyIfChanged } from "../atomic-write.ts";
import type { Finding, HerdrCli } from "../herdr/plugin.ts";
import { findExecutable } from "../processes.ts";
import { installLayout, readCurrent } from "../setup/install-layout.ts";
import {
	currentSection,
	herdrConfigPath,
	herdrSection,
	herdrTakenKeys,
	reloadHerdrServers,
	withSection,
} from "./herdr.ts";
import { KeymapFileError, NO_CHANGES, readKeymapFile, type YourEntry, type YourKeymap } from "./keymap-file.ts";
import { fromWeztermKey, keyId } from "./keys.ts";
import { macosTakenKeys } from "./macos.ts";
import { type CastroNeovim, editorKeyFile, neovimTakenKeys, reloadEditorServers } from "./neovim.ts";
import { agentKeyFile, writePiKeybindings } from "./pi.ts";
import { freeBackupPath, type KeysPaths, type KeysState, readKeysState, updateKeysState } from "./places.ts";
import {
	type Keymap,
	type KeymapAction,
	type Layers,
	type LeftOutKey,
	type Refusal,
	resolveKeymap,
	type TakenKey,
	type Taker,
} from "./resolve.ts";
import { SECTIONS } from "./starter.ts";
import { currentTerminal, keysNeeding, needsKittyProtocol } from "./terminal.ts";
import {
	findWezterm,
	hasLine,
	keymapKeys,
	MINIMAL_CONFIG,
	type Wezterm,
	weztermLuaFile,
	weztermRemovals,
	weztermTakenKeys,
	withLine,
	withoutLine,
} from "./wezterm.ts";

/** What writing the keymap needs to know, from the version of Castro that writes it. */
export interface KeysRuntime {
	paths: KeysPaths;
	/** The environment castro was started with, which names the terminal and WezTerm's and herdr's configuration. */
	env: NodeJS.ProcessEnv;
	herdr: HerdrCli;
	/** The version of Castro writing. */
	build: string;
	/** Castro's own Neovim, whose keys editor and global shortcuts are checked against; none outside an install. */
	neovim?: CastroNeovim;
	/** The keys macOS takes, read from your Mac's settings unless a test gives them. */
	macos?: () => TakenKey[];
}

export interface KeysWrite {
	/** Your keys that something takes: castro keys refuses them and writes nothing, and other writes leave them out. */
	refusals: Refusal[];
	/** Whether the keymap was written. */
	written: boolean;
	/** Whether writing changed any file. */
	changed: boolean;
	keymap: Keymap;
	/** What to tell you on every write, as an update's: what was left out, changed in your files or went wrong. */
	summary: string[];
	/** What else castro keys tells you: what it wrote and reloaded. */
	details: string[];
}

/** The keymap as it would be written now, from your keymap file and what each tool takes. */
export interface KeysPlan {
	keymap: Keymap;
	/** Your keys that something takes, which the keymap leaves out unless castro keys refuses them. */
	refusals: Refusal[];
	gathered: Gathered;
	/** What castro keys says about reading your keymap file and the tools. */
	notes: string[];
}

/**
 * The keymap from your keymap file and what each tool takes. With refuse, a keymap file with problems throws, and
 * your keys that are taken stay out of the keymap as refusals; without, the starter keymap stands in for a keymap
 * file with problems, and your keys that are taken are left out.
 */
export async function planKeys(runtime: KeysRuntime, options: { refuse: boolean }): Promise<KeysPlan> {
	const notes: string[] = [];
	let yours: YourKeymap;
	try {
		yours = readKeymapFile(runtime.paths.keymapFile);
	} catch (error) {
		if (options.refuse || !(error instanceof KeymapFileError)) throw error;
		notes.push(`${error.message}\nCastro's keys were written from the starter keymap alone; castro keys says more.`);
		yours = NO_CHANGES;
	}
	const gathered = await gather(runtime);
	notes.push(...gathered.notes);
	const keymap = resolveKeymap(yours, gathered.layers);
	const { refusals } = keymap;
	if (refusals.length === 0 || options.refuse) return { keymap, refusals, gathered, notes };
	notes.unshift(
		"Your keys left out, since something else takes them; castro keys says how to fix each:",
		...refusals.map(
			(refusal) => `  ${refusal.section} ${refusal.action}: ${keyId(refusal.key)}, ${takenBy(refusal.takenBy)}`,
		),
	);
	return { keymap: resolveKeymap(withoutRefused(yours, refusals), gathered.layers), refusals, gathered, notes };
}

/** The tools' layers, read from them, and what castro keys says about reading them. */
interface Gathered {
	layers: Layers;
	wezterm?: Wezterm;
	weztermDefaults: TakenKey[];
	herdrInstalled: boolean;
	notes: string[];
}

async function gather(runtime: KeysRuntime): Promise<Gathered> {
	const notes: string[] = [];
	const wezterm = findWezterm(runtime.env, runtime.paths.home);
	const weztermKeys = wezterm ? await weztermTakenKeys(wezterm, runtime.env) : undefined;
	notes.push(...(weztermKeys?.notes ?? []));
	const herdrInstalled = !!findExecutable(runtime.herdr.bin, runtime.herdr.env.PATH);
	let herdr: TakenKey[] = [];
	const herdrConfig = herdrConfigPath(runtime.env, runtime.paths.home);
	try {
		if (existsSync(herdrConfig)) herdr = herdrTakenKeys(readFileSync(herdrConfig, "utf8"));
		else if (herdrInstalled) herdr = herdrTakenKeys("");
	} catch (error) {
		notes.push(`herdr's configuration ${herdrConfig} is not TOML Castro can read: ${(error as Error).message}`);
	}
	let neovim: TakenKey[] = [];
	if (!runtime.neovim) notes.push("Castro's own Neovim is not installed, so the keys Neovim uses were not checked.");
	else {
		try {
			neovim = await neovimTakenKeys(runtime.neovim, runtime.env);
		} catch (error) {
			notes.push(
				`The keys Neovim uses were not checked, since Castro's Neovim could not list them: ${(error as Error).message}`,
			);
		}
	}
	return {
		layers: { macos: (runtime.macos ?? macosTakenKeys)(), terminal: weztermKeys?.taken ?? [], herdr, neovim },
		wezterm,
		weztermDefaults: (weztermKeys?.defaults ?? []).flatMap((shown) => {
			const key = fromWeztermKey(shown);
			return key ? [{ key, by: `WezTerm (${shown.key} ${shown.mods})` }] : [];
		}),
		herdrInstalled,
		notes,
	};
}

/** Your keymap without the keys that were refused. */
function withoutRefused(yours: YourKeymap, refusals: readonly Refusal[]): YourKeymap {
	const trimmed = Object.fromEntries(
		SECTIONS.map((section) => [
			section,
			new Map(
				[...yours[section]].map(([action, entry]): [string, YourEntry] => {
					const refused = refusals.filter((refusal) => refusal.section === section && refusal.action === action);
					const keys = entry.keys.filter((key) => !refused.some((refusal) => keyId(refusal.key) === keyId(key)));
					return [action, { ...entry, keys }];
				}),
			),
		]),
	);
	return trimmed as unknown as YourKeymap;
}

/** Holds Castro's keys lock while fn runs, so two writes never interleave. */
async function withKeysLock<T>(paths: KeysPaths, fn: () => Promise<T>): Promise<T> {
	mkdirSync(paths.dir, { recursive: true });
	const release = await lock(paths.dir, {
		lockfilePath: paths.lock,
		stale: 60_000,
		retries: { retries: 300, minTimeout: 100, maxTimeout: 200 },
	});
	try {
		return await fn();
	} finally {
		await release();
	}
}

/**
 * Writes the keymap into every tool. castro keys refuses a key of yours that something takes and writes nothing;
 * every other write, as an update's, leaves such keys out and says so.
 */
export async function writeKeys(runtime: KeysRuntime, options: { refuse: boolean }): Promise<KeysWrite> {
	const { paths } = runtime;
	return withKeysLock(paths, async () => {
		const plan = await planKeys(runtime, options);
		const { keymap, refusals, gathered } = plan;
		const summary = [...plan.notes];
		const details: string[] = [];
		if (options.refuse && refusals.length > 0) {
			return { refusals, written: false, changed: false, keymap, summary, details };
		}

		const editorChanged = writeFileAtomicallyIfChanged(paths.editor, editorKeyFile(keymap));
		const pi = writePiKeybindings(paths, keymap);
		const agentChanged = writeFileAtomicallyIfChanged(paths.agent, agentKeyFile(keymap));
		const weztermChanged =
			!!gathered.wezterm &&
			writeFileAtomicallyIfChanged(
				paths.wezterm,
				weztermLuaFile(weztermRemovals(keymap, gathered.layers.terminal), paths.wezterm),
			);
		const section = herdrSection(keymap);
		const sectionChanged = writeFileAtomicallyIfChanged(paths.herdrSection, section ?? "");
		updateKeysState(paths, (state) => ({ ...state, build: runtime.build }));
		details.push(
			`Wrote Castro's keys for Neovim${gathered.wezterm ? ", WezTerm" : ""} and pi into ${paths.dir} and ${paths.piKeybindings}.`,
		);
		if (pi.backup) summary.push(`pi's keybindings.json, which Castro did not write, is kept as ${pi.backup}.`);

		const state = readKeysState(paths);
		const wezterm = weztermPlace(runtime, gathered, keymap, state);
		const herdr = await herdrPlace(runtime, gathered, section, state);
		for (const place of [wezterm, herdr]) {
			(place.changed ? summary : details).push(...place.lines);
		}

		if (editorChanged) {
			const editors = await reloadEditorServers(paths.home);
			if (editors.reloaded > 0)
				details.push(`Reloaded the keys of ${count(editors.reloaded, "running editor server")}.`);
			for (const failure of editors.failed)
				summary.push(`An editor server keeps its keys until it next starts: ${failure}`);
		}
		details.push("Agents take their keys on /reload or their next start.");

		const leftOut = keymap.actions.flatMap((action) => action.leftOut.map((left) => ({ action, left })));
		if (leftOut.length > 0) {
			summary.push(
				"Left out of the starter keymap, since something else takes them:",
				...leftOut.map(({ action, left }) => `  ${describeLeftOut(action, left)}`),
			);
		}
		summary.push(...terminalLines(runtime, gathered, keymap, state));
		const changed =
			editorChanged ||
			pi.changed ||
			agentChanged ||
			weztermChanged ||
			sectionChanged ||
			wezterm.changed ||
			herdr.changed;
		return { refusals, written: true, changed, keymap, summary, details };
	});
}

function count(n: number, what: string): string {
	return `${n} ${what}${n === 1 ? "" : "s"}`;
}

/** Castro's line in your WezTerm configuration, if you agreed to it, and whether this added it. */
function weztermPlace(
	runtime: KeysRuntime,
	gathered: Gathered,
	keymap: Keymap,
	state: KeysState,
): { lines: string[]; changed: boolean } {
	const { wezterm } = gathered;
	if (!wezterm) return { lines: [], changed: false };
	const file = wezterm.configFile;
	if (state.places !== "agreed") {
		const keys = keymapKeys(keymap);
		const kept = keys.filter((key) => gathered.weztermDefaults.some((taken) => keyId(taken.key) === keyId(key)));
		const kitty = keys.find(needsKittyProtocol);
		const effects = [
			kept.length > 0 && `keeps its own ${kept.map(keyId).join(", ")}`,
			kitty && `passes keys such as ${keyId(kitty)} on only with enable_kitty_keyboard on`,
		].filter(Boolean);
		const so = effects.length > 0 ? `, so WezTerm ${effects.join(", and ")}` : "";
		return {
			lines: [`WezTerm: Castro's line is not in ${file}${so}; castro keys adds the line once you agree.`],
			changed: false,
		};
	}
	if (!existsSync(file)) {
		writeFileAtomically(file, MINIMAL_CONFIG);
		return {
			lines: [`WezTerm: created ${file} with Castro's line; WezTerm loads Castro's keys from it.`],
			changed: true,
		};
	}
	const config = readFileSync(file, "utf8");
	if (hasLine(config)) {
		return {
			lines: [`WezTerm: Castro's line is in ${file}, and WezTerm reloads Castro's keys on its own.`],
			changed: false,
		};
	}
	const placed = withLine(config);
	if (!("config" in placed)) {
		return {
			lines: [
				`WezTerm: Castro could not tell where your configuration ends in ${file}. Add this line ${placed.where}, and Castro finds it there:`,
				`  ${placed.line}`,
			],
			changed: false,
		};
	}
	const backup = backUp(runtime.paths, "wezterm", file, state);
	writeFileAtomically(file, placed.config);
	const kept = backup ? `, keeping a backup as ${backup}` : "";
	return {
		lines: [`WezTerm: added Castro's line to ${file}${kept}; WezTerm loads Castro's keys on its own.`],
		changed: true,
	};
}

/** Keeps a backup of a file of yours before Castro's first change to it; says where, if it made one now. */
function backUp(paths: KeysPaths, what: "wezterm" | "herdr", file: string, state: KeysState): string | undefined {
	if (state.backups[what] || !existsSync(file)) return undefined;
	const backup = freeBackupPath(file);
	copyFileSync(file, backup);
	updateKeysState(paths, (current) => ({ ...current, backups: { ...current.backups, [what]: backup } }));
	return backup;
}

/** Castro's section in herdr's configuration, if you agreed to it, and herdr reloading it. */
async function herdrPlace(
	runtime: KeysRuntime,
	gathered: Gathered,
	section: string | undefined,
	state: KeysState,
): Promise<{ lines: string[]; changed: boolean }> {
	const file = herdrConfigPath(runtime.env, runtime.paths.home);
	if (!gathered.herdrInstalled && !existsSync(file)) {
		return {
			lines: ["herdr is not installed, so the global shortcuts, which are herdr bindings, are not written."],
			changed: false,
		};
	}
	if (state.places !== "agreed") {
		return {
			lines: [`herdr: Castro's section is not in ${file}; castro keys adds it once you agree.`],
			changed: false,
		};
	}
	const placed = placeHerdrSection(runtime, file, section, state);
	if ("problem" in placed) return { lines: [`herdr: ${placed.problem}`], changed: false };
	if (!placed.changed) return { lines: [`herdr: Castro's section in ${file} is current.`], changed: false };
	const reloaded = await reloadHerdrServers(runtime.herdr);
	const lines = [
		`herdr: wrote Castro's section at the end of ${file}${placed.backup ? `, keeping a backup as ${placed.backup}` : ""}, and reloaded ${count(reloaded.reloaded, "running herdr server")}.`,
		...reloaded.failed.map((failure) => `herdr could not reload its configuration in ${failure}`),
	];
	return { lines, changed: true };
}

function placeHerdrSection(
	runtime: KeysRuntime,
	file: string,
	section: string | undefined,
	state: KeysState,
): { changed: boolean; backup?: string } | { problem: string } {
	const config = existsSync(file) ? readFileSync(file, "utf8") : "";
	if (currentSection(config) === section) return { changed: false };
	let next: string;
	try {
		next = withSection(config, section);
	} catch (error) {
		return { problem: `${file} cannot take Castro's section as TOML: ${(error as Error).message}` };
	}
	const backup = backUp(runtime.paths, "herdr", file, state);
	writeFileAtomically(file, next);
	return { changed: true, backup };
}

/** What castro keys says about the terminal it runs in, when it is one Castro cannot configure yet. */
function terminalLines(runtime: KeysRuntime, gathered: Gathered, keymap: Keymap, state: KeysState): string[] {
	const terminal = currentTerminal(runtime.env);
	if (terminal.kind !== "other") return [];
	const { optionAsAlt, kittyProtocol } = keysNeeding(keymapKeys(keymap));
	const needs = [
		optionAsAlt.length > 0 && "keys with Option arrive only if it passes Option on as Alt",
		kittyProtocol.length > 0 && `these only with its Kitty keyboard protocol on: ${kittyProtocol.join(", ")}`,
	].filter(Boolean);
	const where = gathered.wezterm && state.places === "agreed" ? ", where they all arrive" : "";
	return [
		`${terminal.name} is not a terminal Castro can configure yet${needs.length > 0 ? `, so ${needs.join(", and ")}` : ""}. Castro configures WezTerm${where}.`,
	];
}

/** What took a key, as castro keys names it. */
export function describeTaker(taker: Taker): string {
	switch (taker.layer) {
		case "pi":
			return `pi's ${taker.action}`;
		case "keymap":
			return `${taker.yours ? "your" : "the starter keymap's"} ${taker.section} ${taker.action}`;
		default:
			return taker.by;
	}
}

function takenBy(takers: readonly Taker[]): string {
	return `taken by ${takers.map(describeTaker).join(" and ")}`;
}

function describeLeftOut(action: KeymapAction, left: LeftOutKey): string {
	return `${action.section} ${action.name}: ${keyId(left.key)}, ${takenBy(left.takenBy)}`;
}

/** How to free a key of yours from what takes it; nothing for what nothing frees, such as macOS's app switcher. */
export function fixFor(taker: Taker): string | undefined {
	switch (taker.layer) {
		case "neovim":
			return "add over-vim = true to the entry to take it from Neovim";
		case "pi":
			return `give pi's ${taker.action} other keys under [agent], or none`;
		case "keymap":
			return taker.yours ? `give your ${taker.section} ${taker.action} another key` : undefined;
		default:
			return taker.fix;
	}
}

/**
 * Takes Castro's line out of your WezTerm configuration and its section out of herdr's, and remembers that you said
 * no. Castro's own Neovim and pi keys stay, since unbinding a key is your keymap file's job.
 */
export async function removePlaces(runtime: KeysRuntime): Promise<string[]> {
	const { paths } = runtime;
	return withKeysLock(paths, async () => {
		updateKeysState(paths, (state) => ({ ...state, places: "declined" }));
		const lines: string[] = [];
		const wezterm = findWezterm(runtime.env, paths.home);
		if (wezterm && existsSync(wezterm.configFile)) {
			const config = readFileSync(wezterm.configFile, "utf8");
			if (hasLine(config)) {
				writeFileAtomically(wezterm.configFile, withoutLine(config));
				lines.push(`WezTerm: took Castro's line out of ${wezterm.configFile}.`);
			}
		}
		const herdr = herdrConfigPath(runtime.env, paths.home);
		if (existsSync(herdr)) {
			const config = readFileSync(herdr, "utf8");
			if (currentSection(config) !== undefined) {
				writeFileAtomically(herdr, withSection(config, undefined));
				const reloaded = await reloadHerdrServers(runtime.herdr);
				lines.push(
					`herdr: took Castro's section out of ${herdr}, and reloaded ${count(reloaded.reloaded, "running herdr server")}.`,
				);
			}
		}
		if (lines.length === 0) lines.push("Neither WezTerm's nor herdr's configuration has anything of Castro's.");
		lines.push(
			"Castro's own keys for Neovim and pi stay; castro keys asks again before adding Castro's line and section.",
		);
		return lines;
	});
}

/**
 * The check of Castro's section in herdr's configuration, which castro doctor makes, and Castro makes when herdr
 * starts and after an agent starts: herdr config reset-keys removes it, and a rollback can leave it out of date. Since
 * you agreed to it, a missing or stale section is written again; keys another version wrote are written again whole.
 */
export async function checkHerdrKeys(runtime: KeysRuntime): Promise<Finding> {
	const { paths } = runtime;
	const otherVersion = currentIsAnother(runtime);
	if (otherVersion) return otherVersion;
	const state = readKeysState(paths);
	if (state.places !== "agreed") {
		return {
			ok: true,
			fixed: false,
			message: "Castro has no section in herdr's configuration, since you have not agreed to one; castro keys adds it.",
		};
	}
	const own = [paths.editor, paths.herdrSection, paths.piKeybindings];
	if (state.build !== runtime.build || own.some((file) => !existsSync(file))) {
		const written = await writeKeys(runtime, { refuse: false });
		const by = state.build && state.build !== runtime.build ? ` by Castro ${state.build}` : "";
		return {
			ok: true,
			fixed: true,
			message:
				`Castro's keys were written${by}, not by Castro ${runtime.build}, or are missing; wrote them again. ${written.summary.join(" ")}`.trim(),
		};
	}
	return withKeysLock(paths, async () => {
		const file = herdrConfigPath(runtime.env, paths.home);
		if (!existsSync(file) && !findExecutable(runtime.herdr.bin, runtime.herdr.env.PATH)) {
			return { ok: true, fixed: false, message: "herdr is not installed, so Castro has no section to keep there." };
		}
		const expected = readFileSync(paths.herdrSection, "utf8") || undefined;
		const config = existsSync(file) ? readFileSync(file, "utf8") : "";
		if (currentSection(config) === expected) {
			return { ok: true, fixed: false, message: `Castro's section in ${file} is current.` };
		}
		const placed = placeHerdrSection(runtime, file, expected, readKeysState(paths));
		if ("problem" in placed) return { ok: false, fixed: false, message: placed.problem };
		const reloaded = await reloadHerdrServers(runtime.herdr);
		return {
			ok: true,
			fixed: true,
			message: `Castro's section in ${file} was missing or out of date, as after herdr config reset-keys; wrote it again and reloaded ${count(reloaded.reloaded, "running herdr server")}. castro keys --remove drops it for good.`,
		};
	});
}

/** That another version is current, which keeps its own keys, when this one is not. */
function currentIsAnother(runtime: KeysRuntime): Finding | undefined {
	// An agent or a herdr plugin of an earlier version can outlive an update, and must not write its keys over it.
	const current = readCurrent(installLayout(runtime.paths.home));
	if (!current || current === runtime.build) return undefined;
	return { ok: true, fixed: false, message: `Castro ${current}, the current version, keeps its own keys.` };
}

/**
 * castro doctor's check of Castro's own key files against the keymap, as your keymap file and the tools' own keys are
 * now, which writes them again if they differ, and names the keys left out.
 */
export async function checkKeymap(runtime: KeysRuntime): Promise<Finding> {
	const otherVersion = currentIsAnother(runtime);
	if (otherVersion) return otherVersion;
	const written = await writeKeys(runtime, { refuse: false });
	const found = written.changed
		? "Castro's keys did not match the keymap, so they were written again."
		: "Castro's keys match the keymap.";
	return { ok: true, fixed: written.changed, message: [found, ...written.summary].join("\n") };
}
