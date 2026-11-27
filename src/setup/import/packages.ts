// Packages are installed again for Castro by pi's own package manager, at the version pi has, then recorded in
// Castro's settings as pi had them, so updates follow the same rules.
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { PackageInstaller } from "./apply.ts";
import { sourceOf } from "./discover-pi.ts";
import type { PackageEntry } from "./model.ts";

export function piPackageInstaller(cwd: string, castroAgentDir: string, log: (line: string) => void): PackageInstaller {
	return async ({ entry, installSource, scope }) => {
		const local = scope === "project";
		// Importing a project's setup is your own choice for it, so its .castro folder is trusted for this.
		const settingsManager = SettingsManager.create(cwd, castroAgentDir, { projectTrusted: true });
		const packageManager = new DefaultPackageManager({ cwd, agentDir: castroAgentDir, settingsManager });
		packageManager.setProgressCallback((event) => {
			if (event.type === "progress" && event.message) log(`  ${event.message}`);
		});
		await packageManager.install(installSource, { local });

		const settings = local ? settingsManager.getProjectSettings() : settingsManager.getGlobalSettings();
		const packages = (settings.packages ?? []) as PackageEntry[];
		if (packages.some((existing) => sourceOf(existing) === sourceOf(entry))) return;
		const updated = [...packages, entry] as NonNullable<typeof settings.packages>;
		if (local) settingsManager.setProjectPackages(updated);
		else settingsManager.setPackages(updated);
		await settingsManager.flush();
	};
}
