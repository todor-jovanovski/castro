import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type DiscoverOptions, discover } from "./discover.ts";
import { parseJsonc } from "./jsonc.ts";
import { makeTargets } from "./sources/make.ts";
import type { CommandOutput, Run } from "./sources/run-command.ts";

const folders: string[] = [];
afterEach(() => {
	for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function checkout(files: Record<string, string>, git = true): { root: string; projectDir: string } {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "castro-runs-")));
	folders.push(root);
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), content);
	}
	if (git) execFileSync("git", ["init", "-q", root]);
	const projectDir = join(root, ".project");
	return { root, projectDir };
}

/** just and docker as discovery would run them, answering from what each test gives. */
function tools(answers: Record<string, Partial<CommandOutput>>): Run {
	return async (program, args) => {
		const answer = answers[program];
		if (!answer) return { code: null, stdout: "", stderr: `${program}: not found`, missing: true };
		return { code: 0, stdout: "", stderr: "", missing: false, ...answer, ...(args.length < 0 ? {} : {}) };
	};
}

function options(projectDir: string, run: Run = tools({})): DiscoverOptions {
	return { projectDir, env: { HOME_THING: "home" }, run };
}

describe("discover", () => {
	it("finds launch profiles, npm scripts and Makefile targets, each named after where it comes from", async () => {
		const { root, projectDir } = checkout({
			"src/Api/Api.csproj": "<Project />",
			"src/Api/Properties/launchSettings.json": JSON.stringify({
				profiles: {
					https: {
						commandName: "Project",
						applicationUrl: "https://localhost:7001;http://localhost:5001",
						environmentVariables: { ASPNETCORE_ENVIRONMENT: "Development" },
					},
					"IIS Express": { commandName: "IISExpress" },
				},
			}),
			"package.json": JSON.stringify({ scripts: { dev: "vite", predev: "echo", build: "tsc", prepare: "husky" } }),
			"package-lock.json": "{}",
			"web/package.json": JSON.stringify({ scripts: { dev: "next dev" }, packageManager: "pnpm@9.0.0" }),
			Makefile: "build:\n\tgo build\n.PHONY: build test\ntest: build\n\tgo test\n",
		});
		const discovery = await discover(root, options(projectDir));
		const byName = Object.fromEntries(discovery.configurations.map((each) => [each.name, each]));
		expect(Object.keys(byName).sort()).toEqual([
			"dotnet:Api/https",
			"make:build",
			"make:test",
			"npm:build",
			"npm:dev",
			"npm:web/dev",
		]);
		expect(byName["dotnet:Api/https"]).toMatchObject({
			command: "dotnet run --project Api.csproj --launch-profile https",
			cwd: join(root, "src/Api"),
			env: { ASPNETCORE_ENVIRONMENT: "Development" },
			ready: { url: "http://localhost:5001" },
			source: "src/Api/Properties/launchSettings.json",
		});
		expect(byName["npm:dev"]).toMatchObject({ command: "npm run dev", cwd: root });
		expect(byName["npm:web/dev"]).toMatchObject({ command: "pnpm run dev", cwd: join(root, "web") });
		expect(byName["make:test"]).toMatchObject({ command: "make test", cwd: root });
		expect(discovery.problems).toEqual([]);
	});

	it("reads VS Code's tasks and launch configurations, with their variables, dependencies and compounds", async () => {
		const { root, projectDir } = checkout({
			".vscode/tasks.json": `{
				// A comment, as VS Code's files have them
				"version": "2.0.0",
				"tasks": [
					{ "label": "build", "type": "shell", "command": "dotnet build", "args": ["\${workspaceFolder}/App.sln"] },
					{
						"label": "watch", "type": "shell", "command": "npm run watch", "isBackground": true,
						"problemMatcher": { "background": { "beginsPattern": "Starting", "endsPattern": "Watching for changes" } },
						"dependsOn": ["build"],
					},
					{ "label": "open", "type": "shell", "command": "open \${file}" },
				],
			}`,
			".vscode/launch.json": `{
				"configurations": [
					{ "name": "API", "type": "coreclr", "request": "launch", "program": "\${workspaceFolder}/bin/Api.dll", "preLaunchTask": "build",
					  "env": { "MODE": "\${env:HOME_THING}" }, "serverReadyAction": { "pattern": "Now listening on: (https?://\\\\S+)" } },
					{ "name": "Server", "type": "node", "request": "launch", "program": "server.js", "args": ["--port", "3000"] },
					{ "name": "Attach", "type": "coreclr", "request": "attach" },
					{ "name": "Flask", "type": "debugpy", "request": "launch", "module": "flask", "args": ["run", "--port", "5001"] },
					{ "name": "Script", "type": "python", "request": "launch", "program": "\${workspaceFolder}/tool.py", "python": "/opt/py/bin/python3" },
					{ "name": "Go API", "type": "go", "request": "launch", "mode": "auto", "program": "./cmd/api", "buildFlags": "-tags=dev" },
					{ "name": "Go tests", "type": "go", "request": "launch", "mode": "test", "program": "./store", "args": ["-test.run", "TestSave"] },
					{ "name": "Rust", "type": "lldb", "request": "launch", "cargo": { "args": ["build", "--bin=app"] }, "args": ["serve"] },
					{ "name": "Native", "type": "cppdbg", "request": "launch", "program": "\${workspaceFolder}/build/app" },
				],
				"compounds": [{ "name": "Both", "configurations": ["API", "Server"] }],
			}`,
		});
		const discovery = await discover(root, options(projectDir));
		const byName = Object.fromEntries(discovery.configurations.map((each) => [each.name, each]));
		expect(byName["task:build"]?.command).toBe(`dotnet build ${join(root, "App.sln")}`);
		expect(byName["task:watch"]).toMatchObject({ after: ["task:build"], ready: { log: "Watching for changes" } });
		expect(byName["task:open"]).toBeUndefined();
		expect(byName["launch:API"]).toMatchObject({
			command: `dotnet ${join(root, "bin/Api.dll")}`,
			after: ["task:build"],
			env: { MODE: "home" },
			ready: { log: "Now listening on: (https?://\\S+)" },
		});
		expect(byName["launch:Server"]?.command).toBe("node server.js --port 3000");
		expect(byName["launch:Attach"]).toBeUndefined();
		expect(byName["launch:Flask"]?.command).toBe("python3 -m flask run --port 5001");
		expect(byName["launch:Script"]?.command).toBe(`/opt/py/bin/python3 ${join(root, "tool.py")}`);
		expect(byName["launch:Go API"]?.command).toBe("go run -tags=dev ./cmd/api");
		expect(byName["launch:Go tests"]?.command).toBe("go test ./store -args -test.run TestSave");
		expect(byName["launch:Rust"]?.command).toBe("cargo run --bin=app -- serve");
		expect(byName["launch:Native"]?.command).toBe(join(root, "build/app"));
		expect(discovery.groups).toEqual([
			{ name: "launch:Both", source: ".vscode/launch.json", runs: ["launch:API", "launch:Server"] },
		]);
		expect(discovery.problems).toEqual([`task:open is left out: it uses \${file}, which Castro has no value for`]);
	});

	it("reads justfiles and compose files through just and docker, and says when either is missing", async () => {
		const { root, projectDir } = checkout({ justfile: "build:\n  echo\n", "db/compose.yaml": "services: {}\n" });
		const run = tools({
			just: {
				stdout: JSON.stringify({
					recipes: {
						build: { name: "build", private: false, attributes: [], parameters: [] },
						deploy: {
							name: "deploy",
							private: false,
							attributes: [],
							parameters: [{ kind: "singular", default: null }],
						},
						_helper: { name: "_helper", private: true, attributes: [], parameters: [] },
					},
				}),
			},
			docker: { stdout: "postgres\nredis\n" },
		});
		const discovery = await discover(root, options(projectDir, run));
		expect(discovery.configurations.map((each) => [each.name, each.command])).toEqual([
			["compose:db/postgres", "docker compose up postgres"],
			["compose:db/redis", "docker compose up redis"],
			["just:build", `just --justfile ${join(root, "justfile")} build`],
		]);
		const without = await discover(root, options(projectDir));
		expect(without.configurations).toEqual([]);
		expect(without.problems).toEqual([
			"db/compose.yaml is left out: docker is not installed",
			"justfile is left out: just is not installed",
		]);
	});

	it("leaves out what git ignores, and node_modules, and walks a folder outside git", async () => {
		const files = {
			".gitignore": "ignored/\n",
			"ignored/package.json": JSON.stringify({ scripts: { dev: "x" } }),
			"node_modules/lib/package.json": JSON.stringify({ scripts: { dev: "x" } }),
			"app/package.json": JSON.stringify({ scripts: { start: "node ." } }),
		};
		const inGit = checkout(files);
		expect((await discover(inGit.root, options(inGit.projectDir))).configurations.map((each) => each.name)).toEqual([
			"npm:app/start",
		]);
		const outside = checkout(files, false);
		expect(
			(await discover(outside.root, options(outside.projectDir))).configurations.map((each) => each.name).sort(),
		).toEqual(["npm:app/start", "npm:ignored/dev"]);
	});

	it("names .NET projects that share a name after their folders", async () => {
		const profile = JSON.stringify({ profiles: { http: { commandName: "Project" } } });
		const { root, projectDir } = checkout({
			"a/Api/Api.csproj": "",
			"a/Api/Properties/launchSettings.json": profile,
			"b/Api/Api.csproj": "",
			"b/Api/Properties/launchSettings.json": profile,
		});
		const names = (await discover(root, options(projectDir))).configurations.map((each) => each.name).sort();
		expect(names).toEqual(["dotnet:a/Api/http", "dotnet:b/Api/http"]);
	});

	it("takes the run file's additions and runs of its own, the private file's over the committed one's", async () => {
		const { root, projectDir } = checkout({
			"package.json": JSON.stringify({ scripts: { dev: "vite" } }),
			".castro/runs.toml": [
				"[runs.api]",
				'command = "dotnet run"',
				'cwd = "src/Api"',
				"[runs.worker]",
				'command = "node worker.js"',
			].join("\n"),
		});
		mkdirSync(projectDir, { recursive: true });
		writeFileSync(
			join(projectDir, "runs.toml"),
			[
				'[runs."npm:dev"]',
				"ready = { port = 5173 }",
				'after = ["api"]',
				"[runs.api]",
				'command = "dotnet watch"',
				'ready = "Now listening"',
				"[groups.web]",
				'runs = ["api", "npm:dev", "missing"]',
				'[runs."npm:gone"]',
				"ready = { port = 1 }",
			].join("\n"),
		);
		const discovery = await discover(root, options(projectDir));
		const byName = Object.fromEntries(discovery.configurations.map((each) => [each.name, each]));
		expect(byName["npm:dev"]).toMatchObject({ command: "npm run dev", ready: { port: 5173 }, after: ["api"] });
		expect(byName.api).toMatchObject({ command: "dotnet watch", cwd: root, ready: { log: "Now listening" } });
		expect(byName.worker).toMatchObject({ command: "node worker.js", source: ".castro/runs.toml" });
		expect(discovery.groups).toEqual([
			{ name: "web", source: join(projectDir, "runs.toml"), runs: ["api", "npm:dev", "missing"] },
		]);
		expect(discovery.problems).toEqual([
			`${join(projectDir, "runs.toml")}: [runs."npm:gone"] names no discovered run configuration; a run of the run file's own has a name without a source, as api`,
			"The group web starts missing, which is no run configuration",
		]);
	});

	it("names a run file's mistakes, with the line of one it cannot read, and uses the rest", async () => {
		const { root, projectDir } = checkout({ ".castro/runs.toml": "[runs.api\ncommand = 1\n" });
		mkdirSync(projectDir, { recursive: true });
		writeFileSync(
			join(projectDir, "runs.toml"),
			[
				"[runs.web]",
				'command = "npm start"',
				"ready = { port = 0 }",
				"[runs.ok]",
				'command = "true"',
				"colour = 1",
			].join("\n"),
		);
		const discovery = await discover(root, options(projectDir));
		expect(discovery.configurations.map((each) => each.name)).toEqual(["ok"]);
		expect(discovery.problems).toEqual([
			expect.stringMatching(/^\.castro\/runs\.toml could not be read at line 1: /),
			`${join(projectDir, "runs.toml")}: [runs.web] ready is not a log line's pattern, or a table with log, port or url`,
			`${join(projectDir, "runs.toml")}: [runs.ok] has colour, which a run does not take`,
		]);
	});
});

