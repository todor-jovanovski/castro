// Ask before editing (docs/phase-3-plan.md step 6, the spec's "Edits and review"): a switch of each session, /ask or its
// key in the agent, shown in the status line and kept in the session, as unfocused is, and off in every new session.
// While it is on, each edit and write of the agent's is a proposed edit: a dialog shows its diff, and you accept it,
// reject it with what you say to the agent, or open it in the editor's diffview and change it there, where what you
// leave on the right is what you accept, in the dialog or in the editor itself. The orchestrator and herdr show the
// session waiting on you meanwhile, with the file as the question, and the system prompt has the agent change files
// only with edit and write.
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
	type ExtensionAPI,
	type ExtensionContext,
	type ExtensionUIContext,
	generateDiffString,
	renderDiff,
} from "@earendil-works/pi-coding-agent";
import { log } from "../log.ts";
import { processFolder } from "../processes.ts";
import { registerAgentKeys } from "./agent-keys.ts";
import { carrySwitch } from "./carried-switches.ts";
import type { EditAnswerFromEditor, EditorLink } from "./editor-link.ts";
import { diffText, EDITOR_FILE_MS, type EditAnswer, type EditAsker, type ProposedEdit } from "./file-tools.ts";
import { proposedEditInWorkspaceEditor } from "./open-in-editor.ts";
import { askWithComponent, OVERLAY, overlayHeight, paintOf } from "./own-overlays.ts";
import { type EditChoice, ProposedEditView } from "./proposed-edit-view.ts";

/** The session entries that keep whether the session asks before editing. */
const ASK_ENTRY = "castro-ask";
const STATUS = "castro-ask";
/** How often the dialog reads the proposed edit again while it is open in the editor, where you change it. */
const REREAD_MS = 500;
/** Where proposed edits opened in the editor keep their files, in a folder of each agent's own. */
const EDITS_ROOT = join(tmpdir(), "castro-proposed-edits");

/** This agent's folder for the files of proposed edits, once one was opened in the editor. */
let editsFolder: string | undefined;

/** The dialogs of the proposed edits open in the editor, by the edit's file there, which take your answer given there. */
const answersFromEditor = new Map<string, (choice: EditChoice) => void>();

/** Gives your answer to a proposed edit, given in the editor, to its dialog, if it still asks. */
export function answerFromEditor(answer: EditAnswerFromEditor): void {
	const take = answersFromEditor.get(answer.file);
	if (!take) {
		log("agent", `the editor answered a proposed edit the agent no longer asks about, in ${answer.file}`);
		return;
	}
	take("accept" in answer ? { accept: true } : { reject: answer.reject });
}

/** The rule that has the model change files only with edit and write while it asks, in the system prompt. */
export const ASK_GUIDELINE =
	"Ask before editing is on: the user sees each edit and write before it is made, and accepts it, changes it or rejects it. Change files only with the edit and write tools while it is on, never with bash or another command that writes files, such as a redirection, sed -i, a script or a code generator; when the user rejects an edit, do what they said instead rather than making it again.";

/** Whether the session asks before editing. */
let asking = false;

/** What a proposed edit's dialog asks. */
function questionOf(edit: Pick<ProposedEdit, "tool" | "before" | "shown">): string {
	const verb = !edit.before ? "Create" : edit.tool === "write" ? "Write" : "Edit";
	return `${verb} ${edit.shown}?`;
}

/** The lines that show what an edit changes in a file, as pi draws an edit's diff. */
function diffLines(before: string, after: string): string[] {
	if (before === after) return [];
	return renderDiff(generateDiffString(before, after).diff).split("\n");
}

/** A proposed edit's files for the editor: the edit, which you change there, and an empty file where yours is not. */
class ProposedEditFiles {
	readonly #edit: ProposedEdit;
	#folder: string | undefined;
	#file: string | undefined;

	constructor(edit: ProposedEdit) {
		this.#edit = edit;
	}

