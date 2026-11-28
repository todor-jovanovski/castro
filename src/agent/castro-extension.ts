import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { herdrReporting } from "../herdr/agent-reporting.ts";
import { checkHerdrPlugin, herdrCli } from "../herdr/plugin.ts";
import { log } from "../log.ts";
import { installLayout } from "../setup/install-layout.ts";

/** Castro's code inside pi, written as an ordinary pi extension (ADR-0014). */
export function castroExtension(pi: ExtensionAPI): void {
	herdrReporting(pi);
	registerHerdrPluginOnce(pi);
}

let checked = false;

/**
 * After the first agent session starts, checks in the background, as castro doctor does, that herdr has the plugin
 * registered from the current version, and links it again if not, as after herdr is installed after Castro.
 */
function registerHerdrPluginOnce(pi: ExtensionAPI): void {
	pi.on("session_start", () => {
		if (checked) return;
		checked = true;
		checkHerdrPlugin(installLayout(), herdrCli())
			.then((finding) => {
				if (finding.fixed || !finding.ok) log("herdr", finding.message);
			})
			.catch((error: Error) => log("herdr", `checking the herdr plugin failed: ${error.message}`));
	});
}
