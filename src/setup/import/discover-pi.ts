// What a pi setup holds, for you (pi's folder) or for one project (its .pi folder), as items to import into Castro's
// folder or the project's .castro folder.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { type JsonObject, readJsonObject } from "../json-file.ts";
import { formatSize, isDirectory, listVisible, sameContent, sizeOf } from "./files.ts";
import type { ImportItem, ImportPaths, ImportPlan, ImportScope, PackageEntry } from "./model.ts";

/** The context files pi reads from its folder for every project. */
const CONTEXT_FILE_NAMES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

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
		for (const name of CONTEXT_FILE_NAMES) {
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
		if (existsSync(join(from, "keybindings.json"))) leaveOut("Keybindings", "castro keys writes Castro's keybindings");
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
		const path = entry.slice(prefix.length);
		return path === from || path.startsWith(`${from}/`) ? `${prefix}${to}${path.slice(from.length)}` : entry;
	});
}

function discoverPackages(paths: ImportPaths, from: string, to: string, scope: ImportScope, add: Add): void {
	const entries = (readJsonObject(join(from, "settings.json"))?.packages ?? []) as PackageEntry[];
	if (!Array.isArray(entries)) return;
	const castroEntries = (readJsonObject(join(to, "settings.json"))?.packages ?? []) as PackageEntry[];
	const castroIdentities = new Set(castroEntries.map((entry) => packageIdentity(sourceOf(entry), to)));
	for (const entry of entries) {
		const source = sourceOf(entry);
		if (!source) continue;
		const identity = packageIdentity(source, from);
		if (castroIdentities.has(identity)) continue;
		const installed = installedVersion(paths, from, source);
		const install = pinnedSource(source, installed);
		const local = !source.startsWith("npm:") && !isGitSource(source);
		const imported = local ? withSource(entry, resolve(from, expandHome(source))) : entry;
		add({
			key: `package/${identity}`,
			title: `Package ${source}${installed ? ` (${installed.slice(0, 12)})` : ""}`,
			detail: local
				? `Castro loads it from where it is: ${resolve(from, expandHome(source))}.`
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

/** The version of a package pi installed: its npm version or its git commit. */
function installedVersion(paths: ImportPaths, piFolder: string, source: string): string | undefined {
	if (source.startsWith("npm:")) {
		const { name } = npmSpec(source.slice(4));
		const manifest = readJsonObject(join(piFolder, "npm", "node_modules", name, "package.json"));
		return typeof manifest?.version === "string" ? manifest.version : undefined;
	}
	if (!isGitSource(source)) return undefined;
	const checkout = gitCheckout(piFolder, source);
	if (!checkout) return undefined;
	const head = spawnSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8", cwd: paths.home });
	return head.status === 0 ? head.stdout.trim() : undefined;
}

/** Where pi cloned a git package: git/<host>/<path> in its folder. */
function gitCheckout(piFolder: string, source: string): string | undefined {
	const url = stripRef(source.replace(/^git:/, ""))
		.replace(/^[a-z+]+:\/\//i, "")
		.replace(/^git@([^:]+):/, "$1/")
		.replace(/\.git$/, "");
	const checkout = join(piFolder, "git", url);
	return existsSync(join(checkout, ".git")) ? checkout : undefined;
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
	const folders = listVisible(sessions).filter((name) => isDirectory(join(sessions, name)));
	if (folders.length === 0) return;
	const count = folders.reduce((total, folder) => total + readdirSync(join(sessions, folder)).length, 0);
	add({
		key: "sessions",
		title: `Sessions (${count}, ${formatSize(sizeOf(sessions))})`,
		detail: "Copies pi's sessions beside Castro's, so castro --resume finds them; sessions Castro has are kept.",
		ticked: false,
		action: { kind: "sessions", from: sessions, to: join(to, "sessions") },
	});
}
