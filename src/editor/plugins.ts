// Castro's Neovim plugins, installed once per plugin lockfile into ~/.castro/install/nvim-plugins/<id> and shared by
// the installed versions with that lockfile (ADR-0018): the plugins vim.pack's lockfile pins, the files plugins would
// download for themselves, and Tree-sitter parsers compiled from sources the tool lockfile pins. The id covers
// everything the folder's contents depend on.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { lock } from "proper-lockfile";
import { currentPlatform, downloadVerified } from "../setup/runtimes.ts";
import {
	type NeovimFolders,
	type NeovimMode,
	type NeovimSettings,
	neovimEnvironment,
	neovimInit,
} from "./neovim-environment.ts";
import { ensureTool, type ToolInstaller } from "./tools/install.ts";
import { readToolLockfile, type ToolLockfile, toolLockfilePath } from "./tools/lockfile.ts";

/** vim.pack's lockfile, inside a config home. */
export function pluginLockfile(configHome: string): string {
	return join(configHome, "nvim", "nvim-pack-lock.json");
}

/** Where a plugin's own folder is inside a plugin folder. */
export function pluginDir(plugins: string, plugin: string): string {
	return join(plugins, "nvim", "site", "pack", "core", "opt", plugin);
}

/** Where compiled parsers and their queries are inside a plugin folder. */
export function parserSite(plugins: string): string {
	return join(plugins, "nvim", "site");
}

/**
 * The id of the plugin folder for a configuration, on the Neovim that installs and loads it: its plugin lockfile, and
 * what the tool lockfile pins for the folder, which is the parsers' sources, the tree-sitter CLI that compiles them
 * and the files plugins would download for themselves.
 */
export function editorPluginsId(neovimVersion: string, configHome: string): string {
	const tools = readToolLockfile(configHome);
	const hash = createHash("sha256");
	hash.update(`neovim ${neovimVersion}\n`);
	hash.update(readFileSync(pluginLockfile(configHome)));
	hash.update(
		JSON.stringify({
			parsers: tools.parsers,
			pluginFiles: tools.pluginFiles,
			treeSitter: tools.tools["tree-sitter-cli"],
		}),
	);
	return hash.digest("hex").slice(0, 16);
}

export interface PluginInstaller extends Omit<ToolInstaller, "log"> {
	/** The Neovim to install with. */
	neovim: string;
	/** The configuration to install for; installing must not change its lockfiles. */
	configHome: string;
	log?: (line: string) => void;
}

/**
 * Installs a configuration's plugins, plugin files and configured parsers into target, in stagingDir first, so target
 * only ever holds a complete install. The caller holds the lock that guards target's folder.
 */
export async function installEditorPlugins(
	installer: PluginInstaller,
	target: string,
	stagingDir: string,
): Promise<void> {
	const { configHome } = installer;
	if (existsSync(target)) return;
	installer.log?.("Installing Castro's Neovim plugins");
	mkdirSync(stagingDir, { recursive: true });
	const staging = mkdtempSync(join(stagingDir, "nvim-plugins-"));
	const lockfiles = [pluginLockfile(configHome), toolLockfilePath(configHome)].map((path) => readFileSync(path));
	try {
		const plugins = join(staging, "plugins");
		await clonePlugins(configHome, plugins);
		await runStep(installer, { plugins, editorHome: join(staging, "editor") }, "install-plugins", {});
		const tools = readToolLockfile(configHome);
		await placePluginFiles(tools, plugins);
		await compileParsers(installer, plugins, []);
		const changed = [pluginLockfile(configHome), toolLockfilePath(configHome)].some(
			(path, index) => !readFileSync(path).equals(lockfiles[index] as Buffer),
		);
		if (changed) throw new Error("Installing Castro's Neovim plugins changed their lockfiles");
		mkdirSync(dirname(target), { recursive: true });
		renameSync(plugins, target);
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
}

/** The plugins vim.pack's lockfile pins: where each comes from and its revision. */
interface PackLockfile {
	plugins?: Record<string, { src: string; rev: string }>;
}

/** How many plugins or parser sources download at once. */
const DOWNLOADS = 8;

/** Does each item's work, as many at once as may download; the first failure stops what has not begun. */
async function downloadEach<T>(items: T[], download: (item: T) => Promise<void>): Promise<void> {
	const queue = [...items];
	const worker = async () => {
		for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
			try {
				await download(next);
			} catch (error) {
				queue.length = 0;
				throw error;
			}
		}
	};
	// Every download ends before a failure is told, since the caller then removes the folders they write to.
	const ended = await Promise.allSettled(Array.from({ length: DOWNLOADS }, worker));
	const failed = ended.find((result) => result.status === "rejected");
	if (failed) throw failed.reason;
}

