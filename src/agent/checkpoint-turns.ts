// The session's turns and their checkpoints (ADR-0006, CONTEXT.md's Turn and Checkpoint): a turn is the agent working
// from when it starts until it stops and waits, whatever started it, your message, a background command's end or a
// continued session's start; steering and queued messages join the turn they arrive in. Castro takes a checkpoint as a
// turn starts, before the agent does anything, and as it settles, so what you change between turns stays out of a
// turn's review. A folder outside git has none. Checkpoints a session no longer needs are deleted as a later session
// starts: a task's while it is open and for 30 days after it finishes, and a session's without a task for 30 days
// after its last turn. It lives at module level, since pi rebuilds the extension runtime on /reload.
import { readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { alive } from "../background/commands.ts";
import {
	checkpointedSessions,
	deleteSessionCheckpoints,
	type LeftOut,
	SessionCheckpoints,
	type TurnRecord,
} from "../checkpoints/checkpoints.ts";
import { folderOnly, type Workspace, workspaceOf } from "../editor/workspace.ts";
import { textOf } from "../history/session-facts.ts";
import { log } from "../log.ts";
import { findTask } from "../tasks/tasks.ts";
import { taskSession } from "./task-session.ts";

/** How long checkpoints are kept after the task they belong to finishes, or a session's last turn without one. */
export const CHECKPOINTS_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const INDEX_ROOT = join(tmpdir(), "castro-checkpoints");

/** A turn under way, from the checkpoint it started at. */
export interface OpenTurn {
	turn: number;
	start: string;
	task?: string;
	title: string;
	started: number;
	leftOut: LeftOut[];
}

/** The session's checkpoints as the agent keeps track of them. */
class SessionTurns {
	#checkpoints: SessionCheckpoints | undefined;
	#workspace: Workspace | undefined;
	#open: OpenTurn | undefined;
	/** The checkpoint at the end of the turn that ended last, once it is taken. */
	#closing: Promise<TurnRecord | undefined> = Promise.resolve(undefined);
	/** The repositories whose old checkpoints this process looked for. */
	readonly #pruned = new Set<string>();

	/** The session's checkpoints, or undefined outside git. */
	get checkpoints(): SessionCheckpoints | undefined {
		return this.#checkpoints;
	}

	get workspace(): Workspace | undefined {
		return this.#workspace;
	}

	/** The turn under way, if the agent works. */
	get open(): OpenTurn | undefined {
		return this.#open;
	}

	/** Waits for the checkpoint of the turn that ended last. */
	settled(): Promise<TurnRecord | undefined> {
		return this.#closing;
	}

	start(ctx: ExtensionContext): void {
		const session = ctx.sessionManager.getSessionId();
		if (this.#checkpoints?.session === session) return;
		this.#open = undefined;
		this.#workspace = taskSession.workspace ?? workspaceOfCwd(ctx.cwd);
		this.#checkpoints = this.#workspace.git
			? new SessionCheckpoints(this.#workspace.root, session, indexFile(session))
			: undefined;
		if (this.#checkpoints) void this.#prune(this.#workspace, session);
	}

	/** Takes the checkpoint a turn starts from, unless one is under way; never stops the turn. */
	async openTurn(title: string): Promise<void> {
		const checkpoints = this.#checkpoints;
		if (!checkpoints || this.#open) return;
		const task = taskSession.current()?.id;
		const started = Date.now();
		// Held at once, so a second start while the checkpoint is taken joins this turn.
		const opening: OpenTurn = { turn: 0, start: "", ...(task ? { task } : {}), title, started, leftOut: [] };
		this.#open = opening;
		try {
			const { turn, start, leftOut } = await checkpoints.startTurn(task);
			Object.assign(opening, { turn, start, leftOut });
			log("agent", `took the checkpoint turn ${turn} starts from in ${checkpoints.root}: ${start.slice(0, 12)}`);
		} catch (error) {
			if (this.#open === opening) this.#open = undefined;
			log("agent", `could not take a checkpoint as a turn started in ${checkpoints.root}: ${(error as Error).message}`);
		}
	}

	/** Takes the checkpoint the turn under way ends at. */
	closeTurn(): Promise<TurnRecord | undefined> {
		const open = this.#open;
		const checkpoints = this.#checkpoints;
		this.#open = undefined;
		if (!open?.start || !checkpoints) return this.#closing;
		const closing = checkpoints.endTurn(open).then(
			(record) => {
				log("agent", `took the checkpoint turn ${record.turn} ended at, which changed ${record.files} files`);
				return record;
			},
			(error: Error) => {
				log("agent", `could not take a checkpoint as turn ${open.turn} ended: ${error.message}`);
				return undefined;
			},
		);
		this.#closing = closing;
		return closing;
	}

	/** Deletes, in the background, the checkpoints of sessions no longer kept, once per repository and process. */
	async #prune(workspace: Workspace, session: string): Promise<void> {
		if (this.#pruned.has(workspace.root)) return;
		this.#pruned.add(workspace.root);
		try {
			const now = Date.now();
			for (const facts of await checkpointedSessions(workspace.root)) {
				if (facts.session === session || !(now - facts.time > CHECKPOINTS_KEPT_MS)) continue;
				const kept = facts.tasks.some((id) => {
					const task = findTask(workspace.projectDir, id);
					return task && (task.status === "open" || now - (task.finished ?? 0) < CHECKPOINTS_KEPT_MS);
				});
				if (kept) continue;
				await deleteSessionCheckpoints(workspace.root, facts.session);
				log("agent", `deleted the checkpoints of session ${facts.session} in ${workspace.root}, no longer kept`);
			}
		} catch (error) {
			log("agent", `could not look for old checkpoints in ${workspace.root}: ${(error as Error).message}`);
		}
	}

	/** Removes the indexes of this process, as it quits. */
	removeIndexes(): void {
		rmSync(join(INDEX_ROOT, String(process.pid)), { recursive: true, force: true });
	}
}

function workspaceOfCwd(cwd: string): Workspace {
	try {
		return workspaceOf(cwd);
	} catch {
		return folderOnly(cwd);
	}
}

/** The index a session's snapshots are made in, in a folder of the process's own, removing those of processes gone. */
function indexFile(session: string): string {
	try {
		for (const name of readdirSync(INDEX_ROOT)) {
			const pid = Number(name);
			if (Number.isInteger(pid) && pid !== process.pid && !alive(pid)) {
				rmSync(join(INDEX_ROOT, name), { recursive: true, force: true });
			}
		}
	} catch {
		// None yet.
	}
	return join(INDEX_ROOT, String(process.pid), `${session}.index`);
}

export const sessionTurns = new SessionTurns();

/** What started a run, as a turn's title: your message, or the message that started it, as a background command's end. */
function startedBy(event: { messageType?: string; prompt?: string; message?: { content?: unknown } }): string {
	if (event.messageType === "custom") return textOf(event.message?.content);
	return event.prompt ?? "";
}

export function checkpointTurns(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => sessionTurns.start(ctx));
	pi.on("before_agent_start", async (event) => {
		await sessionTurns.openTurn(startedBy(event as Parameters<typeof startedBy>[0]));
	});
	pi.on("agent_settled", () => {
		void sessionTurns.closeTurn();
	});
	pi.on("session_shutdown", async (event) => {
		await sessionTurns.closeTurn();
		if (event.reason === "quit") sessionTurns.removeIndexes();
	});
}
