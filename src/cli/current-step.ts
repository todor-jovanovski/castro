// castro __current: what castro update, castro update --from and castro rollback run with the version that becomes
// current, so it sets up what changes with the version: the links that give pi its ripgrep and fd, and your pi packages
// installed for its Node (ADR-0022). It never asks. It also takes back what earlier versions of Castro put into other
// tools. Not meant for people.
import { useCastrosNpm } from "../agent/castro-npm.ts";
import { useCastrosPackageFolders } from "../agent/castro-package-folders.ts";
import { installYourPackages } from "../agent/castro-package-installs.ts";
import { pointPackagesAtCastro } from "../agent/package-environment.ts";
import { log } from "../log.ts";
import { leaveOtherTools } from "../setup/earlier-versions.ts";
import { linkThisVersionsSearchTools } from "../setup/search-tools.ts";

export async function runCurrentStep(): Promise<void> {
	const say = (line: string) => {
		log("update", line);
		console.log(line);
	};
	await step("Linking pi's ripgrep and fd", () => {
		const finding = linkThisVersionsSearchTools();
		if (!finding) return;
		log("agent", finding.message);
		if (!finding.ok) throw new Error(finding.message);
	});
	await step("Installing your pi packages", async () => {
		// As an agent installs them: on this version's npm, into its Node's package folders, with scripts that find
		// Castro's folder.
		useCastrosNpm();
		useCastrosPackageFolders();
		pointPackagesAtCastro();
		await installYourPackages(say);
	});
	await step("Taking back what earlier versions of Castro put into other tools", () => leaveOtherTools(say));
}

/** Does one part of the setup, whose failure keeps none of the others from running. */
async function step(what: string, work: () => void | Promise<void>): Promise<void> {
	try {
		await work();
	} catch (error) {
		const failed = `${what} failed: ${(error as Error).message}`;
		log("update", failed);
		console.error(failed);
		process.exitCode = 1;
	}
}
