// castro doctor: checks every place Castro reaches into another tool or keeps state that can drift, says what it
// found, and fixes it (the spec's "Processes"). Every check Castro makes on its own, such as the plugin check after an
// agent starts, is one of these, so the two never disagree.
import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { linkSearchTools, thisVersionSearchTools } from "../agent/search-tools.ts";
import { checkHerdrPlugin, type Finding, herdrCli } from "../herdr/plugin.ts";
import { sessionIndexFile } from "../history/session-index.ts";
import { thisKeysRuntime } from "../keymap/runtime.ts";
import { checkHerdrKeys, checkKeymap } from "../keymap/write.ts";
import { log } from "../log.ts";
import { readSettings } from "../settings.ts";
import { castroAgentDir } from "../setup/agent-dir.ts";
import { installLayout } from "../setup/install-layout.ts";

const USAGE = `Usage: castro doctor
Checks where Castro reaches into other tools or keeps state that can drift, says what it found, and fixes it:
  - herdr's plugin, registered from the current version of Castro
  - Castro's section in herdr's configuration, once you agreed to it, which herdr config reset-keys removes
  - Castro's key files, against the keymap and the keys each tool takes, naming the keys left out
  - pi's ripgrep and fd, linked to Castro's own, which it installs if they are missing
  - the space the session files and the history index take, and how long they are kept`;

/** Each check, by what it looks at. */
const CHECKS: readonly [string, () => Promise<Finding>][] = [
	["herdr plugin", () => checkHerdrPlugin(installLayout(), herdrCli())],
	["herdr keys", () => checkHerdrKeys(thisKeysRuntime())],
	["keymap", () => checkKeymap(thisKeysRuntime())],
	["agent search tools", checkSearchTools],
	["session history", checkSessionHistory],
];

async function checkSearchTools(): Promise<Finding> {
	const target = thisVersionSearchTools({ install: true, log: (line) => console.log(line) });
	if (!target) return { ok: true, fixed: false, message: "another version is current, which links its own" };
	return linkSearchTools(target);
}

/** A size in bytes as people read it. */
function sizeText(bytes: number): string {
	const units = ["bytes", "KB", "MB", "GB"];
	let size = bytes;
	let unit = 0;
	while (size >= 1024 && unit < units.length - 1) {
		size /= 1024;
		unit++;
	}
	return unit === 0 ? `${size} ${units[0]}` : `${size.toFixed(1)} ${units[unit]}`;
}

/** How many session files a folder of them holds, and their size. */
function sessionFilesSize(dir: string): { files: number; bytes: number } {
	const found = { files: 0, bytes: 0 };
	let folders: string[];
	try {
		folders = readdirSync(dir);
	} catch {
		return found;
	}
	for (const folder of folders) {
		let names: string[];
		try {
			names = readdirSync(join(dir, folder));
		} catch {
			continue;
		}
		for (const name of names) {
			if (!name.endsWith(".jsonl")) continue;
			try {
				found.bytes += statSync(join(dir, folder, name)).size;
				found.files++;
			} catch {}
		}
	}
	return found;
}

/** The space session history takes, which only grows unless you set how long session files are kept. */
async function checkSessionHistory(): Promise<Finding> {
	const home = homedir();
	const sessions = sessionFilesSize(join(castroAgentDir(home), "sessions"));
	const index = ["", "-wal", "-shm"].reduce((sum, suffix) => {
		try {
			return sum + statSync(`${sessionIndexFile(home)}${suffix}`).size;
		} catch {
			return sum;
		}
	}, 0);
	const { indexMonths, deleteSessionsAfterMonths } = readSettings(home).settings.history;
	const kept =
		deleteSessionsAfterMonths === undefined
			? "Castro never deletes them, as history.delete-sessions-after-months in ~/.castro/config.toml is unset"
			: `Castro deletes those inactive for ${deleteSessionsAfterMonths} months`;
	return {
		ok: true,
		fixed: false,
		message: `${sessions.files} session ${sessions.files === 1 ? "file takes" : "files take"} ${sizeText(sessions.bytes)}, and the history index ${sizeText(index)}, keeping ${indexMonths} months of them; ${kept}`,
	};
}

export async function runDoctor(args: string[]): Promise<void> {
	if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
		console.log(USAGE);
		return;
	}
	if (args.length > 0) {
		console.error(USAGE);
		process.exitCode = 2;
		return;
	}
	for (const [name, check] of CHECKS) {
		const finding = await check().catch(
			(error: Error): Finding => ({ ok: false, fixed: false, message: `the check failed: ${error.message}` }),
		);
		log("doctor", `${name}: ${finding.message}`);
		console.log(`${finding.ok ? (finding.fixed ? "fixed" : "ok") : "failed"}  ${name}: ${finding.message}`);
		if (!finding.ok) process.exitCode = 1;
	}
}
