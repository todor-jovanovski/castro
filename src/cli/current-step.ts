// castro __current: what castro update, castro update --from and castro rollback run with the version that becomes
// current, so it writes what changes with the version: its own starter keymap, the links that give pi its ripgrep and
// fd, and your pi packages installed for its Node (ADR-0022). It never asks and never refuses: your keys that are taken
// are left out and named, and WezTerm's and herdr's configuration are changed only as you agreed. Installers of
// versions from before it run it as castro __keys installed. Not meant for people.
import { useCastrosNpm } from "../agent/castro-npm.ts";
import { useCastrosPackageFolders } from "../agent/castro-package-folders.ts";
import { installYourPackages } from "../agent/castro-package-installs.ts";
import { pointPackagesAtCastro } from "../agent/package-environment.ts";
import { linkSearchTools, thisVersionSearchTools } from "../agent/search-tools.ts";
import { thisKeysRuntime } from "../keymap/runtime.ts";
import { writeKeys } from "../keymap/write.ts";
import { log } from "../log.ts";
import { CURRENT_STEP_COMMAND, KEYS_STEP_COMMAND } from "./route.ts";

export async function runCurrentStep(args: readonly string[]): Promise<void> {
	const [command, ...rest] = args;
	const expected = command === KEYS_STEP_COMMAND ? ["installed"] : [];
	if (rest.join(" ") !== expected.join(" ")) {
		console.error(`castro ${CURRENT_STEP_COMMAND}: unexpected arguments ${args.join(" ")}`);
		process.exitCode = 2;
		return;
	}
	try {
		const written = await writeKeys(thisKeysRuntime(), { refuse: false });
		log("keys", `wrote this version's keys: ${[...written.details, ...written.summary].join(" ")}`);
		for (const line of written.summary) console.log(line);
	} catch (error) {
		log("keys", `writing this version's keys failed: ${(error as Error).message}`);
		console.error(`Writing this version's keys failed: ${(error as Error).message}`);
		process.exitCode = 1;
	}
	try {
		const target = thisVersionSearchTools({ install: true, log: (line) => console.log(line) });
		if (target) {
			const finding = await linkSearchTools(target);
			log("agent", finding.message);
			if (!finding.ok) throw new Error(finding.message);
		}
	} catch (error) {
		log("agent", `linking pi's ripgrep and fd failed: ${(error as Error).message}`);
		console.error(`Linking pi's ripgrep and fd failed: ${(error as Error).message}`);
		process.exitCode = 1;
	}
	try {
		// As an agent installs them: on this version's npm, into its Node's package folders, with scripts that find
		// Castro's folder.
		useCastrosNpm();
		useCastrosPackageFolders();
		pointPackagesAtCastro();
		await installYourPackages((line) => {
			log("update", line);
			console.log(line);
		});
	} catch (error) {
		log("update", `installing your pi packages failed: ${(error as Error).message}`);
		console.error(`Installing your pi packages failed: ${(error as Error).message}`);
		process.exitCode = 1;
	}
}
