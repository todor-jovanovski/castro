// The editor in Casterm: where you are in it, and the reviews and proposed edits Casterm shows beside the agent. Its
// window draws them and its daemon keeps what you did.
import { connect, type Socket } from "node:net";
import type { EditorLocation, EditorState } from "../agent/location-line.ts";
import type { CastermApi, CastermPlace } from "./api.ts";

/** How soon the agent looks again for a Casterm that went away, as it does for a moment while it is upgraded. */
const RETRY_MS = 1000;

/**
 * Follows where you are in the editor of the session a pane is in, until what it answers is called. A Casterm that is
 * upgraded is found again with your location unchanged; while there is none, no editor is open.
 */
export function followLocation(
	{ socket: path, pane }: CastermPlace,
	onState: (state: EditorState) => void,
): () => void {
	let socket: Socket | undefined;
	let retry: NodeJS.Timeout | undefined;
	let stopped = false;
	let gone = false;
	const follow = () => {
		const connection = connect(path);
		socket = connection;
		let connected = false;
		let unread = "";
		// It never keeps the agent's process alive.
		connection.unref();
		connection.once("connect", () => {
			connected = true;
			gone = false;
			connection.write(`${JSON.stringify({ id: 1, method: "subscribe", params: { window: false, pane } })}\n`);
		});
		connection.setEncoding("utf8").on("data", (data: string) => {
			const lines = (unread + data).split("\n");
			unread = lines.pop() ?? "";
			for (const line of lines) {
				const state = toldState(line);
				if (state) onState(state);
			}
		});
		// What went wrong only matters by its end.
		connection.on("error", () => undefined);
		connection.once("close", () => {
			if (stopped) return;
			if (!connected && !gone) {
				gone = true;
				onState({ attached: false });
			}
			retry = setTimeout(follow, RETRY_MS);
			retry.unref();
		});
	};
	follow();
	return () => {
		stopped = true;
		clearTimeout(retry);
		socket?.destroy();
	};
}

/** Where you are, when a line from Casterm says that. */
function toldState(line: string): EditorState | undefined {
	let event: { type: string; data: EditorLocation | null } | undefined;
	try {
		({ event } = JSON.parse(line));
	} catch {
		return undefined;
	}
	if (event?.type !== "location") return undefined;
	return event.data ? { attached: true, location: event.data } : { attached: false };
}

/** A review of the agent's work: what changed in a checkout between two checkpoints. */
export interface ReviewSpec {
	/** The checkout's root. */
	root: string;
	/** The session whose agent asked for it, which what you revert there is noted for. */
	session: string;
	/** What is reviewed, such as the turn "Add the form". */
	label: string;
	/** The checkpoint it starts from. */
	base: string;
	/** The one it ends at; the files as they are now without one. */
	to?: string;
}

/** What you reverted in one review, by file: how many changes, or the whole file. */
export interface RevertedInReview {
	/** What was reviewed, as its label says. */
	label: string;
	files: Record<string, number | "file">;
}

/** Shows a review of the agent's work beside it, in the place of the one that is there. */
export async function showReview(api: CastermApi, pane: number, review: ReviewSpec): Promise<void> {
	const { root: cwd, session: conversation, label: title, base, to } = review;
	await api.request("review", { base, to, title, conversation, cwd, pane });
}

/** What you reverted in the reviews of a session since this was last asked. */
export async function takeReverts(api: CastermApi, session: string, timeoutMs: number): Promise<RevertedInReview[]> {
	const { reverted } = await api.request<{ reverted: { review: string; path: string; changes?: number }[] }>(
		"reverted",
		{ conversation: session },
		{ timeoutMs },
	);
	const reviews = Map.groupBy(reverted, ({ review }) => review);
	return [...reviews].map(([label, files]) => ({
		label,
		files: Object.fromEntries(files.map(({ path, changes }) => [path, changes ?? "file"])),
	}));
}

/** Your word on a proposed edit, or that you closed it without one. */
export type ProposalAnswer = { accept: true } | { reject: string } | { closed: true };

/**
 * Shows a proposed edit to the file at path beside the agent, resolving with your answer to it there; the edit goes when
 * signal aborts. What you change in it is at once in file, which holds the text the edit would leave.
 */
export async function proposeEdit(
	api: CastermApi,
	pane: number,
	{ path, file }: { path: string; file: string },
	signal: AbortSignal,
): Promise<ProposalAnswer> {
	const { accepted, closed, reason } = await api.request<{ accepted: boolean; closed?: true; reason: string }>(
		"propose",
		{ path, text: file, pane },
		{ signal, timeoutMs: 0 },
	);
	if (closed) return { closed };
	return accepted ? { accept: true } : { reject: reason };
}