/**
 * Downloads every plugin vim.pack's lockfile pins, at its revision, into the folder vim.pack keeps it in, so the install
 * step only registers them: vim.pack gives all of its downloads together two minutes, which a slow network exceeds.
 * Each plugin here gives up only when its download stalls, and is tried once more.
 */
async function clonePlugins(configHome: string, plugins: string): Promise<void> {
	const lockfile = JSON.parse(readFileSync(pluginLockfile(configHome), "utf8")) as PackLockfile;
	await downloadEach(Object.entries(lockfile.plugins ?? {}), async ([name, { src, rev }]) => {
		const dir = pluginDir(plugins, name);
		for (let attempt = 1; ; attempt++) {
			try {
				return await clonePlugin(src, rev, dir);
			} catch (error) {
				rmSync(dir, { recursive: true, force: true });
				if (attempt === 2) throw new Error(`Could not download the Neovim plugin ${name}: ${(error as Error).message}`);
			}
		}
	});
}

/** Clones a plugin and checks out its revision, as vim.pack does: without file contents beyond that revision's. */
async function clonePlugin(src: string, rev: string, dir: string): Promise<void> {
	mkdirSync(dirname(dir), { recursive: true });
	const contents = src.startsWith("file://") ? "--no-hardlinks" : "--filter=blob:none";
	await git(["clone", "--quiet", "--no-checkout", contents, "--origin", "origin", src, dir]);
	await git(["checkout", "--quiet", rev], dir);
	await git(["submodule", "update", "--init", "--recursive", "--filter=blob:none"], dir);
	const head = (await git(["rev-list", "-1", "HEAD"], dir)).trim();
	if (head !== rev) throw new Error(`it is at ${head} rather than ${rev}`);
}

/** Runs git without prompts, giving up on a download that stays below 1 KB/s for a minute. */
function git(args: string[], cwd?: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn("git", args, {
			cwd,
			env: {
				...process.env,
				GIT_TERMINAL_PROMPT: "0",
				GIT_HTTP_LOW_SPEED_LIMIT: "1000",
				GIT_HTTP_LOW_SPEED_TIME: "60",
			},
			stdio: ["ignore", "pipe", "pipe"],
		});
		let out = "";
		let err = "";
		child.stdout.setEncoding("utf8").on("data", (data: string) => {
			out += data;
		});
		child.stderr.setEncoding("utf8").on("data", (data: string) => {
			err += data;
		});
		child.once("error", reject);
		child.once("close", (code) =>
			code === 0 ? resolve(out) : reject(new Error(err.trim() || `git ${args[0]} exited with ${code}`)),
		);
	});
}

/** Puts the files plugins would download for themselves where they look for them, checked against their hashes. */
async function placePluginFiles(tools: ToolLockfile, plugins: string): Promise<void> {
	for (const [plugin, entry] of Object.entries(tools.pluginFiles)) {
		const file = entry.files[currentPlatform()];
		const path = join(pluginDir(plugins, plugin), entry.path);
		mkdirSync(dirname(path), { recursive: true });
		await downloadVerified(file.url, path, file.sha256);
	}
}

/**
 * Compiles the parsers for these languages, or for every configured language when there are none, with what they
 * require, into a plugin folder: each source is downloaded and checked here, then compiled by nvim-treesitter with the
 * pinned tree-sitter CLI. Parsers already there are kept. Holds the plugin folder's parser lock, so two editor servers
 * never compile into it at once.
 */
