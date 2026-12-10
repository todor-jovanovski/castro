// C# solutions against the fixture in test/fixtures/csharp, with a real Roslyn: Everything.sln holds App, Lib and Tool,
// App.slnx holds App and Lib, Lib.slnf holds Lib, and scratch/Loose.cs is in no project.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect } from "vitest";
import { EditorLink, type SolutionQuestion } from "../../src/agent/editor-link.ts";
import type { FoundLocations } from "../../src/agent/editor-tools.ts";
import type { EditorConnection } from "../../src/editor/rpc.ts";
import type { EditorServerRuntime } from "../../src/editor/server.ts";
import { withoutRepositoryVariables, workspaceOf } from "../../src/editor/workspace.ts";
import { TestEditorServer } from "../support/editor-server.ts";
import { test as base, castroNeovim } from "./fixtures.ts";

const FIXTURE = resolve(import.meta.dirname, "..", "fixtures", "csharp");
// Roslyn's first run installs it, and loading a solution takes a while.
const ROSLYN = { timeout: 240_000 };

/** The fixture as a folder named shop in the home folder, restored, with what to change in it first. */
function prepareShop(home: string, change: (shop: string) => void = () => {}, git = true): string {
	const shop = join(home, "shop");
	// Without the build output a restore or a Roslyn left in the fixture, which names the fixture's own paths.
	cpSync(FIXTURE, shop, {
		recursive: true,
		filter: (source) =>
			!relative(FIXTURE, source)
				.split(sep)
				.some((part) => part === "bin" || part === "obj"),
	});
	change(shop);
	if (git) {
		const env = {
			...withoutRepositoryVariables(process.env),
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_CONFIG_NOSYSTEM: "1",
		};
		execFileSync("git", ["-C", shop, "init", "-q"], { env });
		execFileSync("git", ["-C", shop, "add", "."], { env });
	}
	for (const project of [join("src", "App", "App.csproj"), join("tools", "Tool", "Tool.csproj")]) {
		execFileSync("dotnet", ["restore", "--nologo", project], {
			cwd: shop,
			env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1" },
			stdio: "ignore",
		});
	}
	return shop;
}

/** Remembers a solution for the shop's project, as an earlier choice would have. */
function rememberSolution(home: string, shop: string, solution: string): void {
	const { projectDir } = workspaceOf(shop, home);
	mkdirSync(projectDir, { recursive: true });
	writeFileSync(join(projectDir, "csharp.json"), JSON.stringify({ solution }));
}

/** The .NET folder of the dotnet on the PATH, as dotnet reports it. */
function dotnetRoot(): string {
	const listed = execFileSync("dotnet", ["--list-runtimes"], { encoding: "utf8" });
	const folder = /Microsoft\.NETCore\.App \S+ \[([^\]]+)\]/.exec(listed)?.[1];
	if (!folder) throw new Error(`dotnet lists no runtime:\n${listed}`);
	return resolve(folder, "..", "..");
}

const test = base.extend<{
	shopServer: (options?: {
		change?: (shop: string) => void;
		remember?: string;
		env?: Record<string, string>;
		git?: boolean;
	}) => Promise<TestEditorServer>;
}>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	shopServer: async ({}, use) => {
		const servers: TestEditorServer[] = [];
		await use(async ({ change, remember, env, git } = {}) => {
			const server = await TestEditorServer.start({
				...castroNeovim,
				env,
				cwd: "shop",
				prepareHome: (home) => {
					const shop = prepareShop(home, change, git);
					if (remember) rememberSolution(home, shop, remember);
				},
			});
			servers.push(server);
			return server;
		});
		for (const server of servers) await server.stop();
	},
});

function waitFor(editor: EditorConnection, condition: string, args: unknown[] = [], ms = 200_000) {
	return editor.request<boolean>("nvim_exec_lua", [
		`local args = { ... } return vim.wait(${ms}, function() ${condition} end, 200)`,
		args,
	]);
}

async function open(editor: EditorConnection, path: string): Promise<number> {
	await editor.request("nvim_command", [`edit ${path}`]);
	return editor.request<number>("nvim_get_current_buf");
}

/**
 * Waits for the Roslyn attached to a buffer to load a solution, and fails with what the editor server knows of why it
 * did not, since only a clean Mac has ever shown that.
 */
