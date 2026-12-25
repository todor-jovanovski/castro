// What a pi setup holds, for you (pi's folder) or for one project (its .pi folder), as items to import into Castro's
// folder or the project's .castro folder.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { type JsonObject, readJsonObject } from "../json-file.ts";
import { formatSize, isDirectory, isInside, listVisible, sameContent } from "./files.ts";
import type { ImportItem, ImportPaths, ImportPlan, ImportScope, PackageEntry } from "./model.ts";
import { sessionsToImport } from "./sessions.ts";

/** The context files pi reads from its folder for every project, in the order it looks for them. */
export const CONTEXT_FILE_NAMES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

/** Names pi itself keeps in its folder; anything else there belongs to a package. */
const PI_OWN_NAMES = new Set([
	"settings.json",
	"auth.json",
	"keybindings.json",
	"mcp.json",
	"mcp-auth.json",
	"mcp.log",
	"mcp.log.1",
	"models.json",
	"models-store.json",
	"trust.json",
	"crashes.json",
	"oauth.json",
	"sessions",
	"npm",
	"git",
	"bin",
	"tools",
	"tmp",
	"install",
	"extensions",
	"skills",
	"prompts",
	"themes",
	"SYSTEM.md",
	"APPEND_SYSTEM.md",
	...CONTEXT_FILE_NAMES,
]);

/** Settings that are pi's own records, not choices of yours. */
const BOOKKEEPING_SETTINGS = new Set(["lastChangelogVersion", "extensionChangelogVersions", "deviceId", "trackingId"]);

/** Settings left as Castro has them, and why. */
const KEPT_SETTINGS: Record<string, string> = {
	npmCommand: "Castro installs packages with the npm of its own Node",
	sessionDir: "Castro keeps its sessions apart from pi's",
};

const RESOURCE_FOLDERS = [
	["extensions", "Extension"],
	["skills", "Skill"],
	["prompts", "Prompt template"],
	["themes", "Theme"],
] as const;

const RESOURCE_PATH_SETTINGS = ["extensions", "skills", "prompts", "themes"];

export function discoverPi(paths: ImportPaths): ImportPlan {
	const plan: ImportPlan = { items: [], leftOut: [], logins: [] };
	if (existsSync(paths.piAgentDir)) discoverPiFolder(paths, "you", paths.piAgentDir, paths.castroAgentDir, plan);
	const projectPi = join(paths.cwd, ".pi");
	// In the home folder, ~/.pi is pi's own folder, not a project's.
	if (resolve(paths.cwd) !== resolve(paths.home) && isDirectory(projectPi)) {
		discoverPiFolder(paths, "project", projectPi, join(paths.cwd, ".castro"), plan);
	}
	return plan;
}

function discoverPiFolder(paths: ImportPaths, scope: ImportScope, from: string, to: string, plan: ImportPlan): void {
	const add = (item: Omit<ImportItem, "source" | "scope" | "id"> & { key: string }) => {
		const { key, ...rest } = item;
		plan.items.push({ id: `pi-${scope}-${key}`, source: "pi", scope, ...rest });
	};
	const leaveOut = (what: string, why: string) => plan.leftOut.push({ source: "pi", scope, what, why });

	discoverSettings(from, to, scope, add, leaveOut);
	discoverPackages(paths, from, to, scope, add);
	discoverMcpServers(from, to, add);
	for (const [folder, noun] of RESOURCE_FOLDERS) {
		for (const name of listVisible(join(from, folder))) {
			addCopy(add, `${folder}/${name}`, `${noun} ${name}`, join(from, folder, name), join(to, folder, name));
		}
	}
	addCopy(add, "SYSTEM.md", "System prompt (SYSTEM.md)", join(from, "SYSTEM.md"), join(to, "SYSTEM.md"));
	addCopy(
		add,
		"APPEND_SYSTEM.md",
		"Additions to the system prompt (APPEND_SYSTEM.md)",
		join(from, "APPEND_SYSTEM.md"),
		join(to, "APPEND_SYSTEM.md"),
	);

	if (scope === "you") {
		for (const name of contextFiles(from)) {
			addCopy(add, name, `Instructions for every project (${name})`, join(from, name), join(to, name));
		}
		addCopy(
			add,
			"models.json",
			"Custom models and providers (models.json)",
			join(from, "models.json"),
			join(to, "models.json"),
		);
		discoverAuth(from, to, add, plan);
		discoverMcpSignIns(from, to, add, plan);
		discoverSessions(from, to, add);
		addCopy(
			add,
			"keybindings.json",
			"Keybindings (keybindings.json)",
			join(from, "keybindings.json"),
			join(to, "keybindings.json"),
		);
		if (existsSync(join(from, "trust.json")))
			leaveOut("Trusted projects", "Castro asks you to trust each project itself");
	}

	for (const name of listVisible(from)) {
		if (PI_OWN_NAMES.has(name) || name.endsWith(".lock")) continue;
		addCopy(
			add,
			`files/${name}`,
			`Files a package keeps in pi's folder: ${name}`,
			join(from, name),
			join(to, name),
			"pi packages keep their own settings and data here; it is copied beside Castro's packages.",
		);
	}
}

