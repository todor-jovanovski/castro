import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { test as base, inject } from "vitest";
import { liveEditorServers } from "../../src/editor/server.ts";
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
export function installCastro(herdr: TestHerdr): void {
	const castroPackage = inject("castroPackage");
	answerPlacesQuestion(herdr.home);
	seedEditorPlugins(herdr.home, castroPackage);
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
 * A herdr with castro installed, and its plugin, whose editor servers are stopped with it; an agent the plugin starts
 * there reaches no network.
 */
export const castroTest = base.extend<{ herdr: TestHerdr }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	herdr: async ({}, use) => {
		const herdr = await TestHerdr.start({ PI_OFFLINE: "1", PI_TELEMETRY: "0" });
		try {
			installCastro(herdr);
			await use(herdr);
		} finally {
			// Found before herdr.stop() removes the home folder that holds their records.
			const servers = liveEditorServers(herdr.home);
			await herdr.stop();
			for (const record of servers) {
				try {
					process.kill(record.pid, "SIGKILL");
				} catch {}
			}
		}
	},
});
