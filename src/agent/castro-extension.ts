import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { herdrReporting } from "../herdr/agent-reporting.ts";
import { checkHerdrPlugin, herdrCli } from "../herdr/plugin.ts";
import { thisKeysRuntime } from "../keymap/runtime.ts";
import { checkHerdrKeys } from "../keymap/write.ts";
import { log } from "../log.ts";
import { installLayout } from "../setup/install-layout.ts";
import { callersEnvironment } from "./environment.ts";

/** Castro's code inside pi, written as an ordinary pi extension (ADR-0014). */
export function castroExtension(pi: ExtensionAPI): void {
	herdrReporting(pi);
	checkOnce(pi);
}

let checked = false;

/**
 * After the first agent session starts, makes castro doctor's checks of where Castro reaches into herdr in the
 * background: that herdr has the plugin registered from the current version, linking it again if not, as after herdr
 * is installed after Castro, and that Castro's section in herdr's configuration is there and current.
 */
function checkOnce(pi: ExtensionAPI): void {
	pi.on("session_start", () => {
		if (checked) return;
		checked = true;
		const env = callersEnvironment(process.env);
		const checks: [string, () => Promise<{ ok: boolean; fixed: boolean; message: string }>][] = [
			["herdr", () => checkHerdrPlugin(installLayout(), herdrCli(env))],
			["keys", () => checkHerdrKeys(thisKeysRuntime(env))],
		];
		for (const [component, check] of checks) {
			check()
				.then((finding) => {
					if (finding.fixed || !finding.ok) log(component, finding.message);
				})
				.catch((error: Error) => log(component, `checking from the agent failed: ${error.message}`));
		}
	});
}