type Add = (item: Omit<ImportItem, "source" | "scope" | "id"> & { key: string }) => void;

/**
 * The context files in a folder, by the names they are stored under: macOS ignores case in file names, so asking for
 * each name would find AGENTS.md a second time as AGENTS.MD.
 */
function contextFiles(dir: string): string[] {
	const names = new Set(listVisible(dir));
	return CONTEXT_FILE_NAMES.filter((name) => names.has(name));
}

/** A path into the pi folder being imported, as the same path into Castro's; undefined for a path elsewhere. */
function intoCastro(path: string, from: string, to: string): string | undefined {
	const absolute = expandHome(path);
	// A relative path is relative to the folder it is set in, so it points into Castro's folder already.
	if (!isAbsolute(absolute) || !isInside(absolute, from)) return undefined;
	return join(to, relative(from, absolute));
}

/** A file or folder copied as it is; one Castro has already is left out, and one that differs starts unticked. */
function addCopy(add: Add, key: string, title: string, from: string, to: string, why?: string): void {
	if (!existsSync(from) || sameContent(from, to)) return;
	const replaces = existsSync(to);
	add({
		key,
		title,
		detail: [why, replaces ? `It replaces Castro's ${to}.` : `Copied to ${to}.`].filter(Boolean).join(" "),
		ticked: !replaces,
		action: { kind: "copy", from, to },
	});
}

function discoverSettings(
	from: string,
	to: string,
	scope: ImportScope,
	add: Add,
	leaveOut: (what: string, why: string) => void,
): void {
	const source = readJsonObject(join(from, "settings.json"));
	if (!source) return;
	const target = readJsonObject(join(to, "settings.json")) ?? {};
	const settings: JsonObject = {};
	for (const [key, value] of Object.entries(source)) {
		if (key === "packages" || BOOKKEEPING_SETTINGS.has(key)) continue;
		const kept = KEPT_SETTINGS[key];
		if (kept) {
			leaveOut(`The ${key} setting`, kept);
			continue;
		}
		const imported = RESOURCE_PATH_SETTINGS.includes(key) ? movedPaths(value, from, to) : value;
		if (JSON.stringify(target[key]) !== JSON.stringify(imported)) settings[key] = imported;
	}
	const keys = Object.keys(settings);
	if (keys.length === 0) return;
	const replaced = keys.filter((key) => key in target);
	add({
		key: "settings",
		title: `Settings: ${keys.join(", ")}`,
		detail:
			replaced.length > 0
				? `They replace Castro's ${replaced.join(", ")}.`
				: `Set in ${join(to, "settings.json")}${scope === "project" ? " for this project" : ""}.`,
		ticked: replaced.length === 0,
		action: { kind: "settings", settings, target: join(to, "settings.json") },
	});
}

/** Resource paths that point into the pi folder being imported point into Castro's instead. */
function movedPaths(value: unknown, from: string, to: string): unknown {
	if (!Array.isArray(value)) return value;
	return value.map((entry) => {
		if (typeof entry !== "string") return entry;
		const prefix = entry.match(/^[-+!]/)?.[0] ?? "";
		const moved = intoCastro(entry.slice(prefix.length), from, to);
		return moved ? `${prefix}${moved}` : entry;
	});
}

