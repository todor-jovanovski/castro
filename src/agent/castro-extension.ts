import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { herdrReporting } from "../herdr/agent-reporting.ts";

/** Castro's code inside pi, written as an ordinary pi extension (ADR-0014). */
export function castroExtension(pi: ExtensionAPI): void {
	herdrReporting(pi);
}
