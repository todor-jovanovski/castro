// The debugger in the editor server on the languages that build a program, Go through Delve and Rust through CodeLLDB:
// their apps' runs, and go test and cargo test run under the debugger. They attach through macOS's debugserver, which
// asks for your password unless developer tools access is on, as on GitHub's Macs, so these run only where it is.
import { spawnSync } from "node:child_process";
import { cpSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import type { DebugEvent } from "../../src/agent/debug-format.ts";
import { test } from "./debug-agent.ts";
import { FakeRun, FIXTURES, hits, lastOrder, printed, probed, SLOW, started, underDebugger } from "./debug-apps.ts";

/** Whether macOS lets a debugger attach without asking, as Delve and CodeLLDB need for their tests. */
const developerTools =
	spawnSync("/usr/sbin/DevToolsSecurity", ["-status"], { encoding: "utf8" }).stdout?.includes("enabled") ?? false;
const installed = (program: string, args: string[]) => spawnSync(program, args).status === 0;

/** A fixture's folder in the workspace, built with build, by its real path. */
function built(home: string, fixture: string, build: string[]): string {
	const dir = join(home, fixture);
	cpSync(join(FIXTURES, fixture), dir, { recursive: true });
	const real = realpathSync(dir);
	const result = spawnSync(build[0] ?? "", build.slice(1), { cwd: real, encoding: "utf8" });
	expect(result.status, result.stdout + result.stderr).toBe(0);
	return real;
}

for (const language of [
	{
		name: "Go",
		kind: "go",
		ready: installed("go", ["version"]),
		fixture: "go",
		// As a debug build is built, without optimizations, so Delve reads every variable.
		build: ["go", "build", "-gcflags=all=-N -l", "-o", "orders", "."],
		program: "orders",
		file: "orders.go",
		text: "discount = 0.1",
		order: ["ID", "Customer", "Lines"],
		frame: "main.Total",
		test: "go test ./...",
	},
	{
		name: "Rust",
		kind: "native",
		ready: installed("cargo", ["--version"]),
		fixture: "rust",
		build: ["cargo", "build", "-q"],
		program: "target/debug/orders",
		file: "src/main.rs",
		text: "let discount = if order.id % 3 == 0 { 0.1 } else { 0.0 };",
		order: ["id", "customer", "lines"],
		frame: "orders::total",
		test: "cargo test -q",
	},
] as const) {
	describe.runIf(developerTools && language.ready)(`the debugger, on ${language.name}`, () => {
		test(
			`attaches to a run's ${language.name} program as it runs, probes a line, and leaves it running as it detaches`,
			SLOW,
			async ({ editorServer, agent }) => {
				const dir = built(editorServer.home, language.fixture, [...language.build]);
				const file = join(dir, language.file);
				const run = new FakeRun(editorServer.home, () =>
					started("/bin/sh", ["-c", `'${join(dir, language.program)}'; true`], dir, file),
				);
				try {
					const app = run.start(editorServer.home);
					await printed(app, "order 1 ");
					const attached = await agent.debug<{ attachment: { targets: { kind: string; state: string }[] } }>({
						action: "attach",
						run: { name: "orders", dir: run.dir },
					});
					expect(attached.attachment.targets, agent.diagnosis()).toEqual([
						expect.objectContaining({ kind: language.kind, state: "attached" }),
					]);
					await agent.debug({
						action: "probe",
						path: file,
						line: app.line(language.text),
						text: language.text,
						hits: 2,
					});
					const found = (await agent.until(hits("p1"), 2)) as Extract<DebugEvent, { kind: "hit" }>[];
					for (const hit of found) {
						const order = hit.values.find((value) => value.name === "order");
						expect(order?.children?.map((child) => child.name)).toEqual(expect.arrayContaining([...language.order]));
						expect(hit.values.find((value) => value.name === "amount")).toBeDefined();
						expect(hit.frames[0]).toMatchObject({ name: expect.stringContaining(language.frame) });
					}
					const detached = await agent.debug<{ detached: string[] }>({ action: "detach", run: { dir: run.dir } });
					expect(detached.detached).toEqual(["orders"]);
					const before = lastOrder(app);
					await new Promise((resolve) => setTimeout(resolve, 500));
					expect(lastOrder(app)).toBeGreaterThan(before);
				} finally {
					run.close();
				}
			},
		);

		test(
			`${language.test}: each test program starts stopped, and the debugger records the probe's hit`,
			SLOW,
			async ({ editorServer, agent }) => {
				const text = language.kind === "go" ? "discount := 0.0" : language.text;
				const cwd = await probed(editorServer, agent, language.fixture, language.file, text);
				const run = await underDebugger(agent, language.test, cwd);
				expect(run.followed.processes, `${run.output}\n${agent.diagnosis()}`).toEqual([
					expect.objectContaining({ kind: language.kind, attached: true }),
				]);
				expect(run.code, run.output).toBe(0);
				expect(run.output).not.toContain("[castro]");
				const [hit] = (await agent.until(hits("p1"))) as Extract<DebugEvent, { kind: "hit" }>[];
				expect(hit?.values.find((value) => value.name === "amount")?.value).toContain("7");
			},
		);
	});
}
