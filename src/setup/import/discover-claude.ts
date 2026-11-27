// What a Claude Code setup holds that Castro can use, for you (~/.claude and ~/.claude.json) or for one project (its
// .claude folder, .mcp.json, and your private servers for it): skills, MCP servers, slash commands and instructions.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { type JsonObject, readJsonObject } from "../json-file.ts";
import { isDirectory, listVisible, resolvesInside, sameContent } from "./files.ts";
import type { ImportPaths, ImportPlan, ImportScope } from "./model.ts";

/** Claude Code command frontmatter that pi's prompt templates have no equivalent for. */
const UNSUPPORTED_FRONTMATTER = ["allowed-tools", "model", "disable-model-invocation"];

export function discoverClaude(paths: ImportPaths): ImportPlan {
	const plan: ImportPlan = { items: [], leftOut: [], logins: [] };
	const claudeJson = readJsonObject(paths.claudeJson);
	discoverClaudeFolder(paths, "you", paths.claudeDir, paths.castroAgentDir, plan);
	addMcpServers(plan, "you", "user", claudeJson?.mcpServers, join(paths.castroAgentDir, "mcp.json"), false);
	addCopy(
		plan,
		"you",
		"CLAUDE.md",
		"Instructions for every project (~/.claude/CLAUDE.md)",
		join(paths.claudeDir, "CLAUDE.md"),
		join(paths.castroAgentDir, "CLAUDE.md"),
	);
	if (existsSync(join(paths.claudeDir, "skills", "synced"))) {
		plan.leftOut.push({
			source: "claude",
			scope: "you",
			what: "Skills synced from your claude.ai account",
			why: "Claude Code manages them for your account",
		});
	}

	if (resolve(paths.cwd) === resolve(paths.home)) return plan;
	const castroProject = join(paths.cwd, ".castro");
	discoverClaudeFolder(paths, "project", join(paths.cwd, ".claude"), castroProject, plan);
	addMcpServers(
		plan,
		"project",
		"shared",
		readJsonObject(join(paths.cwd, ".mcp.json"))?.mcpServers,
		join(castroProject, "mcp.json"),
		false,
	);
	const projects = (claudeJson?.projects ?? {}) as Record<string, JsonObject | undefined>;
	addMcpServers(
		plan,
		"project",
		"private",
		projects[resolve(paths.cwd)]?.mcpServers,
		join(castroProject, "mcp.json"),
		true,
	);
	return plan;
}

function discoverClaudeFolder(
	paths: ImportPaths,
	scope: ImportScope,
	from: string,
	to: string,
	plan: ImportPlan,
): void {
	const skills = join(from, "skills");
	for (const name of listVisible(skills)) {
		const skill = join(skills, name);
		if (!existsSync(join(skill, "SKILL.md"))) continue;
		// Skills linked from the shared store, which Castro loads as Claude Code does.
		if (resolvesInside(skill, join(paths.home, ".agents", "skills"))) continue;
		addCopy(plan, scope, `skills/${name}`, `Skill ${name}`, skill, join(to, "skills", name));
	}
	for (const command of commandFiles(join(from, "commands"))) {
		const name = relative(join(from, "commands"), command).replace(/\.md$/, "").split("/").join("-");
		const target = join(to, "prompts", `${name}.md`);
		if (existsSync(target) && readFileSync(target, "utf8") === promptFromClaudeCommand(readFileSync(command, "utf8"))) {
			continue;
		}
		const replaces = existsSync(target);
		plan.items.push({
			id: `claude-${scope}-commands/${name}`,
			source: "claude",
			scope,
			title: `Slash command /${name}`,
			detail: [
				`Becomes the prompt template /${name}${replaces ? `, replacing Castro's ${target}` : ""}.`,
				...commandCaveats(readFileSync(command, "utf8")),
			].join(" "),
			ticked: !replaces,
			action: { kind: "claude-command", from: command, to: target },
		});
	}
	const agents = join(from, "agents");
	if (listVisible(agents).length > 0) {
		plan.leftOut.push({
			source: "claude",
			scope,
			what: "Subagents",
			why: "Castro has no subagent definitions to put them in",
		});
	}
}

