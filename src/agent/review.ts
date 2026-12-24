// Review of the agent's work (docs/phase-3-plan.md step 5, the spec's "Edits and review"): /review and the global
// shortcut open a picker of the last turn, the session, the task and the earlier turns, from the session's checkpoints
// (src/agent/checkpoint-turns.ts). A review opens in the editor, Casterm's beside the agent or diffview in the
// workspace's editor pane, where you revert changes and files; u in the picker undoes a whole turn. Your next message carries a line saying what you reverted since your
// last, so the agent never redoes what you undid; it rides on the message as the location line does.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CastermApi, castermPlace } from "../casterm/api.ts";
import { takeReverts } from "../casterm/editor.ts";
import { type LeftOut, type TurnRecord, turnsOfSession } from "../checkpoints/checkpoints.ts";
import type { ReviewSpec } from "../editor/open.ts";
import { log } from "../log.ts";
import { editorHasFocus } from "./agent-tui.ts";
import { sessionTurns } from "./checkpoint-turns.ts";
import { linkFor } from "./editor.ts";
import type { RevertedInReview } from "./editor-link.ts";
import { LOCATION_PREFIX, trailingLocationLine } from "./location-line.ts";
import { reviewInWorkspaceEditor } from "./open-in-editor.ts";
import { rising, SHEET, sheetHeight, sheetPaint, showOwnOverlay } from "./own-overlays.ts";
import { type ReviewRow, type ReviewTarget, ReviewView } from "./review-view.ts";
import { taskSession } from "./task-session.ts";
import { undoTurn } from "./undo-turn.ts";

/** What a line naming your reverts starts with. */
export const REVERTED_PREFIX = "Reverted in review: ";

/** The rule that tells the model what the line is, in the cached part of the system prompt. */
export const REVERTED_GUIDELINE = `A user message may carry a line starting "${REVERTED_PREFIX}", which says what the user reverted of your work in Castro's review since their last message, such as a whole turn or some changes in a file. Do not redo what they reverted unless they ask for it.`;

/** How long your message waits for the editor to say what you reverted there. */
const REVERTS_MS = 1500;

/** The whole turns undone from the picker since your last message, as your next message names them. */
let undone: string[] = [];

/** The picker's rows, or why there is nothing to review. */
type ReviewList = { rows: ReviewRow[]; leftOut: LeftOut[] } | { nothing: string };

const quoted = (title: string) => `"${title}"`;

/** What review shows of the session and its task, from their checkpoints. */
export async function reviewList(): Promise<ReviewList> {
	const checkpoints = sessionTurns.checkpoints;
	if (!checkpoints) {
		return {
			nothing:
				"This folder is outside git, so Castro takes no checkpoints of it to review; git init gives it checkpoints",
		};
	}
	await sessionTurns.settled();
	const { root, session } = checkpoints;
	const open = sessionTurns.open;
	const mine = await turnsOfSession(root, session);
	const task = taskSession.current();
	const theTask = task ? await turnsOfTask(root, task.id, [...task.sessions, session]) : [];
	const last = mine.at(-1);
	const targets: ReviewTarget[] = [];
	if (open?.start) {
		targets.push({ kind: "last", title: open.title, base: open.start, time: open.started, running: true });
	} else if (last) {
		targets.push({ kind: "last", title: last.title, base: last.start, time: last.ended, running: false, turn: last });
	}
	const firstStart = mine[0]?.start ?? (open?.start || undefined);
	if (firstStart) {
		const started = mine[0]?.started ?? open?.started ?? Date.now();
		targets.push({ kind: "session", base: firstStart, turns: mine.length + (open ? 1 : 0), time: started });
	}
	if (task && theTask[0]) {
		const sessions = new Set(theTask.map((turn) => turn.session)).size;
		const first = theTask[0];
		targets.push({
			kind: "task",
			name: task.name,
			base: first.start,
			turns: theTask.length,
			sessions,
			time: first.started,
		});
	}
	if (targets.length === 0)
		return { nothing: "Nothing to review yet: Castro takes a checkpoint as each turn starts and ends" };

	const rows: ReviewRow[] = targets.map((target) => ({ kind: "target", target }));
	const shownLast = open ? undefined : last?.end;
	const earlier = (task ? theTask : mine).filter((turn) => turn.files > 0 && turn.end !== shownLast).reverse();
	const bySession = Map.groupBy(earlier, (turn) => turn.session);
	if (earlier.length > 0) rows.push({ kind: "heading", text: "Earlier turns" });
	for (const [id, turns] of bySession) {
		if (bySession.size > 1) {
			const first = turns.at(-1);
			const when = first
				? new Date(first.started).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })
				: "";
			rows.push({ kind: "heading", text: id === session ? "This session" : `Session of ${when}` });
		}
		for (const turn of turns) rows.push({ kind: "target", target: { kind: "turn", turn } });
	}
	const leftOut = open?.leftOut ?? last?.leftOut ?? [];
	return { rows, leftOut };
}

