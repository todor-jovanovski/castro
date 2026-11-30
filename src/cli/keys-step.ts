// castro __keys installed: what castro update, castro update --from and castro rollback run with the version that
// becomes current, so its own starter keymap is written, since the starter keymap changes with the version. It never
// asks and never refuses: your keys that are taken are left out and named, and WezTerm's and herdr's configuration are
// changed only as you agreed. Not meant for people.

import { thisKeysRuntime } from "../keymap/runtime.ts";
import { writeKeys } from "../keymap/write.ts";
import { log } from "../log.ts";
import { KEYS_STEP_COMMAND } from "./route.ts";

export async function runKeysStep(args: readonly string[]): Promise<void> {
	const [step] = args;
	try {
		if (step !== "installed") throw new Error(`castro ${KEYS_STEP_COMMAND}: no step ${step ?? ""}`);
		const written = await writeKeys(thisKeysRuntime(), { refuse: false });
		log("keys", `wrote this version's keys: ${[...written.details, ...written.summary].join(" ")}`);
		for (const line of written.summary) console.log(line);
	} catch (error) {
		log("keys", `castro ${KEYS_STEP_COMMAND} ${step ?? ""} failed: ${(error as Error).message}`);
		console.error((error as Error).message);
		process.exitCode = 1;
	}
}
