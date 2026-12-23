// A proposed edit in the editor (docs/phase-3-plan.md step 6): a file with the text yours would have, which you change
// there, in Casterm beside the agent or in the editor server's diffview. What you leave in it is what you accept, and an
// answer you give there goes to the edit's dialog in the agent.
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { CastermApi, type CastermPlace, castermPlace } from "../casterm/api.ts";
import { proposeEdit } from "../casterm/editor.ts";
import { log } from "../log.ts";
import { processFolder } from "../processes.ts";
import type { EditAnswerFromEditor, EditorLink } from "./editor-link.ts";
import { EDITOR_FILE_MS, type ProposedEdit } from "./file-tools.ts";
import { proposedEditInWorkspaceEditor } from "./open-in-editor.ts";

/** Where proposed edits opened in the editor keep their files, in a folder of each agent's own. */
const EDITS_ROOT = join(tmpdir(), "castro-proposed-edits");

/** This agent's folder for the files of proposed edits, once one was opened in the editor. */
let editsFolder: string | undefined;

/** Deletes what is left of this agent's proposed edits, as it quits. */
export function deleteProposedEditFiles(): void {
	if (editsFolder) rmSync(editsFolder, { recursive: true, force: true });
}

/** What the editor tells the dialog of a proposed edit. */
export interface EditDialog {
	/** Takes your answer, given in the editor, unless the dialog has one already. */
	answer(choice: { accept: true } | { reject: string }): void;
	say(text: string, warning?: boolean): void;
}

/** The dialogs of the proposed edits open in the editor server, by the edit's file there. */
const dialogs = new Map<string, EditDialog>();

/** Gives your answer to a proposed edit, given in the editor server, to its dialog, if it still asks. */
export function answerFromEditor(answer: EditAnswerFromEditor): void {
	const dialog = dialogs.get(answer.file);
	if (!dialog) {
		log("agent", `the editor answered a proposed edit the agent no longer asks about, in ${answer.file}`);
		return;
	}
	dialog.answer("accept" in answer ? { accept: true } : { reject: answer.reject });
}

/** What the dialog says while the edit is open in the editor. */
export const IN_THE_EDITOR = "In the editor: what you leave there is what you accept, here or there";

/** A proposed edit's files, once it is opened in the editor. */
export class ProposedEditFiles {
	readonly #edit: ProposedEdit;
	readonly #link: EditorLink | undefined;
	readonly #dialog: EditDialog;
	#folder: string | undefined;
	#file: string | undefined;
	/** Ends the edit in Casterm. */
	#inCasterm: AbortController | undefined;

	constructor(edit: ProposedEdit, link: EditorLink | undefined, dialog: EditDialog) {
		this.#edit = edit;
		this.#link = link;
		this.#dialog = dialog;
	}

	/** The edit's own folder in this agent's, made once. */
	async #ownFolder(): Promise<string> {
		if (!this.#folder) {
			editsFolder ??= processFolder(EDITS_ROOT);
			await mkdir(editsFolder, { recursive: true });
			this.#folder = await mkdtemp(join(editsFolder, "edit-"));
		}
		return this.#folder;
	}

	/** Writes a file named as yours, in a folder of the edit's, and returns its path. */
	async #write(kind: "proposed" | "new", content: Buffer | string): Promise<string> {
		const file = join(await this.#ownFolder(), kind, basename(this.#edit.path));
		await mkdir(dirname(file), { recursive: true });
		await writeFile(file, content);
		return file;
	}

	/** Opens the edit in the editor, keeping what you changed there before; says what you should know, if anything. */
	async open(cwd: string): Promise<string | undefined> {
		this.#file ??= await this.#write("proposed", this.#edit.after);
		const file = this.#file;
		const casterm = castermPlace();
		if (casterm) {
			this.#showInCasterm(casterm, file);
			return undefined;
		}
		const { path, shown, before } = this.#edit;
		const left = before ? path : await this.#write("new", "");
		// Before the editor shows it, so an answer given there as soon as it shows reaches the dialog.
		dialogs.set(file, this.#dialog);
		return proposedEditInWorkspaceEditor(cwd, { path, file, left, shown, agent: process.pid });
	}

	/** Shows the edit in Casterm, where it stays until you answer it there or it is closed here. */
	#showInCasterm({ socket, pane }: CastermPlace, file: string): void {
		const { path } = this.#edit;
		this.#inCasterm?.abort();
		const shown = new AbortController();
		this.#inCasterm = shown;
		proposeEdit(new CastermApi(socket), pane, { path, file }, shown.signal).then(
			(answer) => {
				if ("closed" in answer) this.#dialog.say("Closed in the editor; e opens it again as you left it");
				else this.#dialog.answer(answer);
			},
			(error: Error) => {
				if (shown.signal.aborted) return;
				log("agent", `the proposed edit to ${path} is not in the editor: ${error.message}`);
				this.#dialog.say(`It is not in the editor: ${error.message}; e opens it again`, true);
			},
		);
	}

	/** What the edit's file holds, which you may have changed in the editor. */
	async read(): Promise<Buffer | undefined> {
		return this.#file ? readFile(this.#file).catch(() => undefined) : undefined;
	}

	/** What you left of the edit in the editor, where an editor server writes it to its file once more first. */
	async take(): Promise<Buffer | undefined> {
		if (this.#file && !this.#inCasterm) {
			const why = await this.#link?.proposedEdit("take", this.#file, Date.now() + EDITOR_FILE_MS);
			if (why) log("agent", `the editor did not write the proposed edit to ${this.#edit.path} once more: ${why}`);
		}
		return this.read();
	}

	/** Closes the edit in the editor and deletes its files; never fails, since the answer is given already. */
	async close(): Promise<void> {
		const folder = this.#folder;
		if (!folder) return;
		this.#inCasterm?.abort();
		if (this.#file && !this.#inCasterm) {
			dialogs.delete(this.#file);
			const why = await this.#link?.proposedEdit("close", this.#file, Date.now() + EDITOR_FILE_MS);
			if (why) log("agent", `the editor did not close the proposed edit to ${this.#edit.path}: ${why}`);
		}
		await rm(folder, { recursive: true, force: true }).catch((error: Error) =>
			log("agent", `could not delete the proposed edit's files in ${folder}: ${error.message}`),
		);
	}
}