/** Claude Code's slash commands, in folders too: commands/frontend/test.md is /frontend:test. */
function commandFiles(dir: string): string[] {
	if (!isDirectory(dir)) return [];
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name.endsWith(".md") && !entry.name.startsWith("."))
		.map((entry) => join(entry.parentPath, entry.name))
		.sort();
}

/**
 * A Claude Code slash command as a pi prompt template. pi reads the same $ARGUMENTS, $1 and argument-hint, so only
 * the frontmatter it has no use for is dropped.
 */
export function promptFromClaudeCommand(text: string): string {
	const frontmatter = /^---\n([\s\S]*?)\n---\n?/.exec(text);
	if (!frontmatter) return text;
	const kept = (frontmatter[1] ?? "")
		.split("\n")
		.filter((line) => !UNSUPPORTED_FRONTMATTER.some((key) => line.startsWith(`${key}:`)));
	const body = text.slice(frontmatter[0].length);
	return kept.some((line) => line.trim()) ? `---\n${kept.join("\n")}\n---\n${body}` : body;
}

function commandCaveats(text: string): string[] {
	const caveats: string[] = [];
	const frontmatter = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
	const dropped = UNSUPPORTED_FRONTMATTER.filter((key) => new RegExp(`^${key}:`, "m").test(frontmatter));
	if (dropped.length > 0)
		caveats.push(`pi has no ${dropped.join(" or ")}, so ${dropped.length > 1 ? "they are" : "it is"} left out.`);
	if (/!`[^`]+`/.test(text))
		caveats.push("Its !`command` lines stay as text: pi does not run them first as Claude Code does.");
	return caveats;
}

function addMcpServers(
	plan: ImportPlan,
	scope: ImportScope,
	kind: "user" | "shared" | "private",
	servers: unknown,
	target: string,
	privateToYou: boolean,
): void {
	if (typeof servers !== "object" || servers === null) return;
	const existing = (readJsonObject(target)?.mcpServers ?? {}) as JsonObject;
	for (const [name, config] of Object.entries(servers as JsonObject)) {
		if (typeof config !== "object" || config === null) continue;
		const server = config as JsonObject;
		if (server.type === "sse") {
			plan.leftOut.push({
				source: "claude",
				scope,
				what: `MCP server ${name}`,
				why: "it uses SSE, which pi does not support; many servers also offer streamable HTTP, often at /mcp",
			});
			continue;
		}
		if (JSON.stringify(existing[name]) === JSON.stringify(server)) continue;
		const replaces = name in existing;
		plan.items.push({
			id: `claude-${scope}-mcp-${kind}/${name}`,
			source: "claude",
			scope,
			title: privateToYou ? `MCP server ${name} (private to you in Claude Code)` : `MCP server ${name}`,
			detail: [
				replaces ? `It replaces Castro's server of the same name in ${target}.` : `Added to ${target}.`,
				privateToYou
					? "Claude Code keeps it out of the project; .castro/mcp.json is inside it, so mind what you commit."
					: "",
			]
				.filter(Boolean)
				.join(" "),
			ticked: !replaces && !privateToYou,
			action: { kind: "mcp-server", name, config: server, target },
		});
	}
}

function addCopy(plan: ImportPlan, scope: ImportScope, key: string, title: string, from: string, to: string): void {
	if (!existsSync(from) || sameContent(from, to)) return;
	const replaces = existsSync(to);
	plan.items.push({
		id: `claude-${scope}-${key}`,
		source: "claude",
		scope,
		title,
		detail: replaces ? `It replaces Castro's ${to}.` : `Copied to ${to}.`,
		ticked: !replaces,
		action: { kind: "copy", from, to },
	});
}
