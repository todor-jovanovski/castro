import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

const manifest = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
	dependencies: Record<string, string>;
};

export default defineConfig({
	define: {
		PI_VERSION: JSON.stringify(manifest.dependencies["@earendil-works/pi-coding-agent"]),
	},
	test: {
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
			{
				extends: true,
				test: {
					name: "pi",
					include: ["test/pi/**/*.test.ts"],
					globalSetup: [
						"test/support/throwaway-folders.ts",
						"test/support/castro-package.ts",
						"test/support/runtime-releases.ts",
						"test/support/editor-plugins.ts",
						"test/support/herdr-registry-guard.ts",
					],
					// castro runs of up to 90 seconds each and waits of up to a minute, which only bound a hang: on a loaded Intel
					// runner one agent run alone has taken over 30 seconds.
					testTimeout: 180_000,
				},
			},
			{
				extends: true,
				test: {
					name: "nvim",
					include: ["test/nvim/**/*.test.ts"],
					globalSetup: [
						"test/support/throwaway-folders.ts",
						"test/support/castro-package.ts",
						"test/support/runtime-releases.ts",
						"test/support/editor-plugins.ts",
						"test/support/herdr-registry-guard.ts",
					],
					// Waits of up to 30 seconds, as long as an agent lets an editor server take to answer, which only bound a hang: on
					// a loaded Intel runner, tests of under a second have taken 15.
					testTimeout: 60_000,
				},
			},
			{
				extends: true,
				test: {
					name: "e2e",
					include: ["test/e2e/**/*.test.ts"],
					globalSetup: [
						"test/support/throwaway-folders.ts",
						"test/support/castro-package.ts",
						"test/support/runtime-releases.ts",
						"test/support/editor-plugins.ts",
						"test/support/herdr-registry-guard.ts",
					],
					// Several waits of up to a minute each, which only bound a hang.
					testTimeout: 180_000,
				},
			},
		],
	},
});