async function waitForSolution(server: TestEditorServer, editor: EditorConnection, buffer: number, solution: string) {
	if (await waitFor(editor, ROSLYN_TARGET, [buffer, solution])) return;
	throw new Error(`Roslyn did not load ${solution}:\n${await server.languageServersState(editor, buffer)}`);
}

/** The solution the Roslyn attached to a buffer loaded, relative to the shop. */
const ROSLYN_TARGET = `local client = vim.lsp.get_clients({ bufnr = args[1], name = 'roslyn' })[1]
	local target = client and require('roslyn.store').get(client.id)
	return target and vim.fs.basename(target) == args[2]`;

/** Attaches an editor, then answers every question with the item chooseItem picks, recording what was asked. */
async function attachEditorAnswering(server: TestEditorServer, editor: EditorConnection, chooseItem: string) {
	const attachedEditor = await server.connect();
	await attachedEditor.request("nvim_ui_attach", [80, 24, { ext_linegrid: true }]);
	// snacks.nvim makes its picker the one vim.ui.select shows when the first editor attaches, which must come first.
	expect(await waitFor(editor, "return vim.ui.select == Snacks.picker.select", [], 10_000)).toBe(true);
	await editor.request("nvim_exec_lua", [
		`local choose_item = ...
		_G.asked = {}
		vim.ui.select = function(items, opts, choose)
			local shown = vim.tbl_map(opts.format_item or tostring, items)
			table.insert(_G.asked, { prompt = opts.prompt, items = shown })
			for index, item in ipairs(items) do
				if shown[index]:find(choose_item, 1, true) then return choose(item, index) end
			end
			choose(nil)
		end`,
		[chooseItem],
	]);
	return attachedEditor;
}

/** An agent's connection to the editor server, outside herdr. */
function agentOf(server: TestEditorServer): EditorLink {
	return new EditorLink({
		workspace: server.workspace,
		home: server.home,
		herdrUse: async () => undefined,
		runtime: () => ({ home: server.home }) as EditorServerRuntime,
		onState: () => {},
		onSend: () => {},
		onEditAnswer: () => {},
	});
}

const asked = (editor: EditorConnection) =>
	editor.request<{ prompt: string; items: string[] }[]>("nvim_exec_lua", ["return _G.asked or {}", []]);

