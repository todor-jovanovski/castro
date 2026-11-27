import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { discoverClaude } from "./discover-claude.ts";
import { CONTEXT_FILE_NAMES, discoverPi } from "./discover-pi.ts";
import { listVisible } from "./files.ts";
import type { ImportAction, ImportItem, ImportPaths, ImportPlan, ImportScope, SetupSource } from "./model.ts";
import { piAgentDir } from "./offers.ts";

/** Where the setups are, as pi and Claude Code themselves would find them. */
export function importPaths(cwd: string, castroAgentDir: string, env: NodeJS.ProcessEnv = process.env): ImportPaths {
	const home = homedir();
	const expand = (path: string) => (path === "~" || path.startsWith("~/") ? join(home, path.slice(1)) : resolve(path));
	const claudeConfigDir = env.CLAUDE_CONFIG_DIR ? expand(env.CLAUDE_CONFIG_DIR) : undefined;
	return {
		home,
		cwd: resolve(cwd),
		piAgentDir: piAgentDir(env, home),
		castroAgentDir,
		claudeDir: claudeConfigDir ?? join(home, ".claude"),
		claudeJson: claudeConfigDir ? join(claudeConfigDir, ".claude.json") : join(home, ".claude.json"),
	};
}

const GROUP_ORDER: `${SetupSource}-${ImportScope}`[] = ["pi-you", "claude-you", "pi-project", "claude-project"];

/** Everything there is to import, in the order it is offered. */
export function discoverImports(paths: ImportPaths): ImportPlan {
	const plans = [discoverPi(paths), discoverClaude(paths)];
	const rank = (item: { source: SetupSource; scope: ImportScope }) =>
		GROUP_ORDER.indexOf(`${item.source}-${item.scope}`);
	// Paths in your home folder read as ~/..., as you would write them.
	const shorten = (text: string) => text.replaceAll(`${paths.home}/`, "~/");
	const items = plans.flatMap((plan) => plan.items).sort((a, b) => rank(a) - rank(b));
	return {
		items: untickShadowedInstructions(untickSameDestinations(items), paths.castroAgentDir).map((item) => ({
			...item,
			detail: shorten(item.detail),
		})),
		leftOut: plans.flatMap((plan) => plan.leftOut).sort((a, b) => rank(a) - rank(b)),
		logins: plans.flatMap((plan) => plan.logins),
	};
}

/**
 * Where an item puts what it imports, if another item could put something there too. File names are compared
 * ignoring case, as macOS does.
 */
function destination(action: ImportAction): string | undefined {
	switch (action.kind) {
		case "copy":
		case "claude-command":
			return `file ${action.to.toLowerCase()}`;
		case "mcp-server":
			return `mcp ${action.target.toLowerCase()} ${action.name}`;
		default:
			return undefined;
	}
}

/**
 * Two items that import to the same place would replace each other, as a skill of the same name in pi and Claude Code
 * would. The first, pi's, keeps its tick; a later one starts unticked and says which it replaces, as it does when both
 * are ticked, since they are imported in the order they are listed.
 */
function untickSameDestinations(items: readonly ImportItem[]): ImportItem[] {
	const first = new Map<string, ImportItem>();
	return items.map((item) => {
		const key = destination(item.action);
		if (key === undefined) return item;
		const earlier = first.get(key);
		if (!earlier) {
			first.set(key, item);
			return item;
		}
		return {
			...item,
			ticked: false,
			detail: `${item.detail} It goes where ${earlier.title} from ${SOURCE_NAMES[earlier.source]} goes; with both ticked, this one replaces it.`,
		};
	});
}

const SOURCE_NAMES: Record<SetupSource, string> = { pi: "pi", claude: "Claude Code" };

/**
 * pi reads only the first instructions file it finds in a folder (AGENTS.override.md, then AGENTS.md, then
 * CLAUDE.md), so an instructions file for every project that Castro already has, or that comes with the import, keeps
 * a later one from loading; such an item starts unticked and says why.
 */
function untickShadowedInstructions(items: readonly ImportItem[], castroAgentDir: string): ImportItem[] {
	const precedence = (path: string) =>
		dirname(path) === castroAgentDir ? INSTRUCTIONS_ORDER.indexOf(basename(path).toLowerCase()) : -1;
	const existing = listVisible(castroAgentDir).filter((name) => INSTRUCTIONS_ORDER.includes(name.toLowerCase()));
	return items.map((item) => {
		if (item.action.kind !== "copy") return item;
		const own = precedence(item.action.to);
		if (own === -1) return item;
		const castros = existing.find((name) => precedence(join(castroAgentDir, name)) < own);
		const imported = items.find((other) => {
			if (other.action.kind !== "copy") return false;
			const theirs = precedence(other.action.to);
			return theirs !== -1 && theirs < own;
		});
		const reason = castros
			? `Castro's ${castros} comes first, so this one would not load.`
			: imported &&
				`${imported.title} from ${SOURCE_NAMES[imported.source]} comes first, so with both imported this one would not load.`;
		if (!reason) return item;
		return {
			...item,
			ticked: false,
			detail: `${item.detail} pi reads only the first instructions file in a folder, and ${reason}`,
		};
	});
}

/** The context file names in the order pi looks for them, ignoring case as macOS does. */
const INSTRUCTIONS_ORDER = [...new Set(CONTEXT_FILE_NAMES.map((name) => name.toLowerCase()))];

/** Only what concerns one scope, as the offer for a project's .pi folder shows. */
export function forScope(plan: ImportPlan, scope: ImportScope): ImportPlan {
	return {
		items: plan.items.filter((item) => item.scope === scope),
		leftOut: plan.leftOut.filter((item) => item.scope === scope),
		logins: scope === "you" ? plan.logins : [],
	};
}
