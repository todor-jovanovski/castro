import { describe, expect, it } from "vitest";
import {
	cycledRow,
	exactRow,
	isScopedRow,
	type ModelRow,
	modelRows,
	type RowAccount,
	searchRows,
} from "./model-rows.ts";

const ACCOUNTS: Record<string, RowAccount> = {
	anthropic: {
		id: "anthropic",
		name: "personal",
		serviceId: "anthropic",
		service: "Anthropic",
		kind: "subscription",
		order: 1,
	},
	"anthropic-2": {
		id: "anthropic-2",
		name: "work-claude",
		serviceId: "anthropic",
		service: "Anthropic",
		kind: "subscription",
		order: 0,
	},
	"openai-env": {
		id: "openai-env",
		name: "OPENAI_API_KEY",
		serviceId: "openai",
		service: "OpenAI",
		kind: "API key",
		order: 2,
	},
	ollama: { id: "ollama", name: "Ollama", serviceId: "ollama", service: "Ollama" },
};

const MODELS = [
	{ provider: "ollama", id: "llama3" },
	{ provider: "anthropic", id: "opus" },
	{ provider: "anthropic", id: "sonnet" },
	{ provider: "anthropic-2", id: "opus" },
	{ provider: "anthropic-2", id: "sonnet" },
	{ provider: "openai-env", id: "gpt-5" },
];

const account = (provider: string): RowAccount => {
	const found = ACCOUNTS[provider];
	if (!found) throw new Error(`no account ${provider}`);
	return found;
};

const names = (rows: ModelRow[]) => rows.map((row) => `${row.model.id} ${row.account.name}`);

describe("modelRows", () => {
	it("puts the session's model first, on its account and then the others in the list's order, then the default", () => {
		const rows = modelRows({
			models: MODELS,
			account,
			current: { provider: "anthropic", id: "sonnet" },
			defaultModel: { service: "openai", id: "gpt-5" },
		});
		expect(names(rows)).toEqual([
			"sonnet personal",
			"sonnet work-claude",
			"gpt-5 OPENAI_API_KEY",
			"opus personal",
			"opus work-claude",
			"llama3 Ollama",
		]);
	});

	it("orders the rest by service and each model's accounts by the list, a provider that is no account last", () => {
		const rows = modelRows({ models: MODELS, account });
		expect(names(rows)).toEqual([
			"opus work-claude",
			"opus personal",
			"sonnet work-claude",
			"sonnet personal",
			"llama3 Ollama",
			"gpt-5 OPENAI_API_KEY",
		]);
	});
});

describe("searchRows", () => {
	it("finds the models under an account by its name", () => {
		const rows = modelRows({ models: MODELS, account });
		expect(names(searchRows(rows, "work"))).toEqual(["opus work-claude", "sonnet work-claude"]);
		expect(searchRows(rows, "")).toHaveLength(MODELS.length);
	});
});

describe("exactRow", () => {
	const rows = modelRows({ models: MODELS, account, current: { provider: "anthropic", id: "sonnet" } });

	it("names a model by its id on the session's account first, or by its account's name, provider or service", () => {
		expect(exactRow(rows, "opus")?.model.provider).toBe("anthropic");
		expect(exactRow(rows, "work-claude/opus")?.model.provider).toBe("anthropic-2");
		expect(exactRow(rows, "anthropic-2/sonnet")?.model.provider).toBe("anthropic-2");
		expect(exactRow(rows, "OpenAI/GPT-5")?.model.provider).toBe("openai-env");
	});

	it("takes the provider's id over a service of the same id", () => {
		const onWork = modelRows({ models: MODELS, account, current: { provider: "anthropic-2", id: "opus" } });
		expect(exactRow(onWork, "anthropic/opus")?.model.provider).toBe("anthropic");
		expect(exactRow(onWork, "opus")?.model.provider).toBe("anthropic-2");
	});

	it("names none for what is only part of a name", () => {
		expect(exactRow(rows, "op")).toBeUndefined();
		expect(exactRow(rows, " ")).toBeUndefined();
	});
});

describe("isScopedRow", () => {
	const serviceOf = (provider: string) => account(provider).serviceId;
	const all = modelRows({ models: MODELS, account });

	it("counts a scoped model under every account at its service", () => {
		const scoped = isScopedRow([{ provider: "anthropic", id: "opus" }], serviceOf);
		expect(names(all.filter(scoped))).toEqual(["opus work-claude", "opus personal"]);
	});

	it("leaves out other models and services", () => {
		const scoped = isScopedRow([{ provider: "anthropic-2", id: "sonnet" }], serviceOf);
		expect(names(all.filter(scoped))).toEqual(["sonnet work-claude", "sonnet personal"]);
	});
});

describe("cycledRow", () => {
	const all = modelRows({ models: MODELS, account });
	const every = () => true;
	const at = (row: ModelRow | undefined) => row && `${row.model.id} ${row.account.name}`;

	it("goes to the next model on the session's account", () => {
		expect(at(cycledRow(all, every, { provider: "anthropic", id: "opus" }, "forward"))).toBe("sonnet personal");
		expect(at(cycledRow(all, every, { provider: "anthropic-2", id: "opus" }, "forward"))).toBe("sonnet work-claude");
	});

	it("wraps around both ways", () => {
		expect(at(cycledRow(all, every, { provider: "anthropic", id: "opus" }, "backward"))).toBe("gpt-5 OPENAI_API_KEY");
		expect(at(cycledRow(all, every, { provider: "ollama", id: "llama3" }, "forward"))).toBe("gpt-5 OPENAI_API_KEY");
	});

	it("takes the first listed account at a service the session's account is not at", () => {
		expect(at(cycledRow(all, every, { provider: "openai-env", id: "gpt-5" }, "forward"))).toBe("opus work-claude");
	});

	it("cycles only the scoped models, by service", () => {
		const scoped = isScopedRow(
			[
				{ provider: "anthropic", id: "opus" },
				{ provider: "anthropic", id: "sonnet" },
			],
			(provider) => account(provider).serviceId,
		);
		expect(at(cycledRow(all, scoped, { provider: "anthropic-2", id: "sonnet" }, "forward"))).toBe("opus work-claude");
	});

	it("has nothing to go to with only the session's model", () => {
		const only = isScopedRow([{ provider: "anthropic", id: "opus" }], (provider) => account(provider).serviceId);
		expect(cycledRow(all, only, { provider: "anthropic", id: "opus" }, "forward")).toBeUndefined();
	});
});
