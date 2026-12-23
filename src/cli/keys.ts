// castro keys: writes the keymap, the starter keymap with your keymap file's changes over it, into WezTerm, herdr,
// Neovim and pi (the spec's "Keybindings"). It refuses a key of yours that is taken in another layer, writing nothing,
// and asks before adding Castro's line to WezTerm's configuration and its section to herdr's.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { styleText } from "node:util";
import { callersEnvironment, prepareForPi } from "../agent/environment.ts";
import { castermPlace } from "../casterm/api.ts";
import { herdrConfigPath } from "../keymap/herdr.ts";
import { KEYMAP_FILE_TEMPLATE, KeymapFileError } from "../keymap/keymap-file.ts";
import { keyId } from "../keymap/keys.ts";
import { type KeysPaths, readKeysState, updateKeysState } from "../keymap/places.ts";
import type { KeymapAction, Refusal } from "../keymap/resolve.ts";
import { thisKeysRuntime } from "../keymap/runtime.ts";
import { SECTIONS, type Section } from "../keymap/starter.ts";
import { findWezterm } from "../keymap/wezterm.ts";
import {
	describeTaker,
	fixFor,
	type KeysPlan,
	type KeysRuntime,
	planKeys,
	removePlaces,
	writeKeys,
} from "../keymap/write.ts";
import { log } from "../log.ts";
import { findExecutable } from "../processes.ts";

const bold = (text: string) => styleText("bold", text, { stream: process.stdout });

export const KEYS_HELP = () => `${bold("Usage:")}
  castro keys [--list|--remove|--yes]

Write Castro's keymap, the starter keymap with your changes in ~/.castro/keymap.toml, into WezTerm, herdr, Neovim
and pi. Castro's own key files are written whole; WezTerm's and herdr's configuration get one marked place each,
once you agree. A key of yours that another layer takes makes castro keys refuse and write nothing.

${bold("Options:")}
  --list     Show the whole keymap by section, each action with its keys, and write nothing
  --remove   Take Castro's line out of WezTerm's configuration and its section out of herdr's
  --yes      Add them without asking
`;

export async function runKeys(args: readonly string[]): Promise<void> {
	if (args.includes("--help") || args.includes("-h")) {
		process.stdout.write(KEYS_HELP());
		return;
	}
	const known = new Set(["--list", "--remove", "--yes"]);
	const unknown = args.filter((arg) => !known.has(arg));
	if (unknown.length > 0 || args.length > 1) {
		console.error(`castro keys: unexpected ${unknown.join(" ") || args.join(" ")}; see castro keys --help`);
		process.exitCode = 1;
		return;
	}
	const runtime = thisKeysRuntime();
	try {
		if (args[0] === "--list") return printKeymap(await planKeys(runtime, { refuse: true }), runtime.paths);
		if (args[0] === "--remove") {
			const lines = await removePlaces(runtime);
			log("keys", `castro keys --remove: ${lines.join(" ")}`);
			for (const line of lines) console.log(line);
			return;
		}
		await write(runtime, args[0] === "--yes");
	} catch (error) {
		const message = (error as Error).message;
		if (!(error instanceof KeymapFileError)) log("keys", `castro keys ${args.join(" ")} failed: ${message}`);
		console.error(error instanceof KeymapFileError ? message : `castro keys: ${message}`);
		process.exitCode = 1;
	}
}

async function write(runtime: KeysRuntime, yes: boolean): Promise<void> {
	const { paths } = runtime;
	if (!existsSync(paths.keymapFile)) {
		mkdirSync(dirname(paths.keymapFile), { recursive: true });
		writeFileSync(paths.keymapFile, KEYMAP_FILE_TEMPLATE);
		console.log(`Created ${paths.keymapFile} for your changes to the starter keymap; it changes nothing yet.`);
	}
	const plan = await planKeys(runtime, { refuse: true });
	if (plan.refusals.length > 0) return refuse(plan.refusals, paths);
	await decidePlaces(runtime, yes);
	const written = await writeKeys(runtime, { refuse: true });
	if (written.refusals.length > 0) return refuse(written.refusals, paths);
	const lines = [...written.details, ...written.summary];
	log("keys", `castro keys: ${lines.join(" ")}`);
	for (const line of lines) console.log(line);
}

/** Whether Castro may add its line to WezTerm's configuration and its section to herdr's, asking if it can. */
async function decidePlaces(runtime: KeysRuntime, yes: boolean): Promise<void> {
	if (readKeysState(runtime.paths).places === "agreed") return;
	const question = placesQuestion(runtime);
	if (!question) return;
	if (!yes && (!process.stdin.isTTY || !process.stdout.isTTY)) {
		console.log(
			"Without a terminal to ask in, castro keys writes only Castro's own files; castro keys --yes adds the rest.",
		);
		return;
	}
	const agreed = yes || (await askPlaces(runtime, question, "No; castro keys asks again"));
	updateKeysState(runtime.paths, (state) => ({ ...state, places: agreed ? "agreed" : "declined" }));
}

