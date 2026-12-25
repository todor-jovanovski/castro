// Ask before editing (the spec's "Edits and review"): a switch of each session, /ask or its key in the agent, shown in
// the foot and kept in the session, as unfocused is, and off in every new session. While it is on, each edit and write of
// the agent's is a proposed edit: a form shows what it changes, and you accept it, reject it with what you say to the
// agent, or in Casterm open it in the editor and change it there, where what you leave is what you accept, in the form or
// in the editor itself. The orchestrator and Casterm show the session waiting on you meanwhile, with the file as the
// question, and the system prompt has the agent change files only with edit and write.
import {
	type ExtensionAPI,
	type ExtensionContext,
	type ExtensionUIContext,
	generateDiffString,
	getLanguageFromPath,
} from "@earendil-works/pi-coding-agent";
import { castermPlace } from "../casterm/api.ts";
import { log } from "../log.ts";
import { type DiffLine, parseDiff } from "../tui/change.ts";
import { TOGGLE_ASK } from "./agent-keys.ts";
import { carrySwitch } from "./carried-switches.ts";
import { diffText, type EditAnswer, type EditAsker, type ProposedEdit } from "./file-tools.ts";
import { highlighted } from "./look/look.ts";
import { askWithComponent, sheetHeight, sheetPaint } from "./own-overlays.ts";
import { deleteProposedEditFiles, IN_THE_EDITOR, ProposedEditFile } from "./proposed-edit-files.ts";
import { type EditChoice, ProposedEditView } from "./proposed-edit-view.ts";
import { ASK_STATUS } from "./statuses.ts";

/** The session entries that keep whether the session asks before editing. */
const ASK_ENTRY = "castro-ask";
/** How often the form reads the proposed edit again while it is open in the editor, where you change it. */
const REREAD_MS = 500;

/** The rule that has the model change files only with edit and write while it asks, in the system prompt. */
export const ASK_GUIDELINE =
	"Ask before editing is on: the user sees each edit and write before it is made, and accepts it, changes it or rejects it. Change files only with the edit and write tools while it is on, never with bash or another command that writes files, such as a redirection, sed -i, a script or a code generator; when the user rejects an edit, do what they said instead rather than making it again.";

/** Whether the session asks before editing. */
let asking = false;

/** What a proposed edit's form asks. */
function questionOf(edit: Pick<ProposedEdit, "tool" | "before" | "shown">): string {
	const verb = !edit.before ? "Create" : edit.tool === "write" ? "Write" : "Edit";
	return `${verb} ${edit.shown}?`;
}

/** What an edit changes in a file. */
function changeOf(before: string, after: string): DiffLine[] {
	return before === after ? [] : parseDiff(generateDiffString(before, after).diff);
}

/** What a call fails with when it is stopped, as pi's tools fail. */
const aborted = () => new Error("Operation aborted");

/** Asks you about a proposed edit in its form, until you answer it or the call stops. */
async function propose(
	ctx: ExtensionContext,
	edit: ProposedEdit,
	signal: AbortSignal | undefined,
): Promise<EditAnswer> {
	if (signal?.aborted) throw aborted();
	const question = questionOf(edit);
	const before = diffText(edit.before);
	let current = edit.after;
	let view: ProposedEditView | undefined;
	let render = () => {};
	let rereading: NodeJS.Timeout | undefined;
	const casterm = castermPlace();
	const file =
		casterm &&
		new ProposedEditFile(edit, casterm, {
			answer: (choice) => {
				log("agent", `you answered its edit to ${edit.path} in the editor`);
				view?.answer(choice);
			},
			say: (text, warning) => view?.say(text, warning),
		});
	const reread = async () => {
		const read = await file?.read();
		if (read && !read.equals(current)) {
			current = read;
			if (read.equals(edit.after)) view?.say(IN_THE_EDITOR);
			else view?.say("Changed in the editor: accepting takes it as it is there", true);
			render();
		}
	};
	/** Opening the edit in the editor, while it is under way, which a second e leaves alone. */
	let opening: Promise<void> | undefined;
	const open = async (file: ProposedEditFile) => {
		view?.say("Opening it in the editor…");
		try {
			await file.open();
			view?.say(IN_THE_EDITOR);
			rereading ??= setInterval(() => void reread(), REREAD_MS);
		} catch (error) {
			log("agent", `could not open the proposed edit to ${edit.path} in the editor: ${(error as Error).message}`);
			view?.say(`Could not open it in the editor: ${(error as Error).message}`, true);
		} finally {
			opening = undefined;
		}
	};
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
					change: (edited) => changeOf(before, edited),
					highlight: (code) => highlighted(code.join("\n"), getLanguageFromPath(edit.path)),
					paint: sheetPaint,
					requestRender: render,
					height: () => sheetHeight(tui.terminal.rows, 14),
					openInEditor:
						file &&
						(() => {
							opening ??= open(file);
						}),
					done: (choice) => {
						signal?.removeEventListener("abort", stopped);
						done(choice);
					},
				});
				return view;
			}),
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
		const accepted = (await file?.read()) ?? current;
		log("agent", `you accepted its edit to ${edit.path}${accepted.equals(edit.after) ? "" : ", as you changed it"}`);
		return { accepted };
	} finally {
		clearInterval(rereading);
		// Answered while it was still opening in the editor, it is closed there once it opened, without holding the call.
		const pending = opening;
		if (pending) void pending.then(() => file?.close());
		else await file?.close();
	}
}

/** What asks you about the agent's edits in a session while it asks before editing, or nothing while it does not. */
export function editAsker(ctx: ExtensionContext): EditAsker | undefined {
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
		propose: (edit, signal) => propose(ctx, edit, signal),
		tell: (message) => ctx.ui.notify(message, "warning"),
	};
}

export function askBeforeEditing(pi: ExtensionAPI): void {
	let ui: ExtensionUIContext | undefined;

	const showStatus = () => ui?.setStatus(ASK_STATUS, asking ? "asks before editing" : undefined);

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

	pi.registerShortcut(TOGGLE_ASK, {
		description: "Toggle ask before editing, which has each edit of the agent's wait for you to accept it",
		handler: (ctx) => turn(!asking, ctx),
	});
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
		ui?.setStatus(ASK_STATUS, undefined);
		ui = undefined;
		if (event.reason === "quit") deleteProposedEditFiles();
	});

	pi.on("before_agent_start", (event) => {
		const guidelines = event.systemPromptOptions.promptGuidelines;
		if (!guidelines) return;
		const at = guidelines.indexOf(ASK_GUIDELINE);
		if (asking && at === -1) guidelines.push(ASK_GUIDELINE);
		else if (!asking && at !== -1) guidelines.splice(at, 1);
	});
}
