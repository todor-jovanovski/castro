// Opening a file of Castro's own for you to edit, such as a task's state, an idea or a lesson: beside the agent in
// Casterm's editor, and in any other terminal in pi's editor dialog, whose Ctrl+G opens it in your $EDITOR.
import { readFile } from "node:fs/promises";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { writeFileAtomically } from "../atomic-write.ts";
import { CastermApi, castermPlace } from "../casterm/api.ts";
import { mergeInto } from "../checkpoints/checkpoints.ts";
import { log } from "../log.ts";

/** Opens one of Castro's files for you to edit, by what it is called. */
export async function editOwnFile(ctx: ExtensionContext, path: string, name: string): Promise<void> {
	const casterm = castermPlace();
	if (casterm) {
		await new CastermApi(casterm.socket).open(path, casterm.pane);
		log("agent", `opened ${path} in Casterm`);
		return;
	}
	const before = await readFile(path);
	const edited = await ctx.ui.editor(name, before.toString("utf8"));
	if (edited === undefined) return;
	const yours = Buffer.from(`${edited.trimEnd()}\n`);
	// The agent may have changed it while you wrote.
	const saved = await mergeInto(await readFile(path), before, yours);
	if (!saved) {
		throw new Error(`${name} changed while you edited it, where you changed it too, so your changes are not saved`);
	}
	writeFileAtomically(path, saved.toString("utf8"));
	log("agent", `you edited ${path}`);
}
