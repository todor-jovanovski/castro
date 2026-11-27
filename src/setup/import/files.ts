import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

/** The names in a folder, without hidden ones such as .DS_Store, or none if it is not there. */
export function listVisible(dir: string): string[] {
	try {
		return readdirSync(dir)
			.filter((name) => !name.startsWith("."))
			.sort();
	} catch {
		return [];
	}
}

export function isDirectory(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

/** Whether two files or folders hold the same content, links followed. */
export function sameContent(a: string, b: string): boolean {
	if (!existsSync(a) || !existsSync(b)) return false;
	return digest(a) === digest(b);
}

function digest(path: string): string {
	const hash = createHash("sha256");
	const visit = (current: string, name: string) => {
		const stats = statSync(current);
		if (stats.isDirectory()) {
			hash.update(`dir ${name}\n`);
			for (const entry of readdirSync(current).sort()) visit(join(current, entry), `${name}/${entry}`);
		} else {
			hash.update(`file ${name}\n`).update(readFileSync(current));
		}
	};
	visit(path, ".");
	return hash.digest("hex");
}

/** The size of a file or folder in bytes, links not followed. */
export function sizeOf(path: string): number {
	const stats = lstatSync(path);
	if (!stats.isDirectory()) return stats.size;
	return readdirSync(path).reduce((total, entry) => total + sizeOf(join(path, entry)), 0);
}

export function formatSize(bytes: number): string {
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Whether an absolute path is dir or lies inside it, as written, links not followed. */
export function isInside(path: string, dir: string): boolean {
	const fromDir = relative(dir, path);
	return fromDir !== ".." && !fromDir.startsWith(`..${sep}`) && !isAbsolute(fromDir);
}

/** Whether path, links followed, lies inside dir. */
export function resolvesInside(path: string, dir: string): boolean {
	try {
		return isInside(realpathSync(path), realpathSync(dir));
	} catch {
		return false;
	}
}