function discoverPackages(paths: ImportPaths, from: string, to: string, scope: ImportScope, add: Add): void {
	const entries = (readJsonObject(join(from, "settings.json"))?.packages ?? []) as PackageEntry[];
	if (!Array.isArray(entries)) return;
	const castroEntries = (readJsonObject(join(to, "settings.json"))?.packages ?? []) as PackageEntry[];
	const castroIdentities = new Set(castroEntries.map((entry) => packageIdentity(sourceOf(entry), to)));
	const installs = piInstalls(paths, from, scope);
	for (const entry of entries) {
		const source = sourceOf(entry);
		if (!source) continue;
		const identity = packageIdentity(source, from);
		if (castroIdentities.has(identity)) continue;
		const installed = installedVersion(paths, installs, source);
		const install = pinnedSource(source, installed);
		const local = !source.startsWith("npm:") && !isGitSource(source);
		const localPath = resolve(from, expandHome(source));
		const copied = intoCastro(localPath, from, to);
		const imported = local ? withSource(entry, localSource(source, localPath, copied, to)) : entry;
		add({
			key: `package/${identity}`,
			title: `Package ${source}${installed ? ` (${installed.slice(0, 12)})` : ""}`,
			detail: local
				? copied
					? `Castro loads it from ${copied}, where it is copied from pi's folder.`
					: `Castro loads it from where it is: ${localPath}.`
				: installed
					? `Installed again from ${install}, the version pi has; castro update --extensions updates it as pi would.`
					: `Installed from ${source}; pi has not installed it.`,
			ticked: true,
			action: {
				kind: "package",
				entry: imported,
				installSource: local ? sourceOf(imported) : install,
				scope: scope === "you" ? "user" : "project",
			},
		});
	}
}

export function sourceOf(entry: PackageEntry): string {
	return typeof entry === "string" ? entry : entry.source;
}

function withSource(entry: PackageEntry, source: string): PackageEntry {
	return typeof entry === "string" ? source : { ...entry, source };
}

/**
 * A local package's source for Castro's settings: Castro's copy of one in pi's folder, or the same folder elsewhere,
 * relative to Castro's folder when pi had it relative, so a project's .castro settings hold no path of your checkout.
 */
function localSource(source: string, localPath: string, copied: string | undefined, to: string): string {
	const path = copied ?? localPath;
	if (isAbsolute(source) || source.startsWith("~")) return path;
	const fromCastro = relative(to, path);
	return fromCastro.startsWith("..") ? fromCastro : `./${fromCastro}`;
}

function isGitSource(source: string): boolean {
	return source.startsWith("git:") || /^(https?|ssh|git):\/\//i.test(source);
}

function expandHome(path: string): string {
	return path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path;
}

/** What tells packages apart whatever their version: an npm name, a git repository, or a folder. */
function packageIdentity(source: string, baseDir: string): string {
	if (source.startsWith("npm:")) return `npm:${npmSpec(source.slice(4)).name}`;
	if (isGitSource(source))
		return `git:${stripRef(source.replace(/^git:/, ""))
			.replace(/\.git$/, "")
			.toLowerCase()}`;
	return `local:${resolve(baseDir, expandHome(source))}`;
}

/** pi's own reading of an npm spec (parseNpmSpec in pi's package manager). */
function npmSpec(spec: string): { name: string; version?: string } {
	const match = spec.match(/^(@?[^@]+(?:\/[^@]+)?)(?:@(.+))?$/);
	return match ? { name: match[1] ?? spec, version: match[2] } : { name: spec };
}

/** A git source without its ref, as in git:github.com/user/repo@v1 or https://host/repo#main. */
function stripRef(url: string): string {
	const hash = url.indexOf("#");
	if (hash !== -1) return url.slice(0, hash);
	const at = url.lastIndexOf("@");
	const slash = url.lastIndexOf("/");
	return at > slash ? url.slice(0, at) : url;
}

/** Where pi installed a package from a pi folder, as pi's own package manager finds it. */
type PiInstalls = (source: string) => string | undefined;

function piInstalls(paths: ImportPaths, piFolder: string, scope: ImportScope): PiInstalls {
	// A project's .pi folder is laid out as pi's own folder is, so pi finds its packages there as your own. The
	// project's settings are never read: pi's package manager in Castro would look for them in .castro.
	const npmCommand = readJsonObject(join(piFolder, "settings.json"))?.npmCommand;
	const manager = new DefaultPackageManager({
		cwd: paths.cwd,
		agentDir: piFolder,
		settingsManager: SettingsManager.inMemory(Array.isArray(npmCommand) ? { npmCommand } : {}),
	});
	return (source) => {
		const path = manager.getInstalledPath(source, "user");
		// Outside its folder only for your packages that an earlier pi installed globally.
		return path && (scope === "you" || isInside(path, piFolder)) ? path : undefined;
	};
}

/** The version of a package pi installed: its npm version or its git commit. */
function installedVersion(paths: ImportPaths, installs: PiInstalls, source: string): string | undefined {
	const npm = source.startsWith("npm:");
	if (!npm && !isGitSource(source)) return undefined;
	const installed = installs(source);
	if (!installed) return undefined;
	if (npm) {
		const version = readJsonObject(join(installed, "package.json"))?.version;
		return typeof version === "string" ? version : undefined;
	}
	const head = spawnSync("git", ["-C", installed, "rev-parse", "HEAD"], { encoding: "utf8", cwd: paths.home });
	return head.status === 0 ? head.stdout.trim() : undefined;
}

