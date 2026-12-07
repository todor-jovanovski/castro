// Per-project accounts with the built castro (ADR-0009, ADR-0024, docs/phase-3-plan.md step 1): account lists starting
// from the logins and keys you had, a folder's list making only its accounts usable, an account beyond a provider's
// first answering as itself, and /login adding one, named and listed.
import { appendFileSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { test } from "./fixtures.ts";
import { scriptedModel } from "./scripted-model.ts";

interface Answer {
	role: string;
	provider?: string;
	content?: { type: string; text?: string }[];
}

/** The providers that answered in the sandbox's sessions, each with what it said. */
function answers(agentDir: string): { provider?: string; text: string }[] {
	return globSync("sessions/**/*.jsonl", { cwd: agentDir }).flatMap((file) =>
		readFileSync(join(agentDir, file), "utf8")
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as { type: string; message?: Answer })
			.filter((entry) => entry.type === "message" && entry.message?.role === "assistant")
			.map((entry) => ({
				provider: entry.message?.provider,
				text: (entry.message?.content ?? []).map((block) => block.text ?? "").join(""),
			})),
	);
}

function addLogin(agentDir: string, id: string, key: string): void {
	const auth = join(agentDir, "auth.json");
	const stored = JSON.parse(readFileSync(auth, "utf8")) as Record<string, unknown>;
	writeFileSync(auth, JSON.stringify({ ...stored, [id]: { type: "api_key", key } }));
}