/** A task's turns in every session that worked on it, the oldest first. */
async function turnsOfTask(root: string, task: string, sessions: string[]): Promise<TurnRecord[]> {
	const turns = await Promise.all([...new Set(sessions)].map((session) => turnsOfSession(root, session)));
	return turns
		.flat()
		.filter((turn) => turn.task === task)
		.sort((a, b) => a.started - b.started);
}

/** How what a review shows is named, in the editor and in your next message. */
function labelOf(target: ReviewTarget): string {
	switch (target.kind) {
		case "last":
			return `the turn ${quoted(target.title)}`;
		case "session":
			return "this session";
		case "task":
			return `the task ${quoted(target.name)}`;
		case "turn":
			return `the turn ${quoted(target.turn.title)}`;
	}
}

/** Opens a review in the workspace's editor. */
async function openReview(ctx: ExtensionContext, target: ReviewTarget, leftOut: LeftOut[]): Promise<void> {
	const checkpoints = sessionTurns.checkpoints;
	if (!checkpoints) return;
	const range = target.kind === "turn" ? { base: target.turn.start, to: target.turn.end } : { base: target.base };
	const spec: ReviewSpec = {
		root: checkpoints.root,
		session: checkpoints.session,
		label: labelOf(target),
		...range,
		leftOut,
	};
	const said = await reviewInWorkspaceEditor(ctx.cwd, spec);
	if (said) ctx.ui.notify(said, "info");
}

/** Undoes a whole turn, once you confirm, and says what it left. */
async function undoWithConfirm(ctx: ExtensionContext, turn: TurnRecord): Promise<void> {
	const checkpoints = sessionTurns.checkpoints;
	if (!checkpoints) return;
	const files = `${turn.files} ${turn.files === 1 ? "file" : "files"}`;
	const sure = await ctx.ui.confirm(
		`Undo the turn ${quoted(turn.title)}?`,
		`The ${files} it changed go back to how it found them, and those it created are deleted; a file changed since goes back only where the turn's change still fits.`,
	);
	if (!sure) return;
	const result = await undoTurn(checkpoints.root, turn, linkFor(ctx.cwd));
	const except = result.left.map((file) => file.path);
	undone.push(
		`the turn ${quoted(turn.title)}${except.length > 0 ? `, except ${listed(except)}, which changed since` : ""}`,
	);
	if (result.left.length === 0) {
		ctx.ui.notify(`Undid the turn ${quoted(turn.title)}`, "info");
		return;
	}
	const why = result.left.map((file) => `${file.path}: ${file.why}`).join("\n");
	ctx.ui.notify(
		`Undid the turn ${quoted(turn.title)}, except in ${result.left.length === 1 ? "one file" : `${result.left.length} files`}, which review shows:\n${why}`,
		"warning",
	);
}

const listed = (items: readonly string[]) =>
	items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** Shows the review picker, then does what you chose in it. */
