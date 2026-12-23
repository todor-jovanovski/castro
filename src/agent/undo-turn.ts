// Undoing a whole turn from the review picker (docs/phase-3-plan.md step 5): every file the turn changed goes back to
// how the turn found it, and those it created are deleted, while a file changed since, by a later turn or by you, goes
// back only where the turn's own change still fits, as git merge-file takes the turn's change out of it, and is named
// otherwise, for you to settle in review. Files are written as the agent's edits are, through the editor server's
// loaded copy when it has one, so your unsaved changes stay and u takes the undo back.
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { changedFiles, fileAt, mergeInto, type TurnRecord, withLineEndingsOf } from "../checkpoints/checkpoints.ts";
import { log } from "../log.ts";
import type { EditorLink } from "./editor-link.ts";
import { changeFile, RefusedChange } from "./file-tools.ts";

export interface UndoneTurn {
	/** The files the turn changed that are back to how it found them, relative to the root. */
	undone: string[];
	/** The files left as they are, with why. */
	left: { path: string; why: string }[];
}

/** Undoes what a turn changed in a checkout, file by file. */
export async function undoTurn(root: string, turn: TurnRecord, link: EditorLink | undefined): Promise<UndoneTurn> {
	const result: UndoneTurn = { undone: [], left: [] };
	for (const file of await changedFiles(root, turn.start, turn.end)) {
		const path = join(root, file.path);
		const started = await fileAt(root, turn.start, file.path);
		const ended = await fileAt(root, turn.end, file.path);
		let why: string | undefined;
		let created = false;
		try {
			await changeFile(link, path, async (current) => {
				why = undefined;
				created = false;
				if (!current) {
					// Created by the turn, and gone already.
					if (!started) return undefined;
					if (!ended) return started;
					why = "it is gone since";
					return undefined;
				}
				const [before, after] = [started, ended].map((copy) => copy && withLineEndingsOf(current, copy));
				if (!after) {
					if (before && current.equals(before)) return undefined;
					why = "it is there again since";
					return undefined;
				}
				if (current.equals(after)) {
					if (before) return before;
					created = true;
					return undefined;
				}
				const merged = before && (await mergeInto(current, after, before));
				if (!merged) why = "it changed since where the turn changed it";
				return merged || undefined;
			});
			if (created) await rm(path, { force: true });
		} catch (error) {
			why = error instanceof RefusedChange ? error.yours : (error as Error).message;
		}
		if (why) result.left.push({ path: file.path, why });
		else result.undone.push(file.path);
	}
	log(
		"agent",
		`undid turn ${turn.turn} in ${root}: ${result.undone.length} files back as it found them, ${result.left.length} left`,
	);
	return result;
}
