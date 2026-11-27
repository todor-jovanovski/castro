// Imports the ticked items, each on its own, so one that fails leaves the others imported.
import {
	chmodSync,
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { type JsonObject, updateJsonObject } from "../json-file.ts";
import { promptFromClaudeCommand } from "./discover-claude.ts";
import { isDirectory, listVisible } from "./files.ts";
import type { ImportAction, ImportItem } from "./model.ts";

export interface ImportReport {
	imported: string[];
	failed: { title: string; error: string }[];
}

/** Installs a package for Castro and records it in Castro's settings; pi's package manager in Castro itself. */
export type PackageInstaller = (action: Extract<ImportAction, { kind: "package" }>) => Promise<void>;

const CREDENTIALS = { mode: 0o600, lockResolvedPath: true };

// Packages last: they reach the network, take longest, and may load files the other items bring.
const ORDER: ImportAction["kind"][] = [
	"settings",
	"copy",
	"claude-command",
	"mcp-server",
	"api-key",
	"move-login",
	"move-file",
	"sessions",
	"package",
];

export async function applyImports(
	items: readonly ImportItem[],
	installPackage: PackageInstaller,
	log: (line: string) => void = () => {},
): Promise<ImportReport> {
	const report: ImportReport = { imported: [], failed: [] };
	const ordered = [...items].sort((a, b) => ORDER.indexOf(a.action.kind) - ORDER.indexOf(b.action.kind));
	for (const item of ordered) {
		try {
			if (item.action.kind === "package") {
				log(`Installing ${item.title.replace(/^Package /, "")}...`);
				await installPackage(item.action);
			} else {
				applyAction(item.action);
			}
			report.imported.push(item.title);
		} catch (error) {
			report.failed.push({ title: item.title, error: (error as Error).message });
		}
	}
	return report;
}

function applyAction(action: Exclude<ImportAction, { kind: "package" }>): void {
	switch (action.kind) {
		case "settings":
			updateJsonObject(action.target, (current) => ({ ...current, ...action.settings }));
			return;
		case "copy":
			copyReplacing(action.from, action.to);
			return;
		case "claude-command":
			mkdirSync(dirname(action.to), { recursive: true });
			writeFileSync(action.to, promptFromClaudeCommand(readFileSync(action.from, "utf8")));
			return;
		case "mcp-server":
			updateJsonObject(action.target, (current) => ({
				...current,
				mcpServers: { ...((current.mcpServers ?? {}) as JsonObject), [action.name]: action.config },
			}));
			return;
		case "api-key": {
			const credential = readCredential(action.from, action.provider);
			updateJsonObject(action.to, (current) => ({ ...current, [action.provider]: credential }), CREDENTIALS);
			return;
		}
		case "move-login":
			// Under pi's lock throughout, so pi cannot refresh the login while it moves.
			updateJsonObject(
				action.from,
				(current) => {
					const credential = current[action.provider];
					if (credential === undefined) throw new Error(`pi no longer has a ${action.provider} login`);
					updateJsonObject(action.to, (castro) => ({ ...castro, [action.provider]: credential }), CREDENTIALS);
					const { [action.provider]: _moved, ...rest } = current;
					return rest;
				},
				CREDENTIALS,
			);
			return;
		case "move-file":
			mkdirSync(dirname(action.to), { recursive: true, mode: 0o700 });
			copyFileSync(action.from, action.to);
			chmodSync(action.to, statSync(action.from).mode & 0o777);
			rmSync(action.from);
			return;
		case "sessions":
			copyNewSessions(action.from, action.to);
			return;
	}
}

function readCredential(authPath: string, provider: string): unknown {
	let credential: unknown;
	updateJsonObject(
		authPath,
		(current) => {
			credential = current[provider];
			return undefined;
		},
		CREDENTIALS,
	);
	if (credential === undefined) throw new Error(`no ${provider} credential is left in ${authPath}`);
	return credential;
}

/** Copies a file or folder over what is at the target, links followed, so the copy stands on its own. */
function copyReplacing(from: string, to: string): void {
	mkdirSync(dirname(to), { recursive: true });
	rmSync(to, { recursive: true, force: true });
	if (isDirectory(from)) cpSync(from, to, { recursive: true, dereference: true });
	else copyFileSync(from, to);
}

/** Copies each session file the target does not have, keeping pi's folder per working directory. */
function copyNewSessions(from: string, to: string): void {
	for (const folder of listVisible(from)) {
		const source = join(from, folder);
		if (!isDirectory(source)) continue;
		mkdirSync(join(to, folder), { recursive: true });
		for (const file of readdirSync(source)) {
			const target = join(to, folder, file);
			if (!existsSync(target)) cpSync(join(source, file), target, { recursive: true });
		}
	}
}