export async function showReview(ctx: ExtensionContext): Promise<void> {
	const list = await reviewList();
	if ("nothing" in list) {
		ctx.ui.notify(list.nothing, "info");
		return;
	}
	const chosen = await showOwnOverlay(() =>
		ctx.ui.custom<{ open: ReviewTarget } | { undo: TurnRecord } | undefined>(
			(tui, _theme, _keybindings, done) =>
				rising(
					tui,
					new ReviewView({
						rows: list.rows,
						paint: sheetPaint,
						requestRender: () => tui.requestRender(),
						height: () => sheetHeight(tui.terminal.rows, 10),
						open: (target) => done({ open: target }),
						undo: (turn) => done({ undo: turn }),
						close: () => done(undefined),
					}),
				),
			SHEET,
		),
	);
	try {
		if (chosen && "open" in chosen) await openReview(ctx, chosen.open, list.leftOut);
		else if (chosen && "undo" in chosen) await undoWithConfirm(ctx, chosen.undo);
	} catch (error) {
		log("agent", `review failed: ${(error as Error).message}`);
		ctx.ui.notify(`Review failed: ${(error as Error).message}`, "error");
	}
}

/** What you reverted in the editor in reviews of a session since your last message, or none when the editor is silent. */
async function takeEditorReverts(cwd: string, session: string): Promise<RevertedInReview[]> {
	const casterm = castermPlace();
	if (!casterm) return linkFor(cwd).takeReverts(session, Date.now() + REVERTS_MS);
	return takeReverts(new CastermApi(casterm.socket), session, REVERTS_MS).catch((error: Error) => {
		log("agent", `could not ask what you reverted: ${error.message}`);
		return [];
	});
}

/** The line your next message carries, naming what you reverted since your last, if anything. */
export function revertedLine(wholeTurns: readonly string[], inEditor: readonly RevertedInReview[]): string | undefined {
	const items = [...wholeTurns];
	for (const review of inEditor) {
		const files = Object.entries(review.files).map(([path, what]) =>
			what === "file" ? `${path}, the whole file` : `${path}, ${what} ${what === 1 ? "hunk" : "hunks"}`,
		);
		if (files.length > 0) items.push(`${files.join("; ")} (reviewing ${review.label})`);
	}
	return items.length > 0 ? `${REVERTED_PREFIX}${items.join("; ")}` : undefined;
}

let shortcutContext: ExtensionContext | undefined;

/** Opens the review picker for the global shortcut; says why it could not. */
export function reviewFromShortcut(): string | undefined {
	const ctx = shortcutContext;
	if (!ctx) return "It is between sessions; try again";
	if (ctx.mode !== "tui") return "It runs without a terminal interface";
	if (!editorHasFocus()) return "It has a dialog open; answer it first";
	void showReview(ctx).catch((error: Error) => ctx.ui.notify(`Review failed: ${error.message}`, "error"));
	return undefined;
}

export function reviewInterface(pi: ExtensionAPI): void {
	pi.registerCommand("review", {
		description: "Review the agent's work: its last turn, this session, its task or an earlier turn, in the editor",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") {
				const list = await reviewList();
				ctx.ui.notify("nothing" in list ? list.nothing : "Review opens in the agent's terminal interface", "info");
				return;
			}
			await showReview(ctx);
		},
	});

	pi.on("session_start", (_event, ctx) => {
		shortcutContext = ctx;
		undone = [];
	});
	pi.on("session_shutdown", () => {
		shortcutContext = undefined;
	});

	pi.on("before_agent_start", (event) => {
		const guidelines = event.systemPromptOptions.promptGuidelines;
		if (guidelines && !guidelines.includes(REVERTED_GUIDELINE)) guidelines.push(REVERTED_GUIDELINE);
	});

	pi.on("input", async (event, ctx) => {
		if (event.source === "extension" || event.text.trimStart().startsWith("/")) return;
		const checkpoints = sessionTurns.checkpoints;
		const inEditor = checkpoints ? await takeEditorReverts(ctx.cwd, checkpoints.session) : [];
		const line = revertedLine(undone, inEditor);
		undone = [];
		if (!line) return;
		log("agent", `your message carries what you reverted in review: ${line.slice(REVERTED_PREFIX.length)}`);
		const location = trailingLocationLine(event.text);
		if (!location?.startsWith(LOCATION_PREFIX)) return { action: "transform", text: `${event.text}\n\n${line}` };
		const before = event.text.slice(0, event.text.lastIndexOf(location)).trimEnd();
		return { action: "transform", text: `${before}\n\n${line}\n\n${location}` };
	});
}
