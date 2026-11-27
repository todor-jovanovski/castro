import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { discoverClaude } from "./discover-claude.ts";
import { discoverPi } from "./discover-pi.ts";
import type { ImportPaths, ImportPlan, ImportScope, SetupSource } from "./model.ts";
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
	return {
		items: plans
			.flatMap((plan) => plan.items)
			.sort((a, b) => rank(a) - rank(b))
			.map((item) => ({ ...item, detail: shorten(item.detail) })),
		leftOut: plans.flatMap((plan) => plan.leftOut).sort((a, b) => rank(a) - rank(b)),
		logins: plans.flatMap((plan) => plan.logins),
	};
}

/** Only what concerns one scope, as the offer for a project's .pi folder shows. */
export function forScope(plan: ImportPlan, scope: ImportScope): ImportPlan {
	return {
		items: plan.items.filter((item) => item.scope === scope),
		leftOut: plan.leftOut.filter((item) => item.scope === scope),
		logins: scope === "you" ? plan.logins : [],
	};
}
