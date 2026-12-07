// Per-project accounts with the built castro (ADR-0009, ADR-0024, docs/phase-3-plan.md steps 1 and 2): account lists
// starting from the logins and keys you had, a folder's list making only its accounts usable, an account beyond a
// provider's first answering as itself, /login adding one, named and listed, and /model moving the session to another
// account at once, as its turn ends, or through a handoff when its context is large.
import { appendFileSync, globSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { settingsFile } from "../../src/settings.ts";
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

/** The sandbox's session files, the oldest first, each as its entries. */
function sessions(agentDir: string): { type: string; customType?: string; details?: Record<string, unknown> }[][] {
	const root = join(agentDir, "sessions");
	return readdirSync(root)
		.flatMap((dir) => readdirSync(join(root, dir)).map((name) => join(root, dir, name)))
		.sort()
		.map((file) =>
			readFileSync(file, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line)),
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

	test("/model lists the models under each account, and another account takes over at once, or as the turn ends", {
		timeout: 120_000,
	}, async ({ sandbox }) => {
		const model = scriptedModel(sandbox, [
			{ text: "From the personal key." },
			{ text: "Still the personal key." },
			{ toolCalls: [{ name: "bash", arguments: { command: "sleep 5" } }] },
			{ text: "Slept." },
			{ text: "From the work key." },
		]);
		addLogin(sandbox.agentDir, "castro-test-2", "work");
		const agent = sandbox.startTerminal([...model.args], { env: model.env });
		try {
			// The status line names the session's account beside its model.
			await agent.waitForScreen("castro-test scripted", 30_000);
			agent.write("Hello\r");
			await agent.waitForScreen("From the personal key.", 30_000);
			// The session's model on its account first, and on the other account one key down.
			agent.write("/model\r");
			await agent.waitForScreen("Models of the accounts the default list names");
			await agent.waitForScreen(/→ ✓ scripted .* castro-test +Castro test API key/);
			await agent.waitForScreen(/ {4}scripted .* castro-test-2 +Castro test API key/);
			agent.write("\x1b[B\r");
			await agent.waitForScreen("castro-test-2 scripted");
			// /model with a model's exact name takes it without the picker.
			agent.write("/model castro-test/scripted\r");
			await agent.waitForScreen("castro-test scripted");
			agent.write("Hello again\r");
			await agent.waitForScreen("Still the personal key.", 30_000);
			// Chosen with pi's model key while the agent works, the other account takes over as the turn ends.
			agent.write("Sleep\r");
			await agent.waitForScreen("sleep 5", 30_000);
			agent.write("\x0c");
			await agent.waitForScreen("Models of the accounts the default list names");
			agent.write("\x1b[B\r");
			await agent.waitForScreen("This session moves to castro-test-2 as its turn ends");
			await agent.waitForScreen("Slept.", 30_000);
			await agent.waitForScreen("This session goes on with castro-test-2", 10_000);
			agent.write("Again\r");
			await agent.waitForScreen("From the work key.", 30_000);
		} finally {
			agent.dispose();
		}
		expect(answers(sandbox.agentDir).map((answer) => answer.provider)).toEqual([
			"castro-test",
			"castro-test",
			"castro-test",
			"castro-test",
			"castro-test-2",
		]);
	});

	test("moving a session with a large context to another account hands off to a continued session on it", {
		timeout: 120_000,
	}, async ({ sandbox }) => {
		mkdirSync(join(sandbox.home, ".castro"), { recursive: true });
		writeFileSync(settingsFile(sandbox.home), "[handoff]\nidle-threshold = 10_000\n");
		const handoff = ["## What I was doing", "Reading the log.", "## Where things stand", "Read."].join("\n\n");
		const model = scriptedModel(sandbox, [{ text: "Read it." }, { text: handoff }, { text: "On the work key." }]);
		addLogin(sandbox.agentDir, "castro-test-2", "work");
		const log = Array.from({ length: 2000 }, (_, i) => `Line ${i} of the build log, which goes on and on`).join("\n");
		const agent = sandbox.startTerminal([...model.args, `Read this log:\n${log}`], { env: model.env });
		try {
			await agent.waitForScreen("Read it.", 30_000);
			agent.write("/model castro-test-2/scripted\r");
			// The long message pushes the handoff's line off the screen, so the status line and the session files tell.
			await agent.waitForScreen("castro-test-2 scripted", 30_000);
			expect(sessions(sandbox.agentDir)).toHaveLength(2);
			agent.write("Go on\r");
			await agent.waitForScreen("On the work key.", 30_000);
		} finally {
			agent.dispose();
		}
		const [first, continued] = sessions(sandbox.agentDir);
		expect(first?.some((entry) => entry.customType === "castro-handed-off")).toBe(true);
		expect(continued?.find((entry) => entry.customType === "castro-handoff")?.details).toMatchObject({
			reason: "switch",
			account: "castro-test-2",
		});
		// The handoff is written on the account that has the context, and the continued session answers on the other.
		const said = answers(sandbox.agentDir);
		expect(said.find((answer) => answer.text.startsWith("## What I was doing"))?.provider).toBe("castro-test");
		expect(said.at(-1)).toEqual({ provider: "castro-test-2", text: "On the work key." });
	});
});
