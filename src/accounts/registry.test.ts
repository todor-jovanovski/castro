import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { freeName, nameIsFree, newAccountId, readRegistry, withAccountsLock, writeRegistry } from "./registry.ts";

describe("the accounts' registry", () => {
	it("is missing until Castro first writes it, and reads back what it wrote", async () => {
		const home = mkdtempSync(join(tmpdir(), "castro-registry-"));
		expect(readRegistry(home)).toBeUndefined();
		const registry = {
			accounts: [
				{ id: "anthropic", provider: "anthropic", name: "personal" },
				{ id: "anthropic-2", provider: "anthropic", name: "work-claude", identity: "user/org" },
			],
			retired: ["x"],
		};
		await withAccountsLock(() => writeRegistry(registry, home), home);
		expect(readRegistry(home)).toEqual(registry);
	});

	it("reads only an account's known fields, and skips one missing its id or name", () => {
		const home = mkdtempSync(join(tmpdir(), "castro-registry-"));
		mkdirSync(join(home, ".castro"));
		const accounts = [
			{ id: "anthropic", provider: "anthropic", name: "personal", identity: 7, extra: true },
			{ id: "anthropic-2", provider: "anthropic", name: "" },
		];
		writeFileSync(join(home, ".castro", "accounts.json"), JSON.stringify({ accounts, retired: [] }));
		expect(readRegistry(home)?.accounts).toStrictEqual([{ id: "anthropic", provider: "anthropic", name: "personal" }]);
	});

	it("gives a provider's own id to its first login, then numbers, never one given before", () => {
		const empty = { accounts: [], retired: [] };
		expect(newAccountId("anthropic", empty, new Set())).toBe("anthropic");
		const one = { accounts: [{ id: "anthropic", provider: "anthropic", name: "anthropic" }], retired: ["anthropic-2"] };
		expect(newAccountId("anthropic", one, new Set())).toBe("anthropic-3");
		// An id a stored login or another provider has is taken too.
		expect(newAccountId("openai", empty, new Set(["openai"]))).toBe("openai-2");
	});

	it("keeps names apart whatever their case", () => {
		expect(nameIsFree("Work", ["work", "personal"])).toBe(false);
		expect(nameIsFree("work", ["work"], "work")).toBe(true);
		expect(freeName("anthropic", ["anthropic", "anthropic-2"])).toBe("anthropic-3");
		expect(freeName("company-max", ["anthropic"])).toBe("company-max");
	});
});
