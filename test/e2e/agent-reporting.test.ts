// herdr reporting with castro installed as you would have it (spec: findings for experiment 4).
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as base, describe, expect, inject } from "vitest";
import { type OpenSessionRecord, openSessions } from "../../src/sessions/open-sessions.ts";
import { TEST_EXTENSION } from "../pi/scripted-model.ts";
import { TestHerdr } from "../support/herdr.ts";
import { installCastro } from "./fixtures.ts";

interface PaneInfo {
	agent?: string;
	agent_status: string;
}

/** A herdr with castro installed, whose panes run the scripted model: a slow command, then a reply. */
const test = base.extend<{ herdr: TestHerdr }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	herdr: async ({}, use) => {
		const scriptDir = mkdtempSync(join(tmpdir(), "castro-script-"));
		const script = join(scriptDir, "script.json");
		writeFileSync(
			script,
			JSON.stringify([{ toolCalls: [{ name: "bash", arguments: { command: "sleep 3" } }] }, { text: "Done." }]),
		);
		const herdr = await TestHerdr.start({ CASTRO_TEST_SCRIPT: script, PI_OFFLINE: "1", PI_TELEMETRY: "0" });
		try {
			await installCastroWithScriptedModel(herdr);
			await use(herdr);
		} finally {
			await herdr.stop();
			rmSync(scriptDir, { recursive: true, force: true });
		}
	},
});

/** Installs castro into herdr's home, as you would, with the scripted test model. */
async function installCastroWithScriptedModel(herdr: TestHerdr): Promise<void> {
	await installCastro(herdr);
	const agentDir = join(herdr.home, ".castro", "agent");
	mkdirSync(join(agentDir, "extensions"), { recursive: true });
	copyFileSync(TEST_EXTENSION, join(agentDir, "extensions", "castro-test.ts"));
	// The scripted provider's key, as a login stores it, as scriptedModel stores it for the pi tests.
	writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ "castro-test": { type: "api_key", key: "scripted" } }));
}

async function newPane(herdr: TestHerdr): Promise<string> {
	const cwd = join(herdr.root, "project");
	mkdirSync(cwd, { recursive: true });
	const created = await herdr.cli<{ root_pane: { pane_id: string } }>("workspace", "create", "--cwd", cwd, "--focus");
	return created.root_pane.pane_id;
}

// Named on the command line, as the pi integration tests do: as the default model in settings.json, the scripted
// model was unavailable at startup in about one run in eight under the full suite's load.
const CASTRO = "castro --model castro-test/scripted";

async function paneInfo(herdr: TestHerdr, pane: string): Promise<PaneInfo> {
	return (await herdr.cli<{ pane: PaneInfo }>("pane", "get", pane)).pane;
}

