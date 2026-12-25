// A proposed edit in Casterm's editor, beside the agent: a file with the text yours would have, which you change there.
// What you leave in it is what you accept, and an answer you give there goes to the edit's form in the agent.
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { CastermApi, type CastermPlace } from "../casterm/api.ts";
import { proposeEdit } from "../casterm/editor.ts";
import { log } from "../log.ts";
import { processFolder } from "../processes.ts";
import type { ProposedEdit } from "./file-tools.ts";

/** Where proposed edits opened in the editor keep their files, in a folder of each agent's own. */
const EDITS_ROOT = join(tmpdir(), "castro-proposed-edits");

/** This agent's folder for the files of proposed edits, once one was opened in the editor. */
let editsFolder: string | undefined;

/** Deletes what is left of this agent's proposed edits, as it quits. */
export function deleteProposedEditFiles(): void {
	if (editsFolder) rmSync(editsFolder, { recursive: true, force: true });
}

/** What the editor tells the form of a proposed edit. */
export interface EditForm {
	/** Takes your answer, given in the editor, unless the form has one already. */
	answer(choice: { accept: true } | { reject: string }): void;
	say(text: string, warning?: boolean): void;
}

/** What the form says while the edit is open in the editor. */
export const IN_THE_EDITOR = "In the editor: what you leave there is what you accept, here or there";

/** A proposed edit's file, once it is opened in the editor. */
export class ProposedEditFile {
	readonly #edit: ProposedEdit;
	readonly #casterm: CastermPlace;
	readonly #form: EditForm;
	#folder: string | undefined;
	#file: string | undefined;
	/** Ends the edit in Casterm. */
	#shown: AbortController | undefined;

	constructor(edit: ProposedEdit, casterm: CastermPlace, form: EditForm) {
		this.#edit = edit;
		this.#casterm = casterm;
		this.#form = form;
	}

	/** Writes the edit's text to a file named as yours, in a folder of the edit's own. */
	async #write(): Promise<string> {
		editsFolder ??= processFolder(EDITS_ROOT);
		await mkdir(editsFolder, { recursive: true });
		this.#folder = await mkdtemp(join(editsFolder, "edit-"));
		const file = join(this.#folder, basename(this.#edit.path));
		await writeFile(file, this.#edit.after);
		return file;
	}

	/** Shows the edit until you answer it there or it is closed here, keeping what you changed there before. */
	async open(): Promise<void> {
		this.#file ??= await this.#write();
		const { path } = this.#edit;
		const { socket, pane } = this.#casterm;
		this.#shown?.abort();
		const shown = new AbortController();
		this.#shown = shown;
		proposeEdit(new CastermApi(socket), pane, { path, file: this.#file }, shown.signal).then(
			(answer) => {
				if ("closed" in answer) this.#form.say("Closed in the editor; e opens it again as you left it");
				else this.#form.answer(answer);
			},
			(error: Error) => {
				if (shown.signal.aborted) return;
				log("agent", `the proposed edit to ${path} is not in the editor: ${error.message}`);
				this.#form.say(`It is not in the editor: ${error.message}; e opens it again`, true);
			},
		);
	}

	/** What the edit's file holds, which you may have changed in the editor; undefined before it was opened. */
	async read(): Promise<Buffer | undefined> {
		return this.#file ? readFile(this.#file).catch(() => undefined) : undefined;
	}

	/** Closes the edit in the editor and deletes its file; never fails, since the answer is given already. */
	async close(): Promise<void> {
		this.#shown?.abort();
		const folder = this.#folder;
		if (!folder) return;
		await rm(folder, { recursive: true, force: true }).catch((error: Error) =>
			log("agent", `could not delete the proposed edit's file in ${folder}: ${error.message}`),
		);
	}
}