describe("accounts", () => {
	test("start from the logins and keys you had, and a folder's list makes only its accounts usable", {
		timeout: 120_000,
	}, async ({ sandbox }) => {
		const model = scriptedModel(sandbox, [{ text: "From the personal key." }]);
		// A second login at the scripted provider, as castro import would bring one, and a key in the environment.
		addLogin(sandbox.agentDir, "castro-test-2", "work");
		const env = { ...model.env, ANTHROPIC_API_KEY: "sk-ant-api-not-real" };
		const first = await sandbox.run([...model.args, "-p", "Say hello"], { env });
		expect(first.status, first.stderr).toBe(0);
		const registry = JSON.parse(readFileSync(join(sandbox.home, ".castro", "accounts.json"), "utf8")) as unknown;
		expect(registry).toEqual({
			accounts: [
				{ id: "castro-test", provider: "castro-test", name: "castro-test" },
				{ id: "castro-test-2", provider: "castro-test", name: "castro-test-2" },
			],
			retired: [],
		});
		const config = join(sandbox.home, ".castro", "config.toml");
		expect(readFileSync(config, "utf8")).toContain('default = ["castro-test", "castro-test-2", "ANTHROPIC_API_KEY"]');

		// This folder lists only the second login: the scripted provider's own login, and the key, are offered nowhere.
		appendFileSync(config, `${JSON.stringify(sandbox.cwd)} = ["castro-test-2"]\n`);
		const { responses } = await sandbox.rpc(
			[...model.args],
			[{ type: "get_available_models" }, { type: "get_state" }],
			{ env },
		);
		const available = responses.find((response) => response.command === "get_available_models") as {
			data: { models: { provider: string; id: string }[] };
		};
		expect(available.data.models.map((offered) => `${offered.provider}/${offered.id}`)).toEqual([
			"castro-test-2/scripted",
		]);
		const state = responses.find((response) => response.command === "get_state") as {
			data: { model?: { provider: string } };
		};
		expect(state.data.model?.provider).toBe("castro-test-2");
		// Asked for the scripted provider's own model, a new session takes the same model on the listed account.
		const work = scriptedModel(sandbox, [{ text: "From the work key." }]);
		const second = await sandbox.run([...work.args, "-p", "Say hello again"], { env: { ...env, ...work.env } });
		expect(second.status, second.stderr).toBe(0);
		expect(answers(sandbox.agentDir)).toEqual([
			{ provider: "castro-test", text: "From the personal key." },
			{ provider: "castro-test-2", text: "From the work key." },
		]);
	});

	test("/login adds another account at a provider, named and in the list you choose, which the session moves to", {
		timeout: 120_000,
	}, async ({ sandbox }) => {
		const model = scriptedModel(sandbox, [{ text: "From the work key." }, { text: "Still the work key." }]);
		const agent = sandbox.startTerminal([...model.args], { env: model.env });
		try {
			await agent.waitForScreen("scripted", 30_000);
			agent.write("/login castro-test\r");
			await agent.waitForScreen("You have an account at Castro test");
			agent.write("\x1b[B\r");
			await agent.waitForScreen("Enter the Castro test key");
			agent.write("work-key\r");
			await agent.waitForScreen("Name this account");
			agent.write("work\r");
			await agent.waitForScreen("Which account list does work go in?");
			await agent.waitForScreen("a new list, with only work");
			agent.write("\r");
			await agent.waitForScreen("Logged in to work", 15_000);
			agent.write("Hello\r");
			await agent.waitForScreen("From the work key.", 30_000);
			// pi loads Castro again into the same runtime, where the accounts' providers are made again.
			agent.write("/reload\r");
			await agent.waitForScreen("Reloaded", 30_000);
			agent.write("Again\r");
			await agent.waitForScreen("Still the work key.", 30_000);
		} finally {
			agent.dispose();
		}
		const auth = JSON.parse(readFileSync(join(sandbox.agentDir, "auth.json"), "utf8")) as Record<string, unknown>;
		expect(auth["castro-test-2"]).toEqual({ type: "api_key", key: "work-key" });
		const registry = JSON.parse(readFileSync(join(sandbox.home, ".castro", "accounts.json"), "utf8")) as {
			accounts: unknown[];
		};
		expect(registry.accounts).toContainEqual({ id: "castro-test-2", provider: "castro-test", name: "work" });
		expect(readFileSync(join(sandbox.home, ".castro", "config.toml"), "utf8")).toContain(
			`${JSON.stringify(sandbox.cwd)} = ["work"]`,
		);
		expect(answers(sandbox.agentDir)).toEqual([
			{ provider: "castro-test-2", text: "From the work key." },
			{ provider: "castro-test-2", text: "Still the work key." },
		]);
	});

	test("/account renames an account in every list, and edits the list this folder uses", {
		timeout: 120_000,
	}, async ({ sandbox }) => {
		const model = scriptedModel(sandbox, [{ text: "Hello." }]);
		addLogin(sandbox.agentDir, "castro-test-2", "work");
		const first = await sandbox.run([...model.args, "-p", "Say hello"], { env: model.env });
		expect(first.status, first.stderr).toBe(0);
		const config = join(sandbox.home, ".castro", "config.toml");
		expect(readFileSync(config, "utf8")).toContain('default = ["castro-test", "castro-test-2"]');

		const agent = sandbox.startTerminal([...model.args], { env: model.env });
		try {
			await agent.waitForScreen("scripted", 30_000);
			agent.write("/account\r");
			await agent.waitForScreen("castro-test-2: Castro test, API key, in default");
			agent.write("\x1b[B\r");
			await agent.waitForScreen("castro-test-2: API key");
			await agent.waitForScreen("Move up in the default list");
			agent.write("\x1b[B\x1b[B\r");
			await agent.waitForScreen("New name for castro-test-2");
			agent.write("work\r");
			await agent.waitForScreen("work: Castro test, API key, in default");
			// The list now starts with the renamed account: move it up.
			agent.write("\x1b[B\r");
			await agent.waitForScreen("Move up in the default list");
			agent.write("\x1b[B\r");
			await agent.waitForScreen("Accounts.");
			agent.write("\x1b");
		} finally {
			agent.dispose();
		}
		expect(readFileSync(config, "utf8")).toContain('default = ["work", "castro-test"]');
		const registry = JSON.parse(readFileSync(join(sandbox.home, ".castro", "accounts.json"), "utf8")) as {
			accounts: unknown[];
		};
		expect(registry.accounts).toContainEqual({ id: "castro-test-2", provider: "castro-test", name: "work" });
	});
});
