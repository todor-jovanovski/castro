import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { SettingsManager } from "@earendil-works/pi-coding-agent";

/**
 * pi installs packages with `npm` from the PATH unless its npmCommand setting names another. An installed version of
 * Castro gives it its own bin/npm instead, which runs on the Node Castro runs on (ADR-0016), so packages with compiled
 * parts are built for the Node that loads them, whatever Node your PATH has. A command you set yourself still wins.
 */
let wrapped = false;

export function useCastrosNpm(): void {
	const script = process.argv[1];
	if (!script || wrapped) return;
	const npm = join(dirname(script), "npm");
	if (!existsSync(join(dirname(script), "..", "node", "bin", "node")) || !existsSync(npm)) return;
	wrapped = true;
	const configured = SettingsManager.prototype.getNpmCommand;
	SettingsManager.prototype.getNpmCommand = function (this: SettingsManager) {
		return configured.call(this) ?? [npm];
	};
}