async function askPlaces(runtime: KeysRuntime, question: string, no: string): Promise<boolean> {
	prepareForPi();
	const { ask, useCastroTheme } = await import("../setup/import/terminal-ui.ts");
	useCastroTheme(dirname(runtime.paths.piKeybindings));
	const answer = await ask(question, [
		{ value: "yes", label: "Yes, add them" },
		{ value: "no", label: no },
	]);
	log("keys", `asked to add Castro's places in WezTerm's and herdr's configuration: ${answer ?? "dismissed"}`);
	return answer === "yes";
}

/**
 * The question about Castro's places in WezTerm's and herdr's configuration, naming the files, or none when neither
 * WezTerm nor herdr is installed.
 */
function placesQuestion(runtime: KeysRuntime): string | undefined {
	const wezterm = findWezterm(runtime.env, runtime.paths.home);
	const herdr = herdrConfigPath(runtime.env, runtime.paths.home);
	const herdrInstalled = !!findExecutable(runtime.herdr.bin, runtime.herdr.env.PATH) || existsSync(herdr);
	const places = [
		wezterm && `a line in ${wezterm.configFile} that turns on Castro's keys`,
		herdrInstalled && `a section at the end of ${herdr} with its global shortcuts`,
	].filter((place): place is string => !!place);
	if (places.length === 0) return undefined;
	const them = places.length === 1 ? "it" : "them";
	return `Castro's keys need ${places.join(", and ")}. Castro keeps ${them} current and backs each file up first; castro keys --remove takes ${them} out again. Add ${them}?`;
}

/**
 * The question at the first interactive agent start, asked once, before its session, as the import offer is: whether
 * Castro may add its places, which it then writes with the keymap.
 */
export async function offerPlaces(): Promise<void> {
	// Casterm has keys of its own, so an agent there needs nothing in another terminal's.
	if (castermPlace()) return;
	try {
		const runtime = thisKeysRuntime(callersEnvironment(process.env));
		const question = placesQuestion(runtime);
		if (!question) return;
		const agreed = await askPlaces(runtime, question, "No; castro keys asks again");
		updateKeysState(runtime.paths, (state) => ({ ...state, places: agreed ? "agreed" : "declined" }));
		if (!agreed) return;
		const written = await writeKeys(runtime, { refuse: false });
		log("keys", `wrote the keys once you agreed: ${[...written.details, ...written.summary].join(" ")}`);
		for (const line of written.summary) console.log(line);
	} catch (error) {
		// The agent starts whatever happens here; castro keys tries again, and says more.
		log("keys", `the question about Castro's places failed: ${(error as Error).message}`);
		console.error(`Castro's keys could not be written (${(error as Error).message}); castro keys tries again.`);
	}
}

function refuse(refusals: readonly Refusal[], paths: KeysPaths): void {
	process.exitCode = 1;
	console.error(`castro keys wrote nothing, since these keys in ${paths.keymapFile} are taken:`);
	for (const refusal of refusals) {
		const takers = refusal.takenBy.map(describeTaker).join(" and ");
		const fixes = [...new Set(refusal.takenBy.flatMap((taker) => fixFor(taker) ?? []))];
		console.error(`  [${refusal.section}] ${refusal.action}: ${keyId(refusal.key)} is taken by ${takers}.`);
		console.error(
			fixes.length === refusal.takenBy.length
				? `    To keep it, ${fixes.join(", and ")}; or choose another key.`
				: "    Choose another key.",
		);
	}
}

const SECTION_TITLES: Record<Section, string> = {
	global: "Global shortcuts, which work in any pane",
	editor: "Editor shortcuts, in every Neovim mode",
	agent: "Agent shortcuts: pi's own actions, by their names",
};

function printKeymap(plan: KeysPlan, paths: KeysPaths): void {
	for (const section of SECTIONS) {
		const actions = plan.keymap.actions.filter((action) => action.section === section);
		console.log(bold(SECTION_TITLES[section]));
		const width = Math.max(...actions.map((action) => action.name.length)) + 2;
		for (const action of actions) {
			const refused = plan.refusals.filter((refusal) => refusal.section === section && refusal.action === action.name);
			console.log(`  ${action.name.padEnd(width)}${keysOf(action).padEnd(32)} ${action.description}`);
			for (const left of action.leftOut) {
				const takers = left.takenBy.map(describeTaker).join(" and ");
				console.log(`  ${"".padEnd(width)}left out: ${keyId(left.key)}, taken by ${takers}`);
			}
			for (const refusal of refused) {
				const takers = refusal.takenBy.map(describeTaker).join(" and ");
				console.log(`  ${"".padEnd(width)}refused: ${keyId(refusal.key)}, taken by ${takers}`);
			}
		}
		console.log();
	}
	console.log(`Keys marked yours come from ${paths.keymapFile}; the rest are the starter keymap's, or pi's own.`);
	for (const note of plan.notes) console.log(note);
}

function keysOf(action: KeymapAction): string {
	if (action.keys.length === 0) return action.yours ? "none (yours)" : "none";
	const owner = action.yours ? " (yours)" : action.pi ? " (pi's)" : "";
	const overVim = action.overVim ? ", over Vim" : "";
	return `${action.keys.map((bound) => keyId(bound.key)).join(", ")}${owner}${overVim}`;
}
