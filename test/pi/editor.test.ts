// castro editor, installed as you would install Castro, in a terminal.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as base, describe, expect, inject } from "vitest";
import { EditorConnection } from "../../src/editor/rpc.ts";
import { editorServerPaths, isRecordedServerLive, liveEditorServers, readRecord } from "../../src/editor/server.ts";
import { workspaceOf } from "../../src/editor/workspace.ts";
import { CastroSandbox } from "../support/sandbox.ts";
import { seedEditorPlugins } from "../support/seed-editor-plugins.ts";
import { TerminalSession } from "../support/terminal.ts";

const castroPackage = inject("castroPackage");

const test = base.extend<{ sandbox: CastroSandbox }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	sandbox: async ({}, use) => {
		const sandbox = new CastroSandbox(castroPackage);
		await use(sandbox);
		for (const record of liveEditorServers(sandbox.home)) process.kill(record.pid, "SIGKILL");
		await sandbox.dispose();
	},
});

/** Installs castro into the sandbox's home, as you would, and returns the environment of a shell that has it. */
async function install(sandbox: CastroSandbox): Promise<Record<string, string>> {
	const env = {
		PATH: `${join(sandbox.home, ".local", "bin")}:${process.env.PATH}`,
		CASTRO_NODE_MIRROR: inject("nodeMirror"),
		CASTRO_NEOVIM_MIRROR: inject("neovimMirror"),
	};
	await seedEditorPlugins(sandbox.home, castroPackage);
	const installed = await sandbox.run(["update", "--from", castroPackage], { env, timeoutMs: 120_000 });
	expect(installed.status, installed.stderr).toBe(0);
	return { ...sandbox.env, ...env };
}

function openEditor(sandbox: CastroSandbox, env: Record<string, string>, args: string[] = []): TerminalSession {
	return TerminalSession.start(join(sandbox.home, ".local", "bin", "castro"), ["editor", ...args], {
		cwd: sandbox.cwd,
		env,
	});
}

async function attachedEditors(socket: string): Promise<number> {
	const connection = await EditorConnection.connect(socket);
	try {
		return (await connection.request<unknown[]>("nvim_list_uis")).length;
	} finally {
		await connection.close();
	}
}

describe("castro editor", () => {
	test("attaches to the workspace's editor server, which outlives the editor until it is stopped", {
		timeout: 180_000,
	}, async ({ sandbox }) => {
		const env = await install(sandbox);
		const paths = editorServerPaths(workspaceOf(sandbox.cwd, sandbox.home).root, sandbox.home);

		const editor = openEditor(sandbox, env);
		try {
			await editor.waitForScreen(/All\s*$/m, 30_000);
			const record = readRecord(paths.record);
			if (!record) throw new Error("castro editor started no editor server");
			expect(await attachedEditors(record.socket)).toBe(1);

			// :q in the last window closes the editor, not the editor server.
			editor.write(":q\r");
			expect((await editor.waitForExit()).exitCode).toBe(0);
			expect(isRecordedServerLive(record)).toBe(true);
			expect(await attachedEditors(record.socket)).toBe(0);

			const again = openEditor(sandbox, env);
			try {
				await again.waitForScreen(/All\s*$/m, 30_000);
				expect(readRecord(paths.record)?.pid).toBe(record.pid);
				again.write(":CastroStop\r");
				await again.waitForExit();
				expect(isRecordedServerLive(record)).toBe(false);
				expect(liveEditorServers(sandbox.home)).toEqual([]);
			} finally {
				again.dispose();
			}
		} finally {
			editor.dispose();
		}
	});

	test("opens a file at its line and column first, relative to the folder it runs in", {
		timeout: 180_000,
	}, async ({ sandbox }) => {
		const env = await install(sandbox);
		mkdirSync(join(sandbox.cwd, "src"));
		writeFileSync(
			join(sandbox.cwd, "src", "long.txt"),
			Array.from({ length: 100 }, (_, index) => `row ${index + 1}`).join("\n"),
		);
		const editor = openEditor(sandbox, env, ["src/long.txt:70:3"]);
		try {
			await editor.waitForScreen("row 70", 30_000);
			const record = readRecord(editorServerPaths(workspaceOf(sandbox.cwd, sandbox.home).root, sandbox.home).record);
			if (!record) throw new Error("castro editor started no editor server");
			const connection = await EditorConnection.connect(record.socket);
			try {
				expect(await connection.request("nvim_exec_lua", ["return vim.fn.expand('%:.')", []])).toBe("src/long.txt");
				expect(await connection.request("nvim_win_get_cursor", [0])).toEqual([70, 2]);
			} finally {
				await connection.close();
			}
			editor.write(":CastroStop\r");
			await editor.waitForExit();
		} finally {
			editor.dispose();
		}
	});
});
