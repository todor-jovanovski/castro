// pi's JSON files, read and changed the way pi itself does, under the same locks, so a pi or castro running alongside
// never loses an edit, and auth files keep their private mode.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { lockSync } from "proper-lockfile";

export type JsonObject = Record<string, unknown>;

export function readJsonObject(path: string): JsonObject | undefined {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
	const value: unknown = JSON.parse(text);
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error(`${path} does not hold a JSON object`);
	}
	return value as JsonObject;
}

export interface UpdateOptions {
	/** For credentials: the file is created with this mode and keeps it. */
	mode?: number;
	/**
	 * pi locks auth.json at its resolved path, so symlinked copies share one lock, and settings.json at its own path.
	 * Pass what pi does for the file.
	 */
	lockResolvedPath?: boolean;
}

/** Changes a JSON object file under pi's lock for it; update returns the new object, or undefined to leave the file. */
export function updateJsonObject(
	path: string,
	update: (current: JsonObject) => JsonObject | undefined,
	options: UpdateOptions = {},
): void {
	mkdirSync(dirname(path), { recursive: true, mode: options.mode === undefined ? undefined : 0o700 });
	// proper-lockfile needs the file there to lock it by its resolved path.
	if (!existsSync(path)) writeFileSync(path, "{}", { mode: options.mode });
	const release = lockWithRetry(path, options.lockResolvedPath ?? false);
	try {
		const next = update(readJsonObject(path) ?? {});
		if (next === undefined) return;
		writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`, { mode: options.mode });
		if (options.mode !== undefined) chmodSync(path, options.mode);
	} finally {
		release();
	}
}

function lockWithRetry(path: string, realpath: boolean): () => void {
	const deadline = Date.now() + 5_000;
	for (;;) {
		try {
			return lockSync(path, { realpath });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ELOCKED" || Date.now() > deadline) throw error;
			const until = Date.now() + 20;
			while (Date.now() < until) {
				// pi waits the same way: its locks are held for one quick read and write.
			}
		}
	}
}
