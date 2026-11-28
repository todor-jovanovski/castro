// castro doctor: checks every place Castro reaches into another tool or keeps state that can drift, says what it
// found, and fixes it (the spec's "Processes"). Every check Castro makes on its own, such as the plugin check after an
// agent starts, is one of these, so the two never disagree.
import { checkHerdrPlugin, type Finding, herdrCli } from "../herdr/plugin.ts";
import { log } from "../log.ts";
import { installLayout } from "../setup/install-layout.ts";

const USAGE = `Usage: castro doctor
Checks where Castro reaches into other tools or keeps state that can drift, says what it found, and fixes it:
  - herdr's plugin, registered from the current version of Castro`;

/** Each check, by what it looks at. */
const CHECKS: readonly [string, () => Promise<Finding>][] = [
	["herdr plugin", () => checkHerdrPlugin(installLayout(), herdrCli())],
];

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
		const finding = await check();
		log("doctor", `${name}: ${finding.message}`);
		console.log(`${finding.ok ? (finding.fixed ? "fixed" : "ok") : "failed"}  ${name}: ${finding.message}`);
		if (!finding.ok) process.exitCode = 1;
	}
}
