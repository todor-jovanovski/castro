// Undoing a whole turn from the review picker (the spec's "Edits and review"): every file the turn changed goes back to
// how the turn found it, and those it created are deleted, while a file changed since, by a later turn or by you, goes
// back only where the turn's own change still fits, as git merge-file takes the turn's change out of it, and is named
// otherwise, for you to settle in review.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { changedFiles, fileAt, mergeInto, type TurnRecord, withLineEndingsOf } from "../checkpoints/checkpoints.ts";
import { log } from "../log.ts";

export interface UndoneTurn {
	/** The files the turn changed that are back to how it found them, relative to the root. */
	undone: string[];
	/** The files left as they are, with why. */
	left: { path: string; why: string }[];
}

/** What undoing a turn makes of a file: other bytes, none, the file as it is, or why it stays as it is. */
type Undone = Buffer | "delete" | "keep" | { why: string };

/** Undoes a turn's change to a file, from its bytes as the turn found and left them, and as they are now. */
async function undone(
	started: Buffer | undefined,
	ended: Buffer | undefined,
	current: Buffer | undefined,
): Promise<Undone> {
	if (!current) {
		// Created by the turn, and gone already.
		if (!started) return "keep";
		return ended ? { why: "it is gone since" } : started;
	}
	const [before, after] = [started, ended].map((copy) => copy && withLineEndingsOf(current, copy));
	if (!after) return before && current.equals(before) ? "keep" : { why: "it is there again since" };
	if (current.equals(after)) return before ?? "delete";
	const merged = before && (await mergeInto(current, after, before));
	return merged || { why: "it changed since where the turn changed it" };
}

/** Undoes what a turn changed in a checkout, file by file. */
export async function undoTurn(root: string, turn: TurnRecord): Promise<UndoneTurn> {
	const result: UndoneTurn = { undone: [], left: [] };
	for (const file of await changedFiles(root, turn.start, turn.end)) {
		const path = join(root, file.path);
		let made: Undone;
		try {
			const current = await readFile(path).catch((error: NodeJS.ErrnoException) => {
				if (error.code === "ENOENT") return undefined;
				throw error;
			});
			made = await undone(await fileAt(root, turn.start, file.path), await fileAt(root, turn.end, file.path), current);
			if (made === "delete") await rm(path, { force: true });
			else if (made instanceof Buffer) {
				await mkdir(dirname(path), { recursive: true });
				await writeFile(path, made);
			}
		} catch (error) {
			made = { why: (error as Error).message };
		}
		if (typeof made === "object" && "why" in made) result.left.push({ path: file.path, why: made.why });
		else result.undone.push(file.path);
	}
	log(
		"agent",
		`undid turn ${turn.turn} in ${root}: ${result.undone.length} files back as it found them, ${result.left.length} left`,
	);
	return result;
}
