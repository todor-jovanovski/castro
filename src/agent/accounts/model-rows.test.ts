import { describe, expect, it } from "vitest";
import { exactRow, type ModelRow, modelRows, type RowAccount, searchRows } from "./model-rows.ts";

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
