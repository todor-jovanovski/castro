import { test as base } from "vitest";
import { TestHerdr } from "../support/herdr.ts";

export const test = base.extend<{ herdr: TestHerdr }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	herdr: async ({}, use) => {
		const herdr = await TestHerdr.start();
		await use(herdr);
		await herdr.stop();
	},
});
