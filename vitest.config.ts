import { readFileSync } from "node:fs";
import { defineConfig, type TestProjectInlineConfiguration } from "vitest/config";

const manifest = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
	dependencies: Record<string, string>;
};

/** A test level that runs the built castro, or the Neovim it installs, from its folder in test/. */
function castroLevel(name: string, testTimeout: number): TestProjectInlineConfiguration {
	return {
		extends: true,
		test: {
			name,
			include: [`test/${name}/**/*.test.ts`],
			globalSetup: [
				"test/support/throwaway-folders.ts",
				"test/support/castro-package.ts",
				"test/support/runtime-releases.ts",
				"test/support/editor-plugins.ts",
				"test/support/herdr-registry-guard.ts",
			],
			testTimeout,
			// On CI's Macs a wait now and then runs out for nothing Castro did, a different test each time (ADR-0029), so a
			// test runs once more there; vitest names those that passed only then in the run's summary.
			retry: process.env.CI ? 1 : 0,
		},
	};
}

export default defineConfig({
	define: {
		PI_VERSION: JSON.stringify(manifest.dependencies["@earendil-works/pi-coding-agent"]),
	},
	test: {
		// vitest's own reporters on GitHub, and why a test that passed on its second try failed the first.
		...(process.env.CI ? { reporters: ["default", "github-actions", "test/support/second-tries.ts"] } : {}),
		projects: [
			{
				extends: true,
				test: {
					name: "unit",
					include: ["src/**/*.test.ts", "build/**/*.test.ts"],
					setupFiles: ["test/support/unit-home.ts"],
					globalSetup: ["test/support/herdr-registry-guard.ts"],
				},
			},
			// castro runs of up to 90 seconds each and waits of up to a minute, which only bound a hang: on a loaded Intel
			// runner one agent run alone has taken over 30 seconds.
			castroLevel("package", 180_000),
			castroLevel("pi", 180_000),
			// Waits of up to 30 seconds, as long as an agent lets an editor server take to answer, which only bound a hang: on
			// a loaded Intel runner, tests of under a second have taken 15.
			castroLevel("nvim", 60_000),
			// Several waits of up to a minute each, which only bound a hang.
			castroLevel("e2e", 180_000),
		],
	},
});
