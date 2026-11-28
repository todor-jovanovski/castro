// The herdr plugin's registration (the spec's "Processes"). herdr keeps a copy of a linked plugin's manifest, at the
// path it had when it was linked, so whichever version of Castro becomes current, by castro update, castro update
// --from or castro rollback, links the plugin again from its own folder, keeping it enabled or disabled as you left
// it, and a version without one unlinks it. The same check runs in the background after an agent session starts, in
// castro doctor, and when herdr starts, so herdr installed after Castro gets the plugin too, and an unlink herdr
// refused while it was not running happens once it runs. Without herdr nothing is registered.
import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { type InstallLayout, readCurrent, versionDir } from "../setup/install-layout.ts";
import { unlessSwitching } from "../setup/install-lock.ts";
import { HERDR_PLUGIN_ID } from "./place.ts";

/** How to run herdr's CLI, which registers plugins even while no herdr server runs. */
export interface HerdrCli {
	bin: string;
	env: NodeJS.ProcessEnv;
}

/** herdr's CLI as a command run in a herdr pane, or from your shell, finds it. */
export function herdrCli(env: NodeJS.ProcessEnv = process.env): HerdrCli {
	return { bin: env.HERDR_BIN_PATH || "herdr", env };
}

/** What a check found, and whether it is as it should be, or was made so. */
export interface Finding {
	ok: boolean;
	/** Whether it was wrong and the check fixed it. */
	fixed: boolean;
	message: string;
}

/** The plugin's folder in an installed version, or a built package. */
export function herdrPluginDir(dir: string): string {
	return join(dir, "herdr-plugin");
}

interface RegisteredPlugin {
	manifest_path: string;
	enabled: boolean;
}

class HerdrMissingError extends Error {}

/** What herdr's CLI said went wrong, with its code when it gave one. */
class HerdrCliError extends Error {
	readonly code: string | undefined;

	constructor(message: string, code?: string) {
		super(message);
		this.code = code;
	}
}

function runHerdr(cli: HerdrCli, args: string[]): Promise<unknown> {
	return new Promise((resolve, reject) => {
		execFile(cli.bin, args, { env: cli.env, timeout: 30_000 }, (error, stdout, stderr) => {
			if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return reject(new HerdrMissingError());
			if (error) return reject(herdrError(stderr) ?? new HerdrCliError(stdout.trim() || error.message));
			try {
				resolve((JSON.parse(stdout) as { result: unknown }).result);
			} catch {
				reject(new HerdrCliError(`herdr ${args.join(" ")} answered ${stdout.trim()}`));
			}
		});
	});
}

function herdrError(stderr: string): HerdrCliError | undefined {
	try {
		const { error } = JSON.parse(stderr) as { error: { code: string; message: string } };
		return new HerdrCliError(error.message, error.code);
	} catch {
		return stderr.trim() ? new HerdrCliError(stderr.trim()) : undefined;
	}
}

async function registeredPlugin(cli: HerdrCli): Promise<RegisteredPlugin | undefined> {
	const result = (await runHerdr(cli, ["plugin", "list", "--plugin", HERDR_PLUGIN_ID, "--json"])) as {
		plugins: RegisteredPlugin[];
	};
	return result.plugins[0];
}

/** The installed version a registered plugin's manifest is in, if it is one. */
function versionOfManifest(layout: InstallLayout, manifest: string): string | undefined {
	let path: string;
	let versions: string;
	try {
		path = realpathSync(manifest);
		versions = realpathSync(layout.versionsDir);
	} catch {
		return undefined;
	}
	const [build, ...rest] = relative(versions, path).split(sep);
	return build && build !== ".." && rest.join("/") === "herdr-plugin/herdr-plugin.toml" ? build : undefined;
}

/**
 * The installed version whose plugin herdr has registered, which pruning keeps, since herdr runs the scripts of the
 * folder it was linked from; undefined if none is, or herdr cannot say.
 */