export async function compileParsers(installer: PluginInstaller, plugins: string, languages: string[]): Promise<void> {
	const tools = readToolLockfile(installer.configHome);
	const release = await lock(plugins, {
		lockfilePath: join(plugins, ".parsers.lock"),
		stale: 60_000,
		retries: { retries: 3000, minTimeout: 200, maxTimeout: 1000 },
	});
	// What a compile that was interrupted left, which only the lock's holder can tell is no longer in use.
	for (const entry of readdirSync(plugins)) {
		if (entry.startsWith(".parsers-")) rmSync(join(plugins, entry), { recursive: true, force: true });
	}
	const work = mkdtempSync(join(plugins, ".parsers-"));
	try {
		const editorHome = join(work, "editor");
		const listed = await runStep<string[]>(installer, { plugins, editorHome }, "list-parsers", { languages });
		const wanted = listed.filter((language) => !existsSync(join(parserSite(plugins), "parser", `${language}.so`)));
		if (wanted.length === 0) return;
		const unpinned = wanted.filter((language) => !tools.parsers[language]);
		if (unpinned.length > 0) {
			throw new Error(`No source is pinned for the Tree-sitter parsers ${unpinned.join(", ")}; run npm run lock-tools`);
		}
		checkCompiler();
		const treeSitter = tools.tools["tree-sitter-cli"];
		if (!treeSitter) throw new Error("The tool lockfile pins no tree-sitter-cli");
		const treeSitterDir = await ensureTool(installer, "tree-sitter-cli", treeSitter);

		installer.log?.(`Compiling Tree-sitter parsers: ${wanted.join(", ")}`);
		const sources: Record<string, string> = {};
		await downloadEach(wanted, async (language) => {
			sources[language] = await parserSource(tools, language, join(work, "sources"));
		});
		const failures = await runStep<string[]>(
			installer,
			{ plugins, editorHome },
			"compile-parsers",
			{ sources },
			{ PATH: `${treeSitterDir}:${process.env.PATH ?? ""}` },
		);
		if (failures.length > 0) throw new Error(`Could not compile the Tree-sitter parsers ${failures.join(", ")}`);
		relativizeLinks(parserSite(plugins));
	} finally {
		rmSync(work, { recursive: true, force: true });
		await release();
	}
}

/** Downloads a parser's source, checks it against the tool lockfile, and returns the folder it extracts to. */
async function parserSource(tools: ToolLockfile, language: string, dir: string): Promise<string> {
	const parser = tools.parsers[language];
	if (!parser) throw new Error(`No source is pinned for the Tree-sitter parser ${language}`);
	const target = join(dir, language);
	mkdirSync(target, { recursive: true });
	const archive = join(target, "source.tar.gz");
	await downloadVerified(parser.url, archive, parser.sha256);
	const tar = spawnSync("/usr/bin/tar", ["-xzf", archive, "-C", target], { encoding: "utf8" });
	if (tar.status !== 0) throw new Error(`Could not extract ${parser.url}: ${tar.stderr}`);
	rmSync(archive);
	const [root, ...others] = readdirSync(target);
	if (!root || others.length > 0) throw new Error(`${parser.url} does not hold one folder`);
	return join(target, root);
}

/** Tree-sitter compiles parsers with the C compiler of Xcode's Command Line Tools. */
function checkCompiler(): void {
	const tools = spawnSync("/usr/bin/xcode-select", ["-p"], { encoding: "utf8" });
	if (tools.status !== 0) {
		throw new Error(
			"Castro compiles Tree-sitter parsers with Xcode's Command Line Tools, which are not installed; install them with xcode-select --install, then try again",
		);
	}
}

/**
 * nvim-treesitter links each parser's queries by absolute path into its own folder, which moves when a staged plugin
 * folder is moved into place, so the links are made relative.
 */
function relativizeLinks(dir: string): void {
	const queries = join(dir, "queries");
	if (!existsSync(queries)) return;
	for (const entry of readdirSync(queries)) {
		const link = join(queries, entry);
		if (!lstatSync(link).isSymbolicLink()) continue;
		const destination = readlinkSync(link);
		if (!destination.startsWith("/")) continue;
		rmSync(link);
		symlinkSync(relative(queries, destination), link);
	}
}

