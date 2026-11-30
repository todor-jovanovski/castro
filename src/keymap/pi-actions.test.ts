import { describe, expect, it } from "vitest";
import { fromPiKey } from "./keys.ts";
import { PI_ACTIONS } from "./pi-actions.ts";

describe("PI_ACTIONS", () => {
	it("are pi's own actions, with the keys pi gives them on macOS", async () => {
		// pi does not export them, so the test reads pi's module by its path.
		const { KEYBINDINGS } = (await import(
			"../../node_modules/@earendil-works/pi-coding-agent/dist/core/keybindings.js"
		)) as unknown as { KEYBINDINGS: Record<string, { defaultKeys?: string | string[]; description: string }> };
		const piOwn = Object.entries(KEYBINDINGS).map(([id, { defaultKeys, description }]) => ({
			id,
			keys: defaultKeys === undefined ? [] : Array.isArray(defaultKeys) ? defaultKeys : [defaultKeys],
			description,
		}));
		expect(process.platform).toBe("darwin");
		expect(PI_ACTIONS).toEqual(piOwn);
	});

	it("have keys the keymap can name", () => {
		for (const action of PI_ACTIONS) {
			for (const key of action.keys) expect(fromPiKey(key), `${action.id}: ${key}`).toBeDefined();
		}
	});
});
