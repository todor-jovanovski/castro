import { main } from "@earendil-works/pi-coding-agent";
import { rewritePiHelp } from "../cli/help.ts";
import { castroExtension } from "./castro-extension.ts";
import { useCastrosNpm } from "./castro-npm.ts";
import { useCastrosPackageFolders } from "./castro-package-folders.ts";
import { watchPackageInstalls } from "./castro-package-installs.ts";
import { commandsInCallersEnvironment, pointPackagesAtCastro } from "./package-environment.ts";

/** Runs pi's own command line, which calls itself castro through the piConfig in its package.json. */
export async function runPi(args: string[]): Promise<void> {
	useCastrosNpm();
	useCastrosPackageFolders();
	watchPackageInstalls();
	pointPackagesAtCastro();
	if (args.includes("--help") || args.includes("-h")) rewritePiHelp();
	// Built in, so left out of pi's list of loaded extensions.
	await main(args, {
		extensionFactories: [
			{ name: "castro", factory: castroExtension, hidden: true },
			{ name: "castro-commands", factory: commandsInCallersEnvironment, hidden: true, replaceable: true },
		],
	});
}