	/** The proposed edit's file, once it was opened in the editor. */
	get file(): string | undefined {
		return this.#file;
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

	/** Writes the edit's file for the editor, once, and returns its path. */
	async prepare(): Promise<string> {
		const { path, after } = this.#edit;
		const file = join(await this.#ownFolder(), "proposed", basename(path));
		if (!this.#file) {
			await mkdir(dirname(file), { recursive: true });
			await writeFile(file, after);
			this.#file = file;
		}
		return file;
	}

	/** Opens the edit in the workspace's editor, keeping what you changed there before; says what you should know. */
	async open(cwd: string): Promise<string | undefined> {
		const { path, shown, before } = this.#edit;
		const file = await this.prepare();
		let left = path;
		if (!before) {
			left = join(await this.#ownFolder(), "new", basename(path));
			await mkdir(dirname(left), { recursive: true });
			await writeFile(left, "");
		}
		return proposedEditInWorkspaceEditor(cwd, { path, file, left, shown, agent: process.pid });
	}

	/** What the edit's file holds, which you may have changed in the editor. */
	async read(): Promise<Buffer | undefined> {
		return this.#file ? readFile(this.#file).catch(() => undefined) : undefined;
	}

	/** What you left of the edit in the editor, which writes it to its file once more first. */
	async take(link: EditorLink | undefined): Promise<Buffer | undefined> {
		const file = this.#file;
		if (!file) return undefined;
		const why = await link?.proposedEdit("take", file, Date.now() + EDITOR_FILE_MS);
		if (why) log("agent", `the editor did not write the proposed edit to ${this.#edit.path} once more: ${why}`);
		return this.read();
	}

	/** Closes the edit in the editor and deletes its files; never fails, since the answer is given already. */
	async close(link: EditorLink | undefined): Promise<void> {
		const folder = this.#folder;
		if (!folder) return;
		if (this.#file) {
			const why = await link?.proposedEdit("close", this.#file, Date.now() + EDITOR_FILE_MS);
			if (why) log("agent", `the editor did not close the proposed edit to ${this.#edit.path}: ${why}`);
		}
		await rm(folder, { recursive: true, force: true }).catch((error: Error) =>
			log("agent", `could not delete the proposed edit's files in ${folder}: ${error.message}`),
		);
	}
}

/** What the dialog says while the edit is open in the editor. */
const IN_THE_EDITOR = "In the editor: what you leave on the right is what you accept, here or there";

/** What a call fails with when it is stopped, as pi's tools fail. */
const aborted = () => new Error("Operation aborted");

/** Asks you about a proposed edit in its dialog, until you answer it or the call stops. */
async function propose(
	ctx: ExtensionContext,
	link: EditorLink | undefined,
	edit: ProposedEdit,
	signal: AbortSignal | undefined,
): Promise<EditAnswer> {
	if (signal?.aborted) throw aborted();
	const question = questionOf(edit);
	const before = diffText(edit.before);
	const files = new ProposedEditFiles(edit);
	let current = edit.after;
	let view: ProposedEditView | undefined;
	let render = () => {};
	let rereading: NodeJS.Timeout | undefined;
	const reread = async () => {
		const read = await files.read();
		if (read && !read.equals(current)) {
			current = read;
			if (read.equals(edit.after)) view?.say(IN_THE_EDITOR);
			else view?.say("Changed in the editor: accepting takes it as it is there", true);
			render();
		}
	};
	/** Opening the edit in the editor, while it is under way, which a second e leaves alone. */
	let opening: Promise<void> | undefined;
	const open = async () => {
		view?.say("Opening it in the editor…");
		try {
			// Before the editor shows it, so an answer given there as soon as it shows reaches the dialog.
			const file = await files.prepare();
			if (!answered) {
				answersFromEditor.set(file, (choice) => {
					log("agent", `you answered its edit to ${edit.path} in the editor`);
					view?.answer(choice);
				});
			}
			const said = await files.open(ctx.cwd);
			view?.say(said ?? IN_THE_EDITOR);
			rereading ??= setInterval(() => void reread(), REREAD_MS);
		} catch (error) {
			log("agent", `could not open the proposed edit to ${edit.path} in the editor: ${(error as Error).message}`);
			view?.say(`Could not open it in the editor: ${(error as Error).message}`, true);
		} finally {
			opening = undefined;
		}
	};
	/** Whether the dialog was answered, after which an answer from the editor is no longer taken. */
	let answered = false;
	log("agent", `asks you about its edit to ${edit.path}`);
	try {
		const choice = await askWithComponent(question, () =>
			ctx.ui.custom<EditChoice>((tui, _theme, _keybindings, done) => {
				render = () => tui.requestRender();
				const stopped = () => done({ stop: true });
				signal?.addEventListener("abort", stopped, { once: true });
				view = new ProposedEditView({
					question,
					edited: () => diffText(current),
					diff: (edited) => diffLines(before, edited),
					paint: () => paintOf(ctx),
					requestRender: render,
					height: () => overlayHeight(tui.terminal.rows, 12),
					openInEditor: () => {
						opening ??= open();
					},
					done: (choice) => {
						signal?.removeEventListener("abort", stopped);
						done(choice);
					},
				});
				return view;
			}, OVERLAY),
		);
		clearInterval(rereading);
		if (!choice || "stop" in choice) {
			if (!signal?.aborted) ctx.abort();
			throw aborted();
		}
		if ("reject" in choice) {
			log("agent", `you rejected its edit to ${edit.path}`);
			return { rejected: choice.reject };
		}
		const accepted = (await files.take(link)) ?? current;
		log("agent", `you accepted its edit to ${edit.path}${accepted.equals(edit.after) ? "" : ", as you changed it"}`);
		return { accepted };
	} finally {
		answered = true;
		if (files.file) answersFromEditor.delete(files.file);
		clearInterval(rereading);
		// Answered while it was still opening in the editor, it is closed there once it opened, without holding the call.
		const pending = opening;
		if (pending) void pending.then(() => files.close(link));
		else await files.close(link);
	}
}

/** What asks you about the agent's edits in a session while it asks before editing, or nothing while it does not. */
export function editAsker(ctx: ExtensionContext, link: EditorLink | undefined): EditAsker | undefined {
	if (!asking) return undefined;
	if (ctx.mode !== "tui") {
		return {
			propose: async (edit) => {
				throw new Error(
					`Ask before editing is on in this session, and this run has no one to ask, so ${edit.shown} was not changed.`,
				);
			},
			tell: (message) => console.error(message),
		};
	}
	return {
		propose: (edit, signal) => propose(ctx, link, edit, signal),
		tell: (message) => ctx.ui.notify(message, "warning"),
	};
}

export function askBeforeEditing(pi: ExtensionAPI): void {
	let ui: ExtensionUIContext | undefined;

	const showStatus = () => ui?.setStatus(STATUS, asking ? ui.theme.fg("warning", "ask before editing") : undefined);

	const turn = (on: boolean, ctx: ExtensionContext) => {
		asking = on;
		pi.appendEntry(ASK_ENTRY, { on });
		log("agent", on ? "the session asks before editing" : "the session no longer asks before editing");
		showStatus();
		ctx.ui.notify(
			on
				? "Ask before editing is on: each edit and write of the agent's waits for you to accept, change or reject it"
				: "Ask before editing is off",
			"info",
		);
	};

	pi.registerCommand("ask", {
		description: "Ask before editing: each edit and write of the agent's waits for you to accept, change or reject it",
		getArgumentCompletions: (prefix) =>
			["on", "off"].filter((value) => value.startsWith(prefix.trim())).map((value) => ({ value, label: value })),
		handler: async (args, ctx) => {
			const wanted = args.trim().toLowerCase();
			if (wanted !== "" && wanted !== "on" && wanted !== "off") {
				ctx.ui.notify("/ask turns ask before editing on or off; /ask on and /ask off say which", "warning");
				return;
			}
			turn(wanted === "" ? !asking : wanted === "on", ctx);
		},
	});

	registerAgentKeys(pi, { "toggle-ask": (ctx) => turn(!asking, ctx) });
	carrySwitch(ASK_ENTRY, () => (asking ? { on: true } : undefined));

	pi.on("session_start", (_event, ctx) => {
		ui = ctx.mode === "tui" ? ctx.ui : undefined;
		asking = false;
		for (const entry of ctx.sessionManager.getEntries()) {
			if (entry.type === "custom" && entry.customType === ASK_ENTRY) {
				asking = (entry.data as { on?: boolean } | undefined)?.on === true;
			}
		}
		showStatus();
	});

	pi.on("session_shutdown", (event) => {
		ui?.setStatus(STATUS, undefined);
		ui = undefined;
		if (event.reason === "quit" && editsFolder) rmSync(editsFolder, { recursive: true, force: true });
	});

	pi.on("before_agent_start", (event) => {
		const guidelines = event.systemPromptOptions.promptGuidelines;
		if (!guidelines) return;
		const at = guidelines.indexOf(ASK_GUIDELINE);
		if (asking && at === -1) guidelines.push(ASK_GUIDELINE);
		else if (!asking && at !== -1) guidelines.splice(at, 1);
	});
}
