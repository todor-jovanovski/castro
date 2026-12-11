import { describe, expect, it } from "vitest";
import type { Model } from "../routed-model.ts";
import { setModelOnceKnown } from "./set-model.ts";

const model = { provider: "anthropic-2", id: "claude" } as Model;

/** A registry that knows the account's login once it has checked it some number of times on its own. */
function registry(knownAfter: number) {
	const asked: unknown[] = [];
	return {
		asked,
		hasConfiguredAuth: () => asked.length >= knownAfter,
		refresh: async (options: unknown) => {
			asked.push(options);
			return { aborted: false, errors: new Map() };
		},
	};
}

describe("setModelOnceKnown", () => {
	it("moves at once when pi knows the account's login", async () => {
		const known = registry(0);
		const moved: Model[] = [];
		expect(await setModelOnceKnown({ setModel: async (to) => moved.push(to) > 0 }, known, model)).toBe(true);
		expect(known.asked).toEqual([]);
		expect(moved).toEqual([model]);
	});

	it("has pi check that account's login until it knows it, as after a check of its own dropped one", async () => {
		const known = registry(2);
		expect(await setModelOnceKnown({ setModel: async () => true }, known, model)).toBe(true);
		expect(known.asked).toEqual([
			{ allowNetwork: false, providers: ["anthropic-2"] },
			{ allowNetwork: false, providers: ["anthropic-2"] },
		]);
	});

	it("gives up after a few checks, and says it did not move when pi refuses", async () => {
		const never = registry(Number.POSITIVE_INFINITY);
		expect(await setModelOnceKnown({ setModel: async () => false }, never, model)).toBe(false);
		expect(never.asked).toHaveLength(5);
		expect(
			await setModelOnceKnown(
				{
					setModel: async () => {
						throw new Error("No API key");
					},
				},
				registry(0),
				model,
			),
		).toBe(false);
	});
});
