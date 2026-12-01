// castro doctor: checks every place Castro reaches into another tool or keeps state that can drift, says what it
// found, and fixes it (the spec's "Processes"). Every check Castro makes on its own, such as the plugin check after an
// agent starts, is one of these, so the two never disagree.
import { linkSearchTools, thisVersionSearchTools } from "../agent/search-tools.ts";
import { checkHerdrPlugin, type Finding, herdrCli } from "../herdr/plugin.ts";
import { thisKeysRuntime } from "../keymap/runtime.ts";
import { checkHerdrKeys, checkKeymap } from "../keymap/write.ts";
import { log } from "../log.ts";
import { installLayout } from "../setup/install-layout.ts";

const USAGE = `Usage: castro doctor
Checks where Castro reaches into other tools or keeps state that can drift, says what it found, and fixes it:
  - herdr's plugin, registered from the current version of Castro
  - Castro's section in herdr's configuration, once you agreed to it, which herdr config reset-keys removes
  - Castro's key files, against the keymap and the keys each tool takes, naming the keys left out
  - pi's ripgrep and fd, linked to Castro's own, which it installs if they are missing`;

/** Each check, by what it looks at. */
const CHECKS: readonly [string, () => Promise<Finding>][] = [
	["herdr plugin", () => checkHerdrPlugin(installLayout(), herdrCli())],
	["herdr keys", () => checkHerdrKeys(thisKeysRuntime())],
	["keymap", () => checkKeymap(thisKeysRuntime())],
	["agent search tools", checkSearchTools],
];

async function checkSearchTools(): Promise<Finding> {
	const target = thisVersionSearchTools({ install: true, log: (line) => console.log(line) });
	if (!target) return { ok: true, fixed: false, message: "another version is current, which links its own" };
	return linkSearchTools(target);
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
