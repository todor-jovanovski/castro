// castro import, and the offers to import that come before a session starts (ADR-0015).
import { styleText } from "node:util";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { useCastrosNpm } from "../agent/castro-npm.ts";
import { useCastrosPackageFolders } from "../agent/castro-package-folders.ts";
import { callersEnvironment } from "../agent/environment.ts";
import { pointPackagesAtCastro } from "../agent/package-environment.ts";
import { log } from "../log.ts";
import { applyImports } from "../setup/import/apply.ts";
import { discoverImports, forScope, importPaths } from "../setup/import/discover.ts";
import { GROUP_TITLES, type ImportItem, type ImportPaths, type ImportPlan } from "../setup/import/model.ts";
import { type Offer, recordOffers } from "../setup/import/offers.ts";
import { piPackageInstaller } from "../setup/import/packages.ts";
import { ask, chooseImports, useCastroTheme } from "../setup/import/terminal-ui.ts";

const bold = (text: string) => styleText("bold", text, { stream: process.stdout });

export const IMPORT_HELP = () => `${bold("Usage:")}
  castro import [--list|--yes]

Bring over what you choose from your pi and Claude Code setups, for yourself and for the project in this folder:
settings, packages, skills, prompt templates, themes, extensions, custom models, MCP servers, API keys and, if you
tick them, sessions and pi's subscription logins. Nothing comes over unless you tick it.

${bold("Options:")}
  --list   Show what there is to import, and stop
  --yes    Import what is ticked by default, without asking
`;

export async function runImport(args: readonly string[]): Promise<void> {
	if (args.includes("--help") || args.includes("-h")) {
		process.stdout.write(IMPORT_HELP());
		return;
	}
	const unknown = args.filter((arg) => arg !== "--list" && arg !== "--yes");
	if (unknown.length > 0 || (args.includes("--list") && args.includes("--yes"))) {
		console.error(`castro import: unexpected ${unknown.join(" ") || "--list with --yes"}; see castro import --help`);
		process.exitCode = 1;
		return;
	}
	const paths = setupPaths();
	const plan = discoverImports(paths);
	if (plan.items.length === 0) {
		console.log("There is nothing new to import from your pi and Claude Code setups.");
		printLeftOut(plan);
		return;
	}
	if (args.includes("--list")) {
		printPlan(plan);
		return;
	}
	// Having chosen here, you need neither offer.
	recordOffers({ setup: true, project: plan.items.some((item) => item.scope === "project") ? paths.cwd : undefined });
	let chosen: ImportItem[] | undefined;
	if (args.includes("--yes")) {
		chosen = plan.items.filter((item) => item.ticked);
	} else {
		if (!process.stdin.isTTY || !process.stdout.isTTY) {
			console.error("castro import asks what to import in a terminal; --list shows it, --yes imports what is ticked.");
			process.exitCode = 1;
			return;
		}
		useCastroTheme(paths.castroAgentDir);
		chosen = await chooseImports(plan);
	}
	await importChosen(plan, chosen, paths);
}

/** Makes the offer that is due before an interactive session starts, if it still has anything to offer. */
export async function offerImport(offer: Offer): Promise<void> {
	const paths = setupPaths();
	const discovered = discoverImports(paths);
	const plan = offer === "setup" ? discovered : forScope(discovered, "project");
	const hasProjectItems = plan.items.some((item) => item.scope === "project");
	recordOffers({ setup: offer === "setup", project: hasProjectItems || offer === "project" ? paths.cwd : undefined });
	if (plan.items.length === 0) return;

	useCastroTheme(paths.castroAgentDir);
	const question =
		offer === "setup"
			? "Castro found your pi setup. Bring over what you choose from it, and from Claude Code's?"
			: `This project has a pi setup in .pi. Bring over what you choose into .castro?`;
	const answer = await ask(question, [
		{ value: "choose", label: "Choose what to import" },
		{ value: "no", label: "No; castro import does it any time" },
	]);
	log(
		"import",
		`offered your ${offer === "setup" ? "pi setup" : "project's .pi folder"} with ${plan.items.length} items: ${answer ?? "dismissed"}`,
	);
	if (answer !== "choose") return;
	await importChosen(plan, await chooseImports(plan), paths);
}

/** Where the setups are, as pi and Claude Code would find them from the environment castro was started with. */
function setupPaths(): ImportPaths {
	return importPaths(process.cwd(), getAgentDir(), callersEnvironment(process.env));
}

async function importChosen(plan: ImportPlan, chosen: ImportItem[] | undefined, paths: ImportPaths): Promise<void> {
	if (!chosen || chosen.length === 0) {
		console.log("Nothing was imported.");
		return;
	}
	// Installed as they would be in a session: into this Node's package folders, with scripts that find Castro's folder.
	useCastrosNpm();
	useCastrosPackageFolders();
	pointPackagesAtCastro();
	const print = (line: string) => console.log(line);
	const report = await applyImports(chosen, piPackageInstaller(paths.cwd, paths.castroAgentDir, print), print);
	log("import", `in ${paths.cwd}, imported: ${report.imported.join("; ") || "nothing"}`);
	for (const { title, error } of report.failed) log("import", `failed: ${title}: ${error}`);
	if (report.imported.length > 0) {
		console.log(bold("Imported:"));
		for (const title of report.imported) console.log(`  ${title}`);
	}
	if (report.failed.length > 0) {
		process.exitCode = 1;
		console.log(bold("Not imported, because they failed:"));
		for (const { title, error } of report.failed) console.log(`  ${title}: ${error}`);
	}
	const moved = new Set(chosen.flatMap((item) => (item.action.kind === "move-login" ? [item.action.provider] : [])));
	if (chosen.some((item) => item.action.kind === "move-file")) moved.add("MCP servers");
	for (const login of plan.logins.filter((login) => !moved.has(login))) {
		console.log(
			login === "MCP servers"
				? "Sign in to your MCP servers in castro with /mcp."
				: `Sign in to ${login} in castro with /login.`,
		);
	}
}

function printPlan(plan: ImportPlan): void {
	let group = "";
	for (const item of plan.items) {
		const title = GROUP_TITLES[`${item.source}-${item.scope}`];
		if (title !== group) console.log(bold(title));
		group = title;
		console.log(`  [${item.ticked ? "x" : " "}] ${item.title}`);
		console.log(`      ${item.detail}`);
	}
	printLeftOut(plan);
}

function printLeftOut(plan: ImportPlan): void {
	if (plan.leftOut.length === 0) return;
	console.log(bold("Not imported:"));
	for (const entry of plan.leftOut) console.log(`  ${entry.what}: ${entry.why}`);
}
