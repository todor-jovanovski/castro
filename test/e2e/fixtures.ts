import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test as base, inject } from "vitest";
import { TestHerdr } from "../support/herdr.ts";
import { answerPlacesQuestion } from "../support/sandbox.ts";
import { seedEditorPlugins } from "../support/seed-editor-plugins.ts";

export const test = base.extend<{ herdr: TestHerdr }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	herdr: async ({}, use) => {
		const herdr = await TestHerdr.start();
		await use(herdr);
		await herdr.stop();
	},
});

/**
 * Installs castro into herdr's home, as you would, which also links its herdr plugin there: herdr's CLI registers it
 * in the home's registry while no server of its default session runs, and the test's named session reads it. The
 * one-time question about Castro's places in WezTerm's and herdr's configuration is answered no, which castro keys
 * --yes overrides.
 */
export async function installCastro(herdr: TestHerdr): Promise<void> {
	const castroPackage = inject("castroPackage");
	answerPlacesQuestion(herdr.home);
	await seedEditorPlugins(herdr.home, castroPackage);
	execFileSync(process.execPath, [join(castroPackage, "bin", "castro.js"), "update", "--from", castroPackage], {
		env: {
			HOME: herdr.home,
			PATH: herdr.env.PATH,
			CASTRO_NODE_MIRROR: inject("nodeMirror"),
			CASTRO_NEOVIM_MIRROR: inject("neovimMirror"),
		},
		stdio: "pipe",
	});
}

/**
 * A herdr with castro installed, and its plugin, whose editor servers end with it (TestHerdr.stop); an agent the plugin
 * starts there reaches no network.
 */
export const castroTest = base.extend<{ herdr: TestHerdr }>({
	herdr: async ({ task }, use) => {
		const herdr = await TestHerdr.start({ PI_OFFLINE: "1", PI_TELEMETRY: "0" });
		try {
			await installCastro(herdr);
			await use(herdr);
			if (task.result?.state === "fail") await reportCastroLogs(herdr);
		} finally {
			await herdr.stop();
		}
	},
});

/** What a failed test leaves to go by: the plugin's commands as herdr logged them, and Castro's log. */
async function reportCastroLogs(herdr: TestHerdr): Promise<void> {
	const pluginLogs = await herdr
		.cli<{ logs: unknown[] }>("plugin", "log", "list", "--plugin", "castro")
		.then(({ logs }) => logs.map((entry) => JSON.stringify(entry)).join("\n"))
		.catch((error: Error) => `herdr could not list them: ${error.message}`);
	let castroLog: string;
	try {
		castroLog = readFileSync(join(herdr.home, ".castro", "logs", "castro.log"), "utf8");
	} catch (error) {
		castroLog = `none: ${(error as Error).message}`;
	}
	console.error(`The plugin's commands, as herdr logged them:\n${pluginLogs}\n\nCastro's log:\n${castroLog}`);
}
