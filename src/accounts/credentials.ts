// The logins pi keeps in auth.json, under each account's id: read for what kind each is, written by Castro's /login and
// removed by its log out, under the lock pi takes for the file, so a pi refreshing a token alongside loses nothing.
import { join } from "node:path";
import type { Credential } from "@earendil-works/pi-ai";
import { readJsonObject, updateJsonObject } from "../setup/json-file.ts";

const CREDENTIALS = { mode: 0o600, lockResolvedPath: true };

export type CredentialKind = Credential["type"];

export function authFile(agentDir: string): string {
	return join(agentDir, "auth.json");
}

/** The kind of each stored login, by id; never its secret. */
export function storedKinds(agentDir: string): Map<string, CredentialKind> {
	const kinds = new Map<string, CredentialKind>();
	let logins: Record<string, unknown> | undefined;
	try {
		logins = readJsonObject(authFile(agentDir));
	} catch {
		return kinds;
	}
	for (const [id, login] of Object.entries(logins ?? {})) {
		const type = typeof login === "object" && login !== null ? (login as { type?: unknown }).type : undefined;
		if (type === "oauth" || type === "api_key") kinds.set(id, type);
	}
	return kinds;
}

/** A stored login, for what its token says of the account, as its email for a name. */
export function storedCredential(agentDir: string, id: string): Credential | undefined {
	try {
		const login = readJsonObject(authFile(agentDir))?.[id];
		return typeof login === "object" && login !== null ? (login as Credential) : undefined;
	} catch {
		return undefined;
	}
}

export function storeCredential(agentDir: string, id: string, credential: Credential): void {
	updateJsonObject(authFile(agentDir), (current) => ({ ...current, [id]: credential }), CREDENTIALS);
}

export function removeCredential(agentDir: string, id: string): void {
	updateJsonObject(
		authFile(agentDir),
		(current) => {
			if (!(id in current)) return undefined;
			const { [id]: _removed, ...rest } = current;
			return rest;
		},
		CREDENTIALS,
	);
}