export async function registeredVersion(layout: InstallLayout, cli: HerdrCli): Promise<string | undefined> {
	try {
		const plugin = await registeredPlugin(cli);
		return plugin && versionOfManifest(layout, plugin.manifest_path);
	} catch {
		return undefined;
	}
}

function samePath(a: string, b: string): boolean {
	try {
		return realpathSync(a) === realpathSync(b);
	} catch {
		return false;
	}
}

/**
 * Makes sure herdr has the plugin registered from the current version of Castro, linking or unlinking it to make it
 * so, and says what it found. The caller holds the install lock.
 */
export async function registerHerdrPlugin(layout: InstallLayout, cli: HerdrCli): Promise<Finding> {
	const current = readCurrent(layout);
	let plugin: RegisteredPlugin | undefined;
	try {
		plugin = await registeredPlugin(cli);
	} catch (error) {
		if (error instanceof HerdrMissingError) {
			return { ok: true, fixed: false, message: "herdr is not installed, so Castro registers no herdr plugin." };
		}
		return {
			ok: false,
			fixed: false,
			message: `herdr could not say whether Castro's plugin is registered: ${(error as Error).message}`,
		};
	}
	const from = (manifest: string) => {
		const build = versionOfManifest(layout, manifest);
		return build ? `Castro ${build}` : manifest;
	};
	const manifest = current && join(herdrPluginDir(versionDir(layout, current)), "herdr-plugin.toml");
	if (!manifest || !existsSync(manifest)) {
		const none = current ? `Castro ${current} has no herdr plugin` : "No version of Castro is installed";
		if (!plugin) return { ok: true, fixed: false, message: `${none}, so none is registered.` };
		const message = `${none}, but herdr has the plugin registered from ${from(plugin.manifest_path)}`;
		return attempt(message, async () => {
			try {
				await runHerdr(cli, ["plugin", "unlink", HERDR_PLUGIN_ID]);
			} catch (error) {
				// herdr links plugins while it is not running, but unlinks them only while it is.
				if (error instanceof HerdrCliError && error.code === "server_not_running") {
					throw new Error("herdr unlinks a plugin only while it runs, so the plugin unlinks itself when herdr starts");
				}
				throw error;
			}
			return `${message}; unlinked it.`;
		});
	}
	if (plugin && samePath(plugin.manifest_path, manifest)) {
		const state = plugin.enabled ? "" : ", and disabled as you left it";
		return { ok: true, fixed: false, message: `The herdr plugin is registered from Castro ${current}${state}.` };
	}
	const message = plugin
		? `herdr has the plugin registered from ${from(plugin.manifest_path)}, not Castro ${current}`
		: "herdr has no plugin of Castro's registered";
	const disabled = plugin !== undefined && !plugin.enabled;
	return attempt(message, async () => {
		await runHerdr(cli, ["plugin", "link", manifest, ...(disabled ? ["--disabled"] : [])]);
		return `${message}; linked it from Castro ${current}${disabled ? ", disabled as you left it" : ""}.`;
	});
}

/**
 * castro doctor's check of the plugin, which an agent's start and herdr's start make too: registerHerdrPlugin, holding
 * the install lock so it never links a version that a castro update or castro rollback is replacing, which registers
 * the plugin itself.
 */
export async function checkHerdrPlugin(layout: InstallLayout, cli: HerdrCli): Promise<Finding> {
	const finding = await unlessSwitching(layout, () => registerHerdrPlugin(layout, cli));
	return (
		finding ?? {
			ok: true,
			fixed: false,
			message: "castro update or castro rollback is running, and registers the herdr plugin itself.",
		}
	);
}

async function attempt(problem: string, fix: () => Promise<string>): Promise<Finding> {
	try {
		return { ok: true, fixed: true, message: await fix() };
	} catch (error) {
		return { ok: false, fixed: false, message: `${problem}, and fixing it failed: ${(error as Error).message}` };
	}
}
