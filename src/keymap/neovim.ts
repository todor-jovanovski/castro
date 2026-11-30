// The editor section in Neovim: Castro writes it as a key file in Neovim's notation, which castro.keymap
// (nvim/lua/castro/keymap.lua) maps in every mode, in each editor server as it starts and again whenever castro keys
// reloads it. Castro's own Neovim lists the keys Neovim and Castro's plugins use, which editor and global shortcuts
// may take only on purpose.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { neovimEnvironment, neovimInit } from "../editor/neovim-environment.ts";
import { runNeovim } from "../editor/plugins.ts";
import { EditorConnection } from "../editor/rpc.ts";
import { liveEditorServers } from "../editor/server.ts";
import { fromNeovimKey, keyId, neovimKeys } from "./keys.ts";
import type { Keymap, TakenKey } from "./resolve.ts";

/** The key file castro.keymap reads. */
export interface EditorKeyFile {
	/** Each editor action, with its keys in Neovim's notation and as the keymap writes them, for Find action. */
	actions: { name: string; description: string; keys: string[]; shortcuts: string[] }[];
}

export function editorKeyFile(keymap: Keymap): string {
	const file: EditorKeyFile = {
		actions: keymap.actions
			.filter((action) => action.section === "editor")
			.map((action) => ({
				name: action.name,
				description: action.description,
				keys: action.keys.flatMap((bound) => neovimKeys(bound.key)),
				shortcuts: action.keys.map((bound) => keyId(bound.key)),
			})),
	};
	return `${JSON.stringify(file, null, "\t")}\n`;
}

/** Castro's own Neovim, as a version of Castro runs it. */
export interface CastroNeovim {
	neovim: string;
	/** The folder holding the configuration as nvim/: the installed version. */
	configHome: string;
	plugins: string;
}

/**
 * The keys Neovim and Castro's plugins use in any mode, as Castro's own Neovim lists them, with data, state and cache
 * of its own, so it never writes the ShaDa file running editor servers share.
 */
export async function neovimTakenKeys(castro: CastroNeovim, env: NodeJS.ProcessEnv): Promise<TakenKey[]> {
	const work = mkdtempSync(join(tmpdir(), "castro-keys-"));
	try {
		const output = join(work, "keys.json");
		await runNeovim(
			castro.neovim,
			neovimEnvironment(
				env,
				{ configHome: castro.configHome, plugins: castro.plugins, editorHome: join(work, "editor") },
				"list-keys",
				{ output },
			),
			{
				args: ["--headless", "-u", neovimInit(castro.configHome)],
				timeoutMs: 60_000,
				what: "Listing the keys Neovim uses",
			},
		);
		const listed = JSON.parse(readFileSync(output, "utf8")) as { lhs: string; by: string }[];
		return listed.flatMap(({ lhs, by }) => {
			const key = fromNeovimKey(lhs);
			return key ? [{ key, by }] : [];
		});
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

const RELOAD_TIMEOUT_MS = 5000;

/**
 * Has every running editor server map the editor section again; one that does not answer in a few seconds, as when
 * it is busy, keeps its keys until it next starts. Editor servers of versions without castro.keymap are left alone.
 */
export async function reloadEditorServers(home: string): Promise<{ reloaded: number; failed: string[] }> {
	let reloaded = 0;
	const failed: string[] = [];
	await Promise.all(
		liveEditorServers(home).map(async (server) => {
			let timer: NodeJS.Timeout | undefined;
			const timeout = new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error(`no answer in ${RELOAD_TIMEOUT_MS / 1000} s`)), RELOAD_TIMEOUT_MS);
			});
			const connecting = EditorConnection.connect(server.socket);
			let connection: EditorConnection | undefined;
			try {
				connection = await Promise.race([connecting, timeout]);
				const answer = await Promise.race([
					connection.request("nvim_exec_lua", [
						"local ok, keymap = pcall(require, 'castro.keymap') if ok then return keymap.load() end return false",
						[],
					]),
					timeout,
				]);
				if (answer !== false) reloaded++;
			} catch (error) {
				failed.push(`${server.workspace}: ${(error as Error).message}`);
			} finally {
				clearTimeout(timer);
				// A connection made after giving up on it is closed as it arrives.
				if (connection) await connection.close();
				else connecting.then((late) => late.close()).catch(() => {});
			}
		}),
	);
	return { reloaded, failed };
}