describe("makeTargets", () => {
	it("takes explicit rules' targets, leaving out special targets, patterns, variables and assignments", () => {
		const makefile = [
			"VERSION := 1",
			"export PATH := $(PATH)",
			"URL = http://example.com",
			".PHONY: all",
			"all: build test",
			"build test::",
			"%.o: %.c",
			"$(BIN): main.go",
			"\tcc -o $@ $^",
			"define recipe",
			"inner: target",
			"endef",
			"deploy: VAR = value",
			"lint: \\",
			"  continued: line",
		].join("\n");
		expect(makeTargets(makefile)).toEqual(["all", "build", "test", "deploy", "lint"]);
	});
});

describe("phone apps", () => {
	const mauiProject = (frameworks: string) => `<Project Sdk="Microsoft.NET.Sdk">
	<PropertyGroup>
		<TargetFrameworks>${frameworks}</TargetFrameworks>
		<TargetFrameworks Condition="$([MSBuild]::IsOSPlatform('windows'))">$(TargetFrameworks);net10.0-windows10.0.19041.0</TargetFrameworks>
		<OutputType>Exe</OutputType>
		<UseMaui>true</UseMaui>
	</PropertyGroup>
</Project>`;

	it("gives a MAUI app a run on each phone platform it builds for, the newest .NET's, and leaves its Windows profiles out", async () => {
		const { root, projectDir } = checkout({
			"src/App/App.csproj": mauiProject("net9.0-android;net10.0-android;net10.0-ios;net10.0-maccatalyst"),
			"src/App/Properties/launchSettings.json": JSON.stringify({
				profiles: { "Windows Machine": { commandName: "Project", nativeDebugging: false } },
			}),
			"src/Lib/Lib.csproj":
				"<Project><PropertyGroup><TargetFrameworks>net10.0-android;net10.0-ios</TargetFrameworks></PropertyGroup></Project>",
		});
		const discovery = await discover(root, options(projectDir));
		expect(discovery.configurations).toEqual([
			{
				name: "dotnet:App/android",
				source: "src/App/App.csproj",
				command: "castro __phone-run android --project App.csproj --framework net10.0-android",
				cwd: join(root, "src/App"),
				env: {},
				after: [],
				ready: { log: "^\\[castro\\] .* runs on " },
				phone: { platform: "android", project: "App.csproj", framework: "net10.0-android" },
			},
			expect.objectContaining({
				name: "dotnet:App/ios",
				command: "castro __phone-run ios --project App.csproj --framework net10.0-ios",
			}),
		]);
		expect(discovery.problems).toEqual([]);
	});

	it("follows target frameworks set in Directory.Build.props, and takes the device the run file names", async () => {
		const { root, projectDir } = checkout({
			"Directory.Build.props":
				"<Project><PropertyGroup><PhoneFrameworks>net10.0-android</PhoneFrameworks></PropertyGroup></Project>",
			"App/App.csproj": mauiProject("$(PhoneFrameworks)"),
			".castro/runs.toml":
				'[runs."dotnet:App/android"]\ndevice = "Pixel 9"\n\n[runs.api]\ncommand = "x"\ndevice = "Pixel 9"\n',
		});
		const discovery = await discover(root, options(projectDir));
		expect(discovery.configurations.find((each) => each.name === "dotnet:App/android")).toMatchObject({
			command: "castro __phone-run android --project App.csproj --framework net10.0-android --device 'Pixel 9'",
			phone: { device: "Pixel 9" },
		});
		expect(discovery.problems).toEqual([
			".castro/runs.toml: [runs.api] sets device, which only a phone app's discovered run takes",
		]);
	});
});

describe("parseJsonc", () => {
	it("reads comments and trailing commas, and leaves strings that hold them whole", () => {
		expect(parseJsonc('{\n // one\n "a": "http://x", /* two */ "b": [1, 2,],\n "c": "/* not */",\n}')).toEqual({
			a: "http://x",
			b: [1, 2],
			c: "/* not */",
		});
	});
});
