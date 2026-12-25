import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withoutRepositoryVariables } from "../../workspace.ts";
import { applyImports, type PackageInstaller } from "./apply.ts";
import { discoverImports, forScope } from "./discover.ts";
import { promptFromClaudeCommand } from "./discover-claude.ts";
import type { ImportAction, ImportItem, ImportPaths, ImportPlan } from "./model.ts";
import { dueOffer, recordOffers } from "./offers.ts";
import { importSessions, sessionsToImport } from "./sessions.ts";

let root: string;
let paths: ImportPaths;

/** Writes files under root: strings as text, objects as JSON. */
function write(files: Record<string, string | object>): void {
	for (const [path, content] of Object.entries(files)) {
		const full = join(root, path);
		mkdirSync(dirname(full), { recursive: true });
		writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content));
	}
}

const readJson = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8"));
const item = (plan: ImportPlan, id: string) => {
	const found = plan.items.find((candidate) => candidate.id === id);
	if (!found) throw new Error(`No item ${id} among ${plan.items.map((candidate) => candidate.id).join(", ")}`);
	return found;
};
const action = <K extends ImportAction["kind"]>(found: ImportItem, kind: K) => {
	if (found.action.kind !== kind) throw new Error(`${found.id} is a ${found.action.kind}, not a ${kind}`);
	return found.action as Extract<ImportAction, { kind: K }>;
};

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "castro-import-")));
	paths = {
		home: join(root, "home"),
		cwd: join(root, "home", "project"),
		piAgentDir: join(root, "home", ".pi", "agent"),
		castroAgentDir: join(root, "home", ".castro", "agent"),
		claudeDir: join(root, "home", ".claude"),
		claudeJson: join(root, "home", ".claude.json"),
	};
	mkdirSync(paths.cwd, { recursive: true });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("what castro import finds in a pi setup", () => {
	beforeEach(() => {
		write({
			"home/.pi/agent/settings.json": {
				defaultProvider: "anthropic",
				defaultModel: "claude-opus",
				extensions: ["-builtin:mcp", join(paths.piAgentDir, "extensions", "mine.ts")],
				npmCommand: ["pnpm"],
				sessionDir: "/elsewhere",
				lastChangelogVersion: "1.6.1",
				packages: [
					"npm:pi-web-access",
					"npm:pinned@2.0.0",
					{ source: "git:github.com/someone/tools", extensions: ["a.ts"] },
					"./local-package",
				],
			},
			"home/.pi/agent/npm/node_modules/pi-web-access/package.json": { version: "0.48.3" },
			"home/.pi/agent/npm/node_modules/pinned/package.json": { version: "2.0.0" },
			"home/.pi/agent/mcp.json": { mcpServers: { docs: { url: "https://docs.example/mcp" } } },
			"home/.pi/agent/skills/review/SKILL.md": "---\nname: review\n---\n",
			"home/.pi/agent/prompts/ship.md": "Ship it",
			"home/.pi/agent/themes/night.json": { name: "night" },
			"home/.pi/agent/extensions/mine.ts": "export default () => {}",
			"home/.pi/agent/AGENTS.md": "Be brief.",
			"home/.pi/agent/models.json": { providers: {} },
			"home/.pi/agent/auth.json": {
				openai: { type: "api_key", key: "sk-test" },
				anthropic: { type: "oauth", access: "a", refresh: "r", expires: 1 },
			},
			"home/.pi/agent/mcp-auth.json": {},
			"home/.pi/agent/sessions/--home-project--/one.jsonl": "{}\n",
			"home/.pi/agent/keybindings.json": {},
			"home/.pi/agent/trust.json": {},
			"home/.pi/agent/models-store.json": {},
			"home/.pi/agent/mcp-adapter.json": { mcpServers: {} },
			"home/.pi/agent/pi-web-access/last-seen-version.json": {},
		});
		const checkout = join(paths.piAgentDir, "git", "github.com", "someone", "tools");
		mkdirSync(checkout, { recursive: true });
		// Away from your git configuration, whose hooks or signing could refuse the commit, and from the repository a
		// pre-commit hook running these tests points git at.
		const env = {
			...withoutRepositoryVariables(process.env),
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_CONFIG_NOSYSTEM: "1",
		};
		const git = (...args: string[]) => {
			const result = spawnSync("git", args, { cwd: checkout, env, encoding: "utf8" });
			if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
		};
		git("init", "-q");
		git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--no-verify", "--allow-empty", "-m", "one");
	});

	it("offers your settings without pi's own records, keeping Castro's npm and sessions folder", () => {
		const plan = discoverImports(paths);
		const settings = action(item(plan, "pi-you-settings"), "settings");
		expect(settings.settings).toEqual({
			defaultProvider: "anthropic",
			defaultModel: "claude-opus",
			extensions: ["-builtin:mcp", join(paths.castroAgentDir, "extensions", "mine.ts")],
		});
		expect(plan.leftOut.map((entry) => entry.what)).toEqual(
			expect.arrayContaining(["The npmCommand setting", "The sessionDir setting", "Trusted projects"]),
		);
	});

	it("installs packages again at the version pi has, recording them as pi had them", () => {
		const plan = discoverImports(paths);
		expect(action(item(plan, "pi-you-package/npm:pi-web-access"), "package")).toMatchObject({
			entry: "npm:pi-web-access",
			installSource: "npm:pi-web-access@0.48.3",
			scope: "user",
		});
		expect(action(item(plan, "pi-you-package/npm:pinned"), "package").installSource).toBe("npm:pinned@2.0.0");
		const git = action(item(plan, "pi-you-package/git:github.com/someone/tools"), "package");
		expect(git.entry).toEqual({ source: "git:github.com/someone/tools", extensions: ["a.ts"] });
		expect(git.installSource).toMatch(/^git:github\.com\/someone\/tools@[0-9a-f]{40}$/);
		const local = item(plan, `pi-you-package/local:${join(paths.piAgentDir, "local-package")}`);
		// In pi's folder, so Castro loads its own copy, which comes with the files pi keeps there.
		expect(action(local, "package").entry).toBe("./local-package");
	});

	it("keeps local packages elsewhere where they are, and moves paths into pi's folder however they are written", () => {
		vi.stubEnv("HOME", paths.home);
		write({
			"home/.pi/agent/settings.json": {
				extensions: ["~/.pi/agent/extensions/mine.ts", "./extensions/relative.ts", "/elsewhere/x.ts"],
				packages: ["../../tools/dev-package", join(paths.home, "tools", "absolute-package")],
			},
		});
		try {
			const plan = discoverImports(paths);
			expect(action(item(plan, "pi-you-settings"), "settings").settings.extensions).toEqual([
				join(paths.castroAgentDir, "extensions", "mine.ts"),
				"./extensions/relative.ts",
				"/elsewhere/x.ts",
			]);
			const entries = plan.items.flatMap((found) => (found.action.kind === "package" ? [found.action.entry] : []));
			expect(entries).toEqual(["../../tools/dev-package", join(paths.home, "tools", "absolute-package")]);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("offers resources, instructions, models, MCP servers, API keys and the files packages keep", () => {
		const ids = discoverImports(paths).items.map((found) => found.id);
		expect(ids).toEqual(
			expect.arrayContaining([
				"pi-you-mcp/docs",
				"pi-you-skills/review",
				"pi-you-prompts/ship.md",
				"pi-you-themes/night.json",
				"pi-you-extensions/mine.ts",
				"pi-you-AGENTS.md",
				"pi-you-models.json",
				"pi-you-keybindings.json",
				"pi-you-api-key/openai",
				"pi-you-files/mcp-adapter.json",
				"pi-you-files/pi-web-access",
			]),
		);
		for (const own of ["keybindings.json", "trust.json", "models-store.json", "npm", "git"]) {
			expect(ids).not.toContain(`pi-you-files/${own}`);
		}
	});

	it("offers each instructions file once, whatever case the file system ignores", () => {
		const titles = discoverImports(paths).items.map((found) => found.title);
		expect(titles.filter((title) => title.startsWith("Instructions"))).toEqual([
			"Instructions for every project (AGENTS.md)",
		]);
	});

	it("leaves logins, MCP sign-ins and sessions unticked, so you sign in to Castro yourself", () => {
		const plan = discoverImports(paths);
		expect(item(plan, "pi-you-login/anthropic").ticked).toBe(false);
		expect(item(plan, "pi-you-mcp-auth").ticked).toBe(false);
		expect(item(plan, "pi-you-sessions")).toMatchObject({ ticked: false, title: "Sessions (1, 1 KB)" });
		expect(plan.logins).toEqual(["anthropic", "MCP servers"]);
		expect(item(plan, "pi-you-skills/review").ticked).toBe(true);
	});

	it("leaves out what Castro already has, and starts unticked what would replace something of Castro's", () => {
		write({
			"home/.castro/agent/skills/review/SKILL.md": "---\nname: review\n---\n",
			"home/.castro/agent/prompts/ship.md": "Ship it differently",
			"home/.castro/agent/settings.json": { defaultModel: "other", packages: ["npm:pi-web-access@0.40.0"] },
			"home/.castro/agent/auth.json": { anthropic: { type: "oauth" } },
		});
		const plan = discoverImports(paths);
		const ids = plan.items.map((found) => found.id);
		expect(ids).not.toContain("pi-you-skills/review");
		expect(ids).not.toContain("pi-you-package/npm:pi-web-access");
		expect(ids).not.toContain("pi-you-login/anthropic");
		expect(item(plan, "pi-you-prompts/ship.md").ticked).toBe(false);
		expect(item(plan, "pi-you-settings")).toMatchObject({
			ticked: false,
			detail: "They replace Castro's defaultModel.",
		});
	});

	it("brings a project's .pi folder into its .castro folder", () => {
		write({
			"home/project/.pi/settings.json": { packages: ["npm:team-tool"], theme: "light" },
			"home/project/.pi/npm/node_modules/team-tool/package.json": { version: "1.2.3" },
			"home/project/.pi/skills/deploy/SKILL.md": "deploy",
			"home/project/.pi/mcp.json": { mcpServers: { db: { command: "db-mcp" } } },
		});
		const plan = forScope(discoverImports(paths), "project");
		expect(action(item(plan, "pi-project-package/npm:team-tool"), "package")).toMatchObject({
			installSource: "npm:team-tool@1.2.3",
			scope: "project",
		});
		expect(action(item(plan, "pi-project-settings"), "settings").target).toBe(
			join(paths.cwd, ".castro", "settings.json"),
		);
		expect(action(item(plan, "pi-project-skills/deploy"), "copy").to).toBe(
			join(paths.cwd, ".castro", "skills", "deploy"),
		);
		expect(action(item(plan, "pi-project-mcp/db"), "mcp-server").target).toBe(join(paths.cwd, ".castro", "mcp.json"));
		expect(plan.logins).toEqual([]);
	});
});

describe("what castro import finds in a Claude Code setup", () => {
	beforeEach(() => {
		write({
			"home/.claude/skills/explain/SKILL.md": "---\nname: explain\n---\n",
			"home/.agents/skills/shared/SKILL.md": "---\nname: shared\n---\n",
			"home/.claude/commands/frontend/test.md":
				"---\ndescription: Test\nallowed-tools: Bash\n---\nRun !`npm test` on $ARGUMENTS\n",
			"home/.claude/CLAUDE.md": "Prefer small diffs.",
			"home/.claude/agents/reviewer.md": "reviewer",
			"home/.claude.json": {
				mcpServers: { github: { type: "http", url: "https://gh/mcp" }, old: { type: "sse", url: "https://x/sse" } },
				projects: { [join(root, "home", "project")]: { mcpServers: { secret: { command: "s" } } } },
			},
			"home/project/.claude/skills/release/SKILL.md": "release",
			"home/project/.mcp.json": { mcpServers: { team: { command: "team-mcp" } } },
		});
		symlinkSync(join(paths.home, ".agents", "skills", "shared"), join(paths.claudeDir, "skills", "shared"));
	});

	it("offers skills, slash commands as prompt templates, MCP servers and instructions", () => {
		const plan = discoverImports(paths);
		const ids = plan.items.map((found) => found.id);
		expect(ids).toEqual(
			expect.arrayContaining([
				"claude-you-skills/explain",
				"claude-you-commands/frontend-test",
				"claude-you-mcp-user/github",
				"claude-you-CLAUDE.md",
				"claude-project-skills/release",
				"claude-project-mcp-shared/team",
				"claude-project-mcp-private/secret",
			]),
		);
		expect(ids).not.toContain("claude-you-skills/shared");
		expect(item(plan, "claude-you-commands/frontend-test").detail).toContain("pi has no allowed-tools");
		expect(item(plan, "claude-project-mcp-private/secret").ticked).toBe(false);
		expect(plan.leftOut.map((entry) => entry.what)).toEqual(expect.arrayContaining(["MCP server old", "Subagents"]));
	});

	it("keeps what pi's prompt templates read from a command, and drops the rest of its frontmatter", () => {
		expect(promptFromClaudeCommand("---\ndescription: Test\nargument-hint: [file]\nmodel: opus\n---\nCheck $1\n")).toBe(
			"---\ndescription: Test\nargument-hint: [file]\n---\nCheck $1\n",
		);
		expect(promptFromClaudeCommand("---\nallowed-tools: Bash\n---\nJust do it\n")).toBe("Just do it\n");
		expect(promptFromClaudeCommand("No frontmatter $ARGUMENTS")).toBe("No frontmatter $ARGUMENTS");
	});
});

describe("what castro import finds in both setups", () => {
	it("starts unticked what goes where something from pi goes, saying which it replaces", () => {
		write({
			"home/.pi/agent/skills/review/SKILL.md": "pi's review",
			"home/.claude/skills/review/SKILL.md": "Claude Code's review",
			"home/.pi/agent/prompts/ship.md": "Ship it",
			"home/.claude/commands/Ship.md": "Ship it now",
			"home/.pi/agent/mcp.json": { mcpServers: { docs: { url: "https://docs.example/mcp" } } },
			"home/.claude.json": { mcpServers: { docs: { type: "http", url: "https://docs.example/v2/mcp" } } },
		});
		const plan = discoverImports(paths);
		for (const id of ["pi-you-skills/review", "pi-you-prompts/ship.md", "pi-you-mcp/docs"]) {
			expect(item(plan, id).ticked).toBe(true);
		}
		expect(item(plan, "claude-you-skills/review")).toMatchObject({ ticked: false });
		expect(item(plan, "claude-you-skills/review").detail).toContain(
			"It goes where Skill review from pi goes; with both ticked, this one replaces it.",
		);
		expect(item(plan, "claude-you-commands/Ship").ticked).toBe(false);
		expect(item(plan, "claude-you-mcp-user/docs").ticked).toBe(false);
	});

	it("starts unticked an instructions file that another would keep from loading", () => {
		write({ "home/.pi/agent/AGENTS.md": "Be brief.", "home/.claude/CLAUDE.md": "Prefer small diffs." });
		const plan = discoverImports(paths);
		expect(item(plan, "pi-you-AGENTS.md").ticked).toBe(true);
		expect(item(plan, "claude-you-CLAUDE.md")).toMatchObject({ ticked: false });
		expect(item(plan, "claude-you-CLAUDE.md").detail).toContain(
			"pi reads only the first instructions file in a folder, and Instructions for every project (AGENTS.md) from pi comes first",
		);

		write({ "home/.castro/agent/agents.md": "Castro's own" });
		expect(item(discoverImports(paths), "claude-you-CLAUDE.md").detail).toContain(
			"Castro's agents.md comes first, so this one would not load.",
		);
	});
});

describe("applyImports", () => {
	const noPackages: PackageInstaller = async () => {
		throw new Error("no package expected");
	};

	it("merges settings and MCP servers into what Castro has", async () => {
		write({
			"castro/settings.json": { theme: "dark" },
			"castro/mcp.json": { mcpServers: { mine: { command: "m" } } },
		});
		const items: ImportItem[] = [
			testItem({ kind: "settings", settings: { defaultModel: "x" }, target: join(root, "castro", "settings.json") }),
			testItem({ kind: "mcp-server", name: "docs", config: { url: "u" }, target: join(root, "castro", "mcp.json") }),
		];
		const report = await applyImports(items, noPackages);
		expect(report.failed).toEqual([]);
		expect(readJson("castro/settings.json")).toEqual({ theme: "dark", defaultModel: "x" });
		expect(readJson("castro/mcp.json").mcpServers).toEqual({ mine: { command: "m" }, docs: { url: "u" } });
	});

	it("copies API keys privately, and moves a login, signing pi out of it", async () => {
		write({ "pi/auth.json": { openai: { type: "api_key", key: "k" }, anthropic: { type: "oauth", refresh: "r" } } });
		const from = join(root, "pi", "auth.json");
		const to = join(root, "castro", "auth.json");
		await applyImports(
			[
				testItem({ kind: "api-key", provider: "openai", from, to }),
				testItem({ kind: "move-login", provider: "anthropic", from, to }),
			],
			noPackages,
		);
		expect(readJson("castro/auth.json")).toEqual({
			openai: { type: "api_key", key: "k" },
			anthropic: { type: "oauth", refresh: "r" },
		});
		expect(readJson("pi/auth.json")).toEqual({ openai: { type: "api_key", key: "k" } });
		expect(statSync(to).mode & 0o777).toBe(0o600);
	});

	it("copies folders over what is there, converts commands and adds new sessions", async () => {
		write({
			"pi/skills/a/SKILL.md": "new",
			"castro/skills/a/old.md": "old",
			"claude/commands/x.md": "---\nmodel: opus\n---\nDo x\n",
			"pi/sessions/--p--/one.jsonl": "pi one\n",
			"pi/sessions/--p--/two.jsonl": "pi two\n",
			"castro/sessions/--p--/one.jsonl": "castro one\n",
		});
		await applyImports(
			[
				testItem({ kind: "copy", from: join(root, "pi/skills/a"), to: join(root, "castro/skills/a") }),
				testItem({
					kind: "claude-command",
					from: join(root, "claude/commands/x.md"),
					to: join(root, "castro/prompts/x.md"),
				}),
				testItem({ kind: "sessions", from: join(root, "pi/sessions"), to: join(root, "castro/sessions") }),
			],
			noPackages,
		);
		expect(existsSync(join(root, "castro/skills/a/old.md"))).toBe(false);
		expect(readFileSync(join(root, "castro/skills/a/SKILL.md"), "utf8")).toBe("new");
		expect(readFileSync(join(root, "castro/prompts/x.md"), "utf8")).toBe("Do x\n");
		expect(readFileSync(join(root, "castro/sessions/--p--/one.jsonl"), "utf8")).toBe("castro one\n");
		expect(readFileSync(join(root, "castro/sessions/--p--/two.jsonl"), "utf8")).toBe("pi two\n");
	});

	it("installs packages last, and reports what failed without stopping the rest", async () => {
		const installed: string[] = [];
		const report = await applyImports(
			[
				testItem({ kind: "package", entry: "npm:a", installSource: "npm:a@1.0.0", scope: "user" }, "Package npm:a"),
				testItem({ kind: "copy", from: join(root, "missing"), to: join(root, "castro/x") }, "Missing file"),
				testItem({ kind: "package", entry: "npm:b", installSource: "npm:b@1.0.0", scope: "user" }, "Package npm:b"),
			],
			async (packageAction) => {
				if (packageAction.entry === "npm:b") throw new Error("registry unreachable");
				installed.push(packageAction.installSource);
			},
		);
		expect(installed).toEqual(["npm:a@1.0.0"]);
		expect(report.imported).toEqual(["Package npm:a"]);
		expect(report.failed.map((failure) => failure.title)).toEqual(["Missing file", "Package npm:b"]);
	});
});

describe("importing pi's sessions", () => {
	const piSession = (name: string) => join(root, "pi/sessions/--p--", name);
	const castroSession = (name: string) => join(root, "castro/sessions/--p--", name);
	const found = () =>
		sessionsToImport(join(root, "pi/sessions"), join(root, "castro/sessions")).map((session) => ({
			name: basename(session.from),
			continued: session.continued,
		}));
	const importAll = () => importSessions(join(root, "pi/sessions"), join(root, "castro/sessions"));

	it("brings over sessions Castro lacks and those pi continued after an earlier import, and keeps Castro's own", () => {
		write({
			"pi/sessions/--p--/new.jsonl": '{"type":"session"}\n{"n":1}\n',
			"pi/sessions/--p--/same.jsonl": '{"type":"session"}\n',
			"castro/sessions/--p--/same.jsonl": '{"type":"session"}\n',
			"pi/sessions/--p--/went-on-in-pi.jsonl": '{"type":"session"}\n{"n":1}\n',
			"castro/sessions/--p--/went-on-in-pi.jsonl": '{"type":"session"}\n',
			"pi/sessions/--p--/went-on-in-both.jsonl": '{"type":"session"}\n{"pi":1}\n{"pi":2}\n',
			"castro/sessions/--p--/went-on-in-both.jsonl": '{"type":"session"}\n{"castro":1}\n',
			"pi/sessions/--p--/went-on-in-castro.jsonl": '{"type":"session"}\n',
			"castro/sessions/--p--/went-on-in-castro.jsonl": '{"type":"session"}\n{"castro":1}\n',
			"pi/sessions/--p--/notes.txt": "not a session\n",
		});
		expect(found()).toEqual([
			{ name: "new.jsonl", continued: false },
			{ name: "went-on-in-pi.jsonl", continued: true },
		]);

		importAll();
		expect(readFileSync(castroSession("new.jsonl"), "utf8")).toBe('{"type":"session"}\n{"n":1}\n');
		expect(readFileSync(castroSession("went-on-in-pi.jsonl"), "utf8")).toBe('{"type":"session"}\n{"n":1}\n');
		expect(readFileSync(castroSession("went-on-in-both.jsonl"), "utf8")).toBe('{"type":"session"}\n{"castro":1}\n');
		expect(readFileSync(castroSession("went-on-in-castro.jsonl"), "utf8")).toBe('{"type":"session"}\n{"castro":1}\n');
		expect(existsSync(castroSession("notes.txt"))).toBe(false);
		expect(found()).toEqual([]);
	});

	it("leaves out an entry pi is still writing, and brings it over once pi has finished it", () => {
		write({
			"pi/sessions/--p--/open.jsonl": '{"type":"session"}\n{"n":',
			"pi/sessions/--p--/started.jsonl": '{"type":',
		});
		expect(found()).toEqual([{ name: "open.jsonl", continued: false }]);
		importAll();
		expect(readFileSync(castroSession("open.jsonl"), "utf8")).toBe('{"type":"session"}\n');
		expect(found()).toEqual([]);

		write({ "pi/sessions/--p--/open.jsonl": '{"type":"session"}\n{"n":1}\n' });
		expect(found()).toEqual([{ name: "open.jsonl", continued: true }]);
		importAll();
		expect(readFileSync(castroSession("open.jsonl"), "utf8")).toBe('{"type":"session"}\n{"n":1}\n');
	});

	it("keeps pi's modification time, by which pi finds the session to continue", () => {
		write({ "pi/sessions/--p--/old.jsonl": '{"type":"session"}\n' });
		const lastWeek = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
		utimesSync(piSession("old.jsonl"), lastWeek, lastWeek);
		importAll();
		expect(statSync(castroSession("old.jsonl")).mtimeMs).toBe(statSync(piSession("old.jsonl")).mtimeMs);
	});

	it("offers only the sessions there are to bring over, and says which went on in pi", () => {
		paths = { ...paths, piAgentDir: join(root, "pi"), castroAgentDir: join(root, "castro") };
		write({
			"pi/sessions/--p--/same.jsonl": '{"type":"session"}\n',
			"castro/sessions/--p--/same.jsonl": '{"type":"session"}\n',
		});
		expect(discoverImports(paths).items.some((found) => found.id === "pi-you-sessions")).toBe(false);

		write({
			"pi/sessions/--p--/new.jsonl": '{"type":"session"}\n',
			"pi/sessions/--p--/same.jsonl": '{"type":"session"}\n{"n":1}\n',
		});
		const sessions = item(discoverImports(paths), "pi-you-sessions");
		expect(sessions).toMatchObject({ ticked: false, title: "Sessions (2, 1 KB)" });
		expect(sessions.detail).toContain("One of them came over before and went on in pi since");
	});
});

describe("the offers to import", () => {
	it("offers your pi setup once, then a project's .pi folder once", () => {
		mkdirSync(paths.piAgentDir, { recursive: true });
		mkdirSync(join(paths.cwd, ".pi"));
		expect(dueOffer(paths.cwd, paths.piAgentDir, paths.home)).toBe("setup");
		recordOffers({ setup: true }, paths.home);
		expect(dueOffer(paths.cwd, paths.piAgentDir, paths.home)).toBe("project");
		recordOffers({ project: paths.cwd }, paths.home);
		expect(dueOffer(paths.cwd, paths.piAgentDir, paths.home)).toBeUndefined();
	});

	it("makes no project offer once the project has a .castro folder, or in your home folder", () => {
		recordOffers({ setup: true }, paths.home);
		mkdirSync(join(paths.cwd, ".pi"));
		mkdirSync(join(paths.cwd, ".castro"));
		expect(dueOffer(paths.cwd, paths.piAgentDir, paths.home)).toBeUndefined();
		mkdirSync(join(paths.home, ".pi"), { recursive: true });
		expect(dueOffer(paths.home, paths.piAgentDir, paths.home)).toBeUndefined();
	});
});

function testItem(testAction: ImportAction, title: string = testAction.kind): ImportItem {
	return { id: title, source: "pi", scope: "you", title, detail: "", ticked: true, action: testAction };
}
