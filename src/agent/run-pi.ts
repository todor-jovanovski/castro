import { main } from "@earendil-works/pi-coding-agent";
import { rewritePiHelp } from "../cli/help.ts";
import { readSettings } from "../settings.ts";
import { standStill } from "../tui/motion.ts";
import { accountsExtension } from "./accounts/accounts-extension.ts";
import { castroExtension } from "./castro-extension.ts";
import { useCastrosNpm } from "./castro-npm.ts";
import { useCastrosPackageFolders } from "./castro-package-folders.ts";
import { watchPackageInstalls } from "./castro-package-installs.ts";
import { installLook } from "./look/look.ts";
import { commandsInCallersEnvironment, pointPackagesAtCastro } from "./package-environment.ts";
import { rememberPiArgs } from "./restart.ts";

/** Runs pi's own command line, which calls itself castro through the piConfig in its package.json. */
export async function runPi(args: string[]): Promise<void> {
	rememberPiArgs(args);
	useCastrosNpm();
	useCastrosPackageFolders();
	watchPackageInstalls();
	pointPackagesAtCastro();
	if (args.includes("--help") || args.includes("-h")) rewritePiHelp();
	if (!readSettings().settings.look.motion) standStill();
	installLook();
	// Built in, so left out of pi's list of loaded extensions. The accounts come first, so the session is on an account
	// its folder lists before the rest of Castro reads its model.
	await main(args, {
		extensionFactories: [
			{ name: "castro-accounts", factory: accountsExtension, hidden: true },
			{ name: "castro", factory: castroExtension, hidden: true },
			{ name: "castro-commands", factory: commandsInCallersEnvironment, hidden: true, replaceable: true },
		],
	});
}