describe("C# solutions", () => {
	test(
		"are asked for the first time C# is needed, then loaded and remembered for the project",
		ROSLYN,
		async ({ shopServer }) => {
			const server = await shopServer();
			const editor = await server.connect();
			await attachEditorAnswering(server, editor, "App.slnx");
			const buffer = await open(editor, join(server.home, "shop", "src", "App", "Program.cs"));
			await waitForSolution(server, editor, buffer, "App.slnx");
			expect(await asked(editor)).toEqual([
				{
					prompt: "Which C# solution should shop load?",
					items: ["App.slnx (2 projects)", "Everything.sln (3 projects)", "Lib.slnf (1 project)"],
				},
			]);
			const { projectDir } = workspaceOf(join(server.home, "shop"), server.home);
			expect(JSON.parse(readFileSync(join(projectDir, "csharp.json"), "utf8"))).toEqual({ solution: "App.slnx" });
			expect(await editor.request("nvim_eval", ["luaeval(\"require('castro.csharp').status()\")"])).toBe(
				"C#: App.slnx ",
			);
			// Greet, called from App, is defined in Lib, which App.slnx loads too.
			const column = "System.Console.WriteLine(Lib.Greeter.G".length;
			const definedInLib = `local params = { textDocument = { uri = vim.uri_from_bufnr(args[1]) }, position = { line = 0, character = args[2] } }
				for _, response in pairs(vim.lsp.buf_request_sync(args[1], 'textDocument/definition', params, 10000) or {}) do
					for _, location in ipairs(response.result or {}) do
						if vim.fs.basename(vim.uri_to_fname(location.uri)) == 'Greeter.cs' and location.range.start.line == 4 then return true end
					end
				end
				return false`;
			expect(await waitFor(editor, definedInLib, [buffer, column])).toBe(true);
		},
	);

	test("are found outside git by a walk that skips build output and dependencies", ROSLYN, async ({ shopServer }) => {
		const server = await shopServer({
			git: false,
			change: (shop) => {
				for (const folder of ["bin", "obj", join("node_modules", "some-package"), "packages"]) {
					mkdirSync(join(shop, "src", "App", folder), { recursive: true });
					writeFileSync(join(shop, "src", "App", folder, "Skipped.sln"), "");
				}
				writeFileSync(
					join(shop, "tools", "Tool", "Tool.slnx"),
					'<Solution>\n  <Project Path="Tool.csproj" />\n</Solution>\n',
				);
			},
		});
		const editor = await server.connect();
		await attachEditorAnswering(server, editor, "none of them");
		await open(editor, join(server.home, "shop", "src", "App", "Program.cs"));
		expect(await waitFor(editor, "return #_G.asked > 0", [], 30_000)).toBe(true);
		expect(await asked(editor)).toEqual([
			{
				prompt: "Which C# solution should shop load?",
				items: [
					"App.slnx (2 projects)",
					"Everything.sln (3 projects)",
					"Lib.slnf (1 project)",
					"tools/Tool/Tool.slnx (1 project)",
				],
			},
		]);
	});

	test(
		"are asked for again when a C# file next comes into view, not at once, if dismissed",
		ROSLYN,
		async ({ shopServer }) => {
			const server = await shopServer();
			const editor = await server.connect();
			await attachEditorAnswering(server, editor, "none of them");
			await open(editor, join(server.home, "shop", "src", "App", "Program.cs"));
			expect(await waitFor(editor, "return #_G.asked > 0", [], 10_000)).toBe(true);
			expect(await waitFor(editor, "return #_G.asked > 1", [], 2000)).toBe(false);
			await open(editor, join(server.home, "shop", "src", "Lib", "Greeter.cs"));
			expect(await waitFor(editor, "return #_G.asked > 1", [], 10_000)).toBe(true);
			expect(await editor.request("nvim_exec_lua", ["return require('castro.csharp').current()", []])).toBe(null);
		},
	);

	test(
		"reuse the project's remembered solution without asking, also for files the agent opens",
		ROSLYN,
		async ({ shopServer }) => {
			const server = await shopServer({ remember: "Everything.sln" });
			const editor = await server.connect();
			const buffer = await open(editor, join(server.home, "shop", "tools", "Tool", "Thing.cs"));
			await waitForSolution(server, editor, buffer, "Everything.sln");
			// Roslyn's program finds .NET through DOTNET_ROOT, which the editor server's environment lacks here, as it does
			// wherever .NET is not where Microsoft's installer puts it, such as on CI.
			expect(
				await editor.request("nvim_exec_lua", [
					"return vim.lsp.get_clients({ name = 'roslyn' })[1].config.cmd_env.DOTNET_ROOT",
					[],
				]),
			).toBe(dotnetRoot());
		},
	);

	test("say why Roslyn cannot start when the dotnet on the PATH is too old for it", ROSLYN, async ({ shopServer }) => {
		const bin = realpathSync(mkdtempSync("/tmp/castro-dotnet-"));
		try {
			writeFileSync(
				join(bin, "dotnet"),
				'#!/bin/sh\necho "Microsoft.NETCore.App 8.0.20 [/opt/old-dotnet/shared/Microsoft.NETCore.App]"\n',
				{ mode: 0o755 },
			);
			const server = await shopServer({ remember: "App.slnx", env: { PATH: `${bin}:${process.env.PATH}` } });
			const editor = await server.connect();
			await editor.request("nvim_exec_lua", [
				"_G.notified = {} vim.notify = function(message) table.insert(_G.notified, message) end",
				[],
			]);
			const buffer = await open(editor, join(server.home, "shop", "src", "App", "Program.cs"));
			const problem = "Roslyn needs .NET 10 or newer, and the .NET at /opt/old-dotnet has only 8.0.20";
			expect(await waitFor(editor, "return require('castro.languages').state('roslyn') == 'failed'")).toBe(true);
			expect(await editor.request("nvim_exec_lua", ["return require('castro.languages').problem('roslyn')", []])).toBe(
				problem,
			);
			expect(await editor.request("nvim_exec_lua", ["return _G.notified", []])).toContain(problem);
			expect(
				await editor.request("nvim_exec_lua", [
					"return #vim.lsp.get_clients({ bufnr = ..., name = 'roslyn' })",
					[buffer],
				]),
			).toBe(0);
		} finally {
			rmSync(bin, { recursive: true, force: true });
		}
	});

	test(
		"say when Roslyn runs on a .NET whose bug crashes it, and start it all the same",
		ROSLYN,
		async ({ shopServer }) => {
			const bin = realpathSync(mkdtempSync("/tmp/castro-dotnet-"));
			try {
				// The dotnet on the PATH, listing its .NET 10 runtimes as 10.0.0, the first with the bug.
				const dotnet = execFileSync("/bin/sh", ["-c", "command -v dotnet"], { encoding: "utf8" }).trim();
				writeFileSync(
					join(bin, "dotnet"),
					`#!/bin/sh\nif [ "$1" = --list-runtimes ]; then\n  '${dotnet}' --list-runtimes | sed -E 's/^(Microsoft\\.NETCore\\.App) 10\\.0\\.[0-9]+ /\\1 10.0.0 /'\nelse\n  exec '${dotnet}' "$@"\nfi\n`,
					{ mode: 0o755 },
				);
				const server = await shopServer({ remember: "App.slnx", env: { PATH: `${bin}:${process.env.PATH}` } });
				const editor = await server.connect();
				await editor.request("nvim_exec_lua", [
					"_G.notified = {} vim.notify = function(message) table.insert(_G.notified, message) end",
					[],
				]);
				const buffer = await open(editor, join(server.home, "shop", "src", "App", "Program.cs"));
				expect(
					await waitFor(editor, "return #vim.lsp.get_clients({ bufnr = args[1], name = 'roslyn' }) > 0", [buffer]),
				).toBe(true);
				expect(await editor.request("nvim_exec_lua", ["return _G.notified", []])).toContainEqual(
					expect.stringMatching(
						/^Roslyn runs on \.NET 10\.0\.0 at \/\S+, whose bug crashes it now and then; Castro starts it again, and \.NET 10\.0\.10 or newer fixes it$/,
					),
				);
				// .NET rolls forward to the lowest release no older than Roslyn asks for, with its latest patch, never a preview.
				expect(
					await editor.request("nvim_exec_lua", [
						`local dotnet, required = require('castro.dotnet'), vim.version.parse('10.0.0')
						local listed = { { version = '9.0.4' }, { version = '10.0.0' }, { version = '10.0.15' }, { version = '10.1.2' }, { version = '11.0.0-preview.1' } }
						local chosen = dotnet.runtime_for(listed, required)
						local newer = dotnet.runtime_for({ { version = '12.0.0' }, { version = '11.0.2' } }, required)
						return { tostring(chosen), dotnet.crashes_roslyn(chosen), dotnet.crashes_roslyn(vim.version.parse('10.0.9')), tostring(newer) }`,
						[],
					]),
				).toEqual(["10.0.15", false, true, "11.0.2"]);
			} finally {
				rmSync(bin, { recursive: true, force: true });
			}
		},
	);

	test(
		"are not asked for when the workspace has one, and Roslyn's project mode serves one with none",
		ROSLYN,
		async ({ shopServer }) => {
			const one = await shopServer({
				change: (shop) => {
					for (const file of ["App.slnx", "Lib.slnf"]) rmSync(join(shop, file));
				},
			});
			const oneEditor = await one.connect();
			const buffer = await open(oneEditor, join(one.home, "shop", "src", "Lib", "Greeter.cs"));
			await waitForSolution(one, oneEditor, buffer, "Everything.sln");

			const none = await shopServer({
				change: (shop) => {
					for (const file of ["App.slnx", "Lib.slnf", "Everything.sln"]) rmSync(join(shop, file));
				},
			});
			const noneEditor = await none.connect();
			const greeter = await open(noneEditor, join(none.home, "shop", "src", "Lib", "Greeter.cs"));
			expect(
				await waitFor(noneEditor, "return #vim.lsp.get_clients({ bufnr = args[1], name = 'roslyn' }) > 0", [greeter]),
			).toBe(true);
			expect(await noneEditor.request("nvim_exec_lua", ["return require('castro.csharp').current()", []])).toBe(false);
		},
	);

	test(
		"switch with :CastroSolution, the loaded one listed first, which reloads Roslyn without holding up the editor server",
		ROSLYN,
		async ({ shopServer }) => {
			const server = await shopServer({ remember: "App.slnx" });
			const editor = await server.connect();
			const buffer = await open(editor, join(server.home, "shop", "src", "App", "Program.cs"));
			await waitForSolution(server, editor, buffer, "App.slnx");
			await attachEditorAnswering(server, editor, "Everything.sln");
			// How many Roslyns the switch left running as it returned: the one that loaded App.slnx, still stopping.
			await editor.request("nvim_exec_lua", [
				`local select = vim.ui.select
				vim.ui.select = function(items, opts, choose)
					select(items, opts, function(...)
						choose(...)
						_G.left_running = #vim.lsp.get_clients({ name = 'roslyn' })
					end)
				end`,
				[],
			]);
			await editor.request("nvim_command", ["CastroSolution"]);
			expect(await waitFor(editor, "return #_G.asked > 0", [], 30_000)).toBe(true);
			expect((await asked(editor))[0]?.items[0]).toBe("App.slnx (2 projects)");
			expect(await editor.request("nvim_exec_lua", ["return _G.left_running", []])).toBe(1);
			await waitForSolution(server, editor, buffer, "Everything.sln");
			const { projectDir } = workspaceOf(join(server.home, "shop"), server.home);
			expect(JSON.parse(readFileSync(join(projectDir, "csharp.json"), "utf8"))).toEqual({ solution: "Everything.sln" });
		},
	);

	test(
		"say when a file is outside the loaded solution, and offer one that holds it",
		ROSLYN,
		async ({ shopServer }) => {
			const server = await shopServer({ remember: "App.slnx" });
			const editor = await server.connect();
			await attachEditorAnswering(server, editor, "none of them");
			await open(editor, join(server.home, "shop", "tools", "Tool", "Thing.cs"));
			expect(await waitFor(editor, "return #_G.asked > 0", [], 30_000)).toBe(true);
			expect(await asked(editor)).toEqual([
				{
					prompt: "tools/Tool/Thing.cs is not in App.slnx; switch to a solution that holds it?",
					items: ["Everything.sln (3 projects)"],
				},
			]);
		},
	);

	test(
		"are asked for in the agent's pane when the agent's tools need C# first, which then say when a file is outside it",
		ROSLYN,
		async ({ shopServer }) => {
			const server = await shopServer();
			server.recordAsWorkspaceEditorServer();
			const questions: SolutionQuestion[] = [];
			const agent = agentOf(server);
			try {
				const shop = join(server.home, "shop");
				const found = await agent.request<FoundLocations>(
					"definition",
					{ path: join(shop, "src", "App", "Program.cs"), line: 1, symbol: "Greet", occurrence: null },
					{
						onSolution: async (question) => {
							questions.push(question);
							return question.solutions.find((solution) => solution.label.startsWith("App.slnx"))?.path;
						},
					},
				);
				expect(questions).toEqual([
					{
						prompt: "Which C# solution should shop load?",
						solutions: [
							{ path: join(shop, "App.slnx"), label: "App.slnx (2 projects)" },
							{ path: join(shop, "Everything.sln"), label: "Everything.sln (3 projects)" },
							{ path: join(shop, "Lib.slnf"), label: "Lib.slnf (1 project)" },
						],
					},
				]);
				expect(found.files).toMatchObject([{ path: join(shop, "src", "Lib", "Greeter.cs"), line: 5 }]);
				const { projectDir } = workspaceOf(shop, server.home);
				expect(JSON.parse(readFileSync(join(projectDir, "csharp.json"), "utf8"))).toEqual({ solution: "App.slnx" });

				await expect(
					agent.request("usages", {
						path: join(shop, "tools", "Tool", "Thing.cs"),
						line: 3,
						symbol: "Thing",
						occurrence: null,
					}),
				).rejects.toThrow(
					"tools/Tool/Thing.cs is not in the loaded solution, App.slnx; it is in Everything.sln, which you can switch to in the editor",
				);
			} finally {
				await agent.stop();
			}
		},
	);

	test(
		"are asked for in another agent's pane when the agent asked first quits without answering",
		ROSLYN,
		async ({ shopServer }) => {
			const server = await shopServer();
			server.recordAsWorkspaceEditorServer();
			const program = {
				path: join(server.home, "shop", "src", "App", "Program.cs"),
				line: 1,
				symbol: "Greet",
				occurrence: null,
			};
			const first = agentOf(server);
			const second = agentOf(server);
			try {
				const { promise: asked, resolve } = Promise.withResolvers<void>();
				// Asked, and never answering until it quits.
				first
					.request("definition", program, {
						onSolution: () => {
							resolve();
							return new Promise(() => {});
						},
					})
					.catch(() => {});
				await asked;
				await first.stop();
				const questions: SolutionQuestion[] = [];
				await expect(
					second.request("definition", program, {
						onSolution: async (question) => {
							questions.push(question);
							return undefined;
						},
					}),
				).rejects.toThrow("No C# solution was chosen");
				expect(questions).toHaveLength(1);
			} finally {
				await first.stop();
				await second.stop();
			}
		},
	);
});
