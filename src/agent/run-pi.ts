import { main } from "@earendil-works/pi-coding-agent";
import { rewritePiHelp } from "../cli/help.ts";
import { recordRunningVersion } from "../setup/running.ts";
import { castroExtension } from "./castro-extension.ts";
import { useCastrosNpm } from "./castro-npm.ts";

/** Runs pi's own command line, which calls itself castro through the piConfig in its package.json. */
export async function runPi(args: string[]): Promise<void> {
	recordRunningVersion();
	useCastrosNpm();
	if (args.includes("--help") || args.includes("-h")) rewritePiHelp();
	// Built in, so left out of pi's list of loaded extensions.
	await main(args, { extensionFactories: [{ name: "castro", factory: castroExtension, hidden: true }] });
}