/** Runs one of Castro's Neovim steps for a plugin folder, returning its result. */
function runStep<T>(
	installer: PluginInstaller,
	folders: Omit<NeovimFolders, "configHome">,
	mode: NeovimStepMode,
	settings: NeovimSettings,
	env: Record<string, string> = {},
): Promise<T> {
	return runNeovimStep<T>({
		neovim: installer.neovim,
		env: { ...process.env, ...env },
		folders: { configHome: installer.configHome, ...folders },
		mode,
		settings,
		timeoutMs: 30 * 60_000,
	});
}

/** The modes in which Castro runs Neovim for one step, which writes its result and quits (nvim/init.lua). */
export type NeovimStepMode = Exclude<NeovimMode, "editor-server">;

const STEP_NAMES: Record<NeovimStepMode, string> = {
	"install-plugins": "Installing Castro's Neovim plugins",
	"lock-plugins": "Locking Castro's Neovim plugins",
	"list-parsers": "Listing Tree-sitter parsers",
	"compile-parsers": "Compiling Tree-sitter parsers",
	"install-mason": "Installing a language server with mason",
	"list-keys": "Listing the keys Neovim uses",
};

export interface NeovimStep {
	neovim: string;
	/** The environment Castro's Neovim environment is made from. */
	env: NodeJS.ProcessEnv;
	folders: NeovimFolders;
	mode: NeovimStepMode;
	settings?: NeovimSettings;
	timeoutMs: number;
	/** What the step does, for its errors; the mode's own name by default. */
	what?: string;
}

/**
 * Runs one of Castro's Neovim steps to completion and returns the result it wrote, failing with what Neovim printed if
 * it wrote none. The result, written once the step has finished, is what counts, not Neovim's exit status: Neovim
 * 0.12 exits with status 1 after a clean :qall! when work a plugin started on libuv, as blink.cmp reads files at
 * setup, is still pending two seconds into its teardown, as on a busy Mac.
 */
export async function runNeovimStep<T = unknown>(step: NeovimStep): Promise<T> {
	const what = step.what ?? STEP_NAMES[step.mode];
	const work = mkdtempSync(join(tmpdir(), "castro-step-"));
	try {
		const output = join(work, "result.json");
		const env = neovimEnvironment(step.env, step.folders, step.mode, { ...step.settings, output });
		const args = ["--headless", "-u", neovimInit(step.folders.configHome)];
		await new Promise<void>((resolve, reject) => {
			const child = spawn(step.neovim, args, { env, stdio: ["ignore", "pipe", "pipe"] });
			// Headless Neovim prints some errors to stdout, which only a failure shows.
			let printed = "";
			for (const stream of [child.stdout, child.stderr]) {
				stream.setEncoding("utf8").on("data", (data: string) => {
					printed += data;
				});
			}
			const timer = setTimeout(() => child.kill("SIGKILL"), step.timeoutMs);
			child.once("error", (error) => {
				clearTimeout(timer);
				reject(new Error(`${what} could not start Neovim: ${error.message}`));
			});
			child.once("exit", (code, signal) => {
				clearTimeout(timer);
				if (existsSync(output)) return resolve();
				const why =
					signal === "SIGKILL"
						? `took longer than ${step.timeoutMs / 1000} s`
						: code === 0
							? "ended without its result"
							: `failed (${code ?? signal})`;
				// What Neovim printed last can still be on its way when it exits; a program it started may hold the pipes
				// open, so that wait is short.
				const ended = [child.stdout, child.stderr].map(
					(stream) =>
						new Promise((resolve) => (stream.readableEnded ? resolve(undefined) : stream.once("close", resolve))),
				);
				Promise.race([Promise.all(ended), new Promise((resolve) => setTimeout(resolve, 1000))]).then(() =>
					reject(new Error(`${what} ${why}${printed.trim() ? `:\n${printed.trim()}` : ""}`)),
				);
			});
		});
		return JSON.parse(readFileSync(output, "utf8")) as T;
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
