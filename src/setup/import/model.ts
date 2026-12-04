// What castro import offers (ADR-0015): items found in your pi and Claude Code setups, for you and for the current
// project, each with what importing it does. Nothing is imported until you tick it.
import type { JsonObject } from "../json-file.ts";

export type SetupSource = "pi" | "claude";
export type ImportScope = "you" | "project";

/** A pi package entry in settings.json: a source, or a source with filters on what it loads. */
export type PackageEntry = string | (JsonObject & { source: string });

export type ImportAction =
	/** Sets these settings in the target settings.json, keeping the others. */
	| { kind: "settings"; settings: JsonObject; target: string }
	/** Installs the package at installSource's version, then records entry, as pi had it, in the target settings. */
	| { kind: "package"; entry: PackageEntry; installSource: string; scope: "user" | "project" }
	/** Copies a file or folder, replacing what is there. */
	| { kind: "copy"; from: string; to: string }
	/** Copies a Claude Code slash command as a prompt template. */
	| { kind: "claude-command"; from: string; to: string }
	/** Adds one MCP server to the target mcp.json, replacing one of the same name. */
	| { kind: "mcp-server"; name: string; config: JsonObject; target: string }
	/** Copies one provider's API key between auth.json files. */
	| { kind: "api-key"; provider: string; from: string; to: string }
	/** Moves one provider's subscription login, which signs the source out of it. */
	| { kind: "move-login"; provider: string; from: string; to: string }
	/** Moves a file, which the source then no longer has. */
	| { kind: "move-file"; from: string; to: string }
	/** Copies the sessions the target does not have, and brings up to date those pi continued after an earlier copy. */
	| { kind: "sessions"; from: string; to: string };

export interface ImportItem {
	id: string;
	source: SetupSource;
	scope: ImportScope;
	title: string;
	/** What importing it does, shown while the item is selected. */
	detail: string;
	/** Whether the item starts ticked: everything does, except what replaces something of Castro's, and the few
	 * things the spec leaves unticked. */
	ticked: boolean;
	action: ImportAction;
}

/** Something found that is not imported, and why. */
export interface LeftOut {
	source: SetupSource;
	scope: ImportScope;
	what: string;
	why: string;
}

export interface ImportPlan {
	items: ImportItem[];
	leftOut: LeftOut[];
	/** Subscription logins that stay behind unless moved: you sign in to them in Castro. */
	logins: string[];
}

export interface ImportPaths {
	home: string;
	/** The project: the folder castro runs in. */
	cwd: string;
	piAgentDir: string;
	castroAgentDir: string;
	claudeDir: string;
	claudeJson: string;
}

export const GROUP_TITLES: Record<`${SetupSource}-${ImportScope}`, string> = {
	"pi-you": "From pi, for you",
	"claude-you": "From Claude Code, for you",
	"pi-project": "From pi, for this project",
	"claude-project": "From Claude Code, for this project",
};
