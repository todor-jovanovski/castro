import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { main, SettingsManager } from "@earendil-works/pi-coding-agent";
import { rewritePiHelp } from "../cli/help.ts";
import { recordRunningVersion } from "../setup/running.ts";
import { castroExtension } from "./castro-extension.ts";

/** Runs pi's own command line, which calls itself castro through the piConfig in its package.json. */
export async function runPi(args: string[]): Promise<void> {
	recordRunningVersion();
	useCastrosNpm();
	if (args.includes("--help") || args.includes("-h")) rewritePiHelp();
	// Built in, so left out of pi's list of loaded extensions.
	await main(args, { extensionFactories: [{ name: "castro", factory: castroExtension, hidden: true }] });
}

/**
 * pi installs packages with `npm` from the PATH unless its npmCommand setting names another. An installed version of
 * Castro gives it its own bin/npm instead, which runs on the Node Castro runs on (ADR-0016), so packages with compiled
 * parts are built for the Node that loads them, whatever Node your PATH has. A command you set yourself still wins.
 */
function useCastrosNpm(): void {
	const script = process.argv[1];
	if (!script) return;
	const npm = join(dirname(script), "npm");
	if (!existsSync(join(dirname(script), "..", "node", "bin", "node")) || !existsSync(npm)) return;
	const configured = SettingsManager.prototype.getNpmCommand;
	SettingsManager.prototype.getNpmCommand = function (this: SettingsManager) {
		return configured.call(this) ?? [npm];
	};
}