/** The source to install pi's version from: pinned when pi's own source follows the latest. */
function pinnedSource(source: string, installed: string | undefined): string {
	if (!installed) return source;
	if (source.startsWith("npm:")) {
		const { name, version } = npmSpec(source.slice(4));
		return version ? source : `npm:${name}@${installed}`;
	}
	if (isGitSource(source) && stripRef(source) === source) return `${source}@${installed}`;
	return source;
}

function discoverMcpServers(from: string, to: string, add: Add): void {
	const servers = readJsonObject(join(from, "mcp.json"))?.mcpServers;
	if (typeof servers !== "object" || servers === null) return;
	const target = join(to, "mcp.json");
	const existing = (readJsonObject(target)?.mcpServers ?? {}) as JsonObject;
	for (const [name, config] of Object.entries(servers as JsonObject)) {
		if (typeof config !== "object" || config === null) continue;
		if (JSON.stringify(existing[name]) === JSON.stringify(config)) continue;
		const replaces = name in existing;
		add({
			key: `mcp/${name}`,
			title: `MCP server ${name}`,
			detail: replaces ? `It replaces Castro's server of the same name in ${target}.` : `Added to ${target}.`,
			ticked: !replaces,
			action: { kind: "mcp-server", name, config: config as JsonObject, target },
		});
	}
}

function discoverAuth(from: string, to: string, add: Add, plan: ImportPlan): void {
	const source = readJsonObject(join(from, "auth.json"));
	if (!source) return;
	const target = readJsonObject(join(to, "auth.json")) ?? {};
	for (const [provider, credential] of Object.entries(source)) {
		const type = (credential as { type?: unknown } | null)?.type;
		if (type === "api_key") {
			if (JSON.stringify(target[provider]) === JSON.stringify(credential)) continue;
			const replaces = provider in target;
			add({
				key: `api-key/${provider}`,
				title: `API key for ${provider}`,
				detail: replaces ? "It replaces the key Castro has for this provider." : "Copied into Castro's auth.json.",
				ticked: !replaces,
				action: { kind: "api-key", provider, from: join(from, "auth.json"), to: join(to, "auth.json") },
			});
		} else if (type === "oauth" && !(provider in target)) {
			// pi saves a new refresh token on every refresh, so two copies would sign each other out (ADR-0015).
			plan.logins.push(provider);
			add({
				key: `login/${provider}`,
				title: `Move the ${provider} login from pi`,
				detail: `This signs pi out of ${provider}. Unticked, you sign in to ${provider} in Castro with /login instead.`,
				ticked: false,
				action: { kind: "move-login", provider, from: join(from, "auth.json"), to: join(to, "auth.json") },
			});
		}
	}
}

function discoverMcpSignIns(from: string, to: string, add: Add, plan: ImportPlan): void {
	const source = join(from, "mcp-auth.json");
	if (!existsSync(source)) return;
	plan.logins.push("MCP servers");
	add({
		key: "mcp-auth",
		title: "Move the MCP server sign-ins from pi",
		detail: existsSync(join(to, "mcp-auth.json"))
			? "This signs pi out of them, and replaces Castro's own MCP sign-ins."
			: "This signs pi out of them. Unticked, you sign in to them in Castro with /mcp instead.",
		ticked: false,
		action: { kind: "move-file", from: source, to: join(to, "mcp-auth.json") },
	});
}

function discoverSessions(from: string, to: string, add: Add): void {
	const sessions = join(from, "sessions");
	const target = join(to, "sessions");
	const found = sessionsToImport(sessions, target);
	if (found.length === 0) return;
	const size = found.reduce((total, session) => total + session.size, 0);
	const continued = found.filter((session) => session.continued).length;
	add({
		key: "sessions",
		title: `Sessions (${found.length}, ${formatSize(size)})`,
		detail: [
			"Copies pi's sessions beside Castro's, so castro --resume finds them; one continued in Castro stays as it is.",
			continued === 0
				? undefined
				: continued === 1
					? "One of them came over before and went on in pi since; it is brought up to date."
					: `${continued} of them came over before and went on in pi since; they are brought up to date.`,
		]
			.filter(Boolean)
			.join(" "),
		ticked: false,
		action: { kind: "sessions", from: sessions, to: target },
	});
}