/** Waits for castro to report the state, once it has reported anything; the wait only bounds a hang. */
async function waitFor(herdr: TestHerdr, pane: string, state: string, timeoutMs = 60_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	try {
		while ((await paneInfo(herdr, pane)).agent !== "castro") {
			if (Date.now() > deadline) throw new Error("castro never reported to herdr");
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		await herdr.cli("agent", "wait", pane, "--until", state, "--timeout", String(deadline - Date.now()));
	} catch (error) {
		const screen = await herdr
			.cliText("pane", "read", pane, "--source", "recent-unwrapped", "--lines", "40")
			.catch((readError) => `(unreadable: ${readError.message})`);
		throw new Error(`castro never became ${state} in ${pane}: ${(error as Error).message}\n${screen}`);
	}
}

async function prompt(herdr: TestHerdr, pane: string, text: string): Promise<void> {
	await herdr.cli("pane", "send-text", pane, text);
	await herdr.cli("pane", "send-keys", pane, "enter");
}

/** The resume command herdr saved for the pane, read once the server has stopped and written its session. */
function savedResume(herdr: TestHerdr): string[] | undefined {
	const saved = JSON.parse(
		readFileSync(join(herdr.home, ".config", "herdr", "sessions", herdr.session, "session.json"), "utf8"),
	);
	const panes = saved.workspaces.flatMap((workspace: { tabs: { panes: Record<string, unknown> }[] }) =>
		workspace.tabs.flatMap((tab) => Object.values(tab.panes)),
	) as { agent_resume?: { argv: string[] } }[];
	return panes.find((pane) => pane.agent_resume)?.agent_resume?.argv;
}

function castroLog(herdr: TestHerdr): string {
	return readFileSync(join(herdr.home, ".castro", "logs", "castro.log"), "utf8");
}

function countOf(text: string, part: string): number {
	return text.split(part).length - 1;
}

/** The one open session, once it is the one the check looks for. */
async function openSession(
	home: string,
	check: (record: OpenSessionRecord) => boolean,
	what: string,
): Promise<OpenSessionRecord> {
	const deadline = Date.now() + 30_000;
	for (;;) {
		const records = openSessions(home);
		const [record] = records;
		if (records.length === 1 && record && check(record)) return record;
		if (Date.now() > deadline)
			throw new Error(`${what} never showed; the open sessions are ${JSON.stringify(records)}`);
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}

describe("castro in a herdr pane", () => {
	test("reports working, blocked and idle, and comes back in the same session after herdr restarts", async ({
		herdr,
	}) => {
		const pane = await newPane(herdr);
		await herdr.cli("pane", "run", pane, CASTRO);
		await waitFor(herdr, pane, "idle");
		expect(await paneInfo(herdr, pane)).toMatchObject({ agent: "castro", agent_status: "idle" });

		await prompt(herdr, pane, "Take a moment");
		await waitFor(herdr, pane, "working");
		await waitFor(herdr, pane, "idle");

		await prompt(herdr, pane, "/castro-test-confirm");
		await waitFor(herdr, pane, "blocked");
		await herdr.cli("pane", "send-keys", pane, "esc");
		await waitFor(herdr, pane, "idle");

		await herdr.stopServer();
		const resume = savedResume(herdr);
		expect(resume?.slice(0, 2)).toEqual(["castro", "--session"]);
		const sessionFile = resume?.[2] ?? "";
		expect(sessionFile.startsWith(join(herdr.home, ".castro", "agent", "sessions"))).toBe(true);
		expect(existsSync(sessionFile)).toBe(true);

		await herdr.startServer();
		await waitFor(herdr, pane, "idle");
		expect(await paneInfo(herdr, pane)).toMatchObject({ agent: "castro", agent_status: "idle" });
		await herdr.stopServer();
		expect(savedResume(herdr)).toEqual(resume);
	});

	test("releases the pane when you quit", async ({ herdr }) => {
		const pane = await newPane(herdr);
		await herdr.cli("pane", "run", pane, CASTRO);
		await waitFor(herdr, pane, "idle");

		await prompt(herdr, pane, "/quit");
		const deadline = Date.now() + 15_000;
		while ((await paneInfo(herdr, pane)).agent !== undefined) {
			if (Date.now() > deadline) throw new Error(`castro still holds ${pane} after /quit`);
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		await herdr.stopServer();
		expect(savedResume(herdr)).toBeUndefined();
		const log = readFileSync(join(herdr.home, ".castro", "logs", "castro.log"), "utf8");
		expect(log).toMatch(/herdr: reported idle in w\d+:p\d+\n/);
		expect(log).toMatch(/herdr: released the pane in w\d+:p\d+\n/);
	});

	test("keeps the pane through /restart and /restart-and-clear, and herdr resumes the session it started", async ({
		herdr,
	}) => {
		const pane = await newPane(herdr);
		await herdr.cli("pane", "run", pane, CASTRO);
		await waitFor(herdr, pane, "idle");
		const first = await openSession(herdr.home, () => true, "the agent's open session");

		await prompt(herdr, pane, "/restart");
		const restarted = await openSession(herdr.home, (record) => record.started > first.started, "the restart");
		expect(restarted.pid).toBe(first.pid);
		expect(restarted.session.file).toBe(first.session.file);

		const reports = () => countOf(castroLog(herdr), "herdr: reported idle");
		const reported = reports();
		await prompt(herdr, pane, "/restart-and-clear");
		const cleared = await openSession(
			herdr.home,
			(record) => record.started > restarted.started,
			"the restart in a new session",
		);
		expect(cleared.pid).toBe(first.pid);
		expect(cleared.session.file).not.toBe(first.session.file);
		const deadline = Date.now() + 15_000;
		while (reports() === reported) {
			if (Date.now() > deadline) throw new Error("castro never reported its new session to herdr");
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		expect(await paneInfo(herdr, pane)).toMatchObject({ agent: "castro", agent_status: "idle" });

		await herdr.stopServer();
		expect(savedResume(herdr)).toEqual(["castro", "--session", cleared.session.file]);
		const log = castroLog(herdr);
		expect(countOf(log, "herdr: restarting, so the pane keeps its agent and resume command")).toBe(2);
		expect(log).not.toContain("released the pane");
	});

	test("links herdr's plugin again once an agent starts, as after herdr is installed after Castro", async ({
		herdr,
	}) => {
		await herdr.cli("plugin", "unlink", "castro");
		const pane = await newPane(herdr);
		await herdr.cli("pane", "run", pane, CASTRO);
		await waitFor(herdr, pane, "idle");
		const { build } = (
			JSON.parse(readFileSync(join(inject("castroPackage"), "package.json"), "utf8")) as { castro: { build: string } }
		).castro;
		// The agent logs the link once herdr's command returns, which can be a while after herdr has registered it.
		const linked = `herdr: herdr has no plugin of Castro's registered; linked it from Castro ${build}.\n`;
		const log = join(herdr.home, ".castro", "logs", "castro.log");
		const deadline = Date.now() + 15_000;
		while (!readFileSync(log, "utf8").includes(linked)) {
			if (Date.now() > deadline) throw new Error("castro never linked its herdr plugin again");
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		const { plugins } = await herdr.cli<{ plugins: { manifest_path: string }[] }>("plugin", "list", "--json");
		expect(plugins.map((plugin) => plugin.manifest_path)).toEqual([
			join(herdr.home, ".castro", "install", "versions", build, "herdr-plugin", "herdr-plugin.toml"),
		]);
	});
});
