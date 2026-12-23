// Checkpoints (ADR-0006, the spec's "Edits and review"): snapshots of a session's checkout that Castro takes at the start
// and end of every turn, as commits in the project's own repository under refs/castro/, which no branch or stash uses
// and git push never sends. Each session has one ref, whose commits form a chain: every turn ends in a commit whose
// parent is where it started, so what a turn changed is exactly that commit's diff, and your changes between turns, when
// there are any, are a commit of their own before it. A snapshot covers the files git tracks and the untracked ones it
// does not ignore, leaving out untracked files over 10 MB, which it names. It is made in an index of the session's own,
// seeded from the checkout's, so only the files that changed since are hashed, and your index, branches and stash are
// never touched; none of the git commands it runs runs a hook.
import { spawn } from "node:child_process";
import { copyFile, lstat, mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { withoutRepositoryVariables } from "../editor/workspace.ts";

export const CHECKPOINT_REFS = "refs/castro/sessions/";
/** Untracked files larger than this are left out of checkpoints. */
export const LEFT_OUT_BYTES = 10 * 1024 * 1024;
/** The longest title a turn keeps of what started it. */
const TITLE_CHARS = 200;

const IDENTITY = {
	GIT_AUTHOR_NAME: "Castro",
	GIT_AUTHOR_EMAIL: "castro@localhost",
	GIT_COMMITTER_NAME: "Castro",
	GIT_COMMITTER_EMAIL: "castro@localhost",
};

/** An untracked file a snapshot left out, for its size. */
export interface LeftOut {
	/** Relative to the checkout's root. */
	path: string;
	size: number;
}

export interface Snapshot {
	tree: string;
	leftOut: LeftOut[];
}

/** One turn as its checkpoints record it. */
export interface TurnRecord {
	/** The checkpoint at its end. */
	end: string;
	/** The checkpoint at its start, the end's parent. */
	start: string;
	turn: number;
	session: string;
	/** The id of the task it worked on. */
	task?: string;
	/** The first line of what started it. */
	title: string;
	started: number;
	ended: number;
	/** How many files it changed. */
	files: number;
	leftOut: LeftOut[];
}

/** A file a turn, or a range of checkpoints, changed. */
export interface ChangedFile {
	/** Relative to the checkout's root. */
	path: string;
	status: "added" | "deleted" | "modified";
}

interface GitOptions {
	input?: string | Buffer;
	index?: string;
	identity?: boolean;
	/** Exit codes that are answers rather than failures, as rev-parse --verify's 1. */
	allowed?: number[];
}

/** Runs git in a checkout, resolving with what it printed, or rejecting with what it said went wrong. */
async function git(root: string, args: string[], options: GitOptions = {}): Promise<{ code: number; stdout: string }> {
	const { code, stdout } = await gitBytes(root, args, options);
	return { code, stdout: stdout.toString("utf8") };
}

/** Runs git in a checkout, resolving with the bytes it printed, or rejecting with what it said went wrong. */
function gitBytes(root: string, args: string[], options: GitOptions = {}): Promise<{ code: number; stdout: Buffer }> {
	return new Promise((resolve, reject) => {
		const child = spawn("git", ["-C", root, ...args], {
			env: {
				...withoutRepositoryVariables(process.env),
				GIT_TERMINAL_PROMPT: "0",
				GIT_OPTIONAL_LOCKS: "0",
				...(options.index ? { GIT_INDEX_FILE: options.index } : {}),
				...(options.identity ? IDENTITY : {}),
			},
			stdio: ["pipe", "pipe", "pipe"],
		});
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
		child.on("error", reject);
		child.on("close", (code) => {
			const stdout = Buffer.concat(out);
			if (code === 0 || (code !== null && options.allowed?.includes(code))) return resolve({ code, stdout });
			const said = Buffer.concat(err).toString("utf8").trim();
			reject(new Error(`git ${args[0]} failed: ${said || `exit code ${code}`}`));
		});
		child.stdin.on("error", () => undefined);
		child.stdin.end(options.input ?? "");
	});
}

async function gitText(root: string, args: string[], options: GitOptions = {}): Promise<string> {
	return (await git(root, args, options)).stdout.trim();
}

const nul = (items: readonly string[]) => items.map((item) => `${item}\0`).join("");
const split0 = (text: string) => text.split("\0").filter((item) => item !== "");

/** The commit a ref points at, or undefined if there is none. */
export async function resolveCommit(root: string, ref: string): Promise<string | undefined> {
	const { code, stdout } = await git(root, ["rev-parse", "-q", "--verify", `${ref}^{commit}`], { allowed: [1, 128] });
	return code === 0 ? stdout.trim() : undefined;
}

/**
 * The untracked files that are not ignored and are too large for a checkpoint, and the repositories of their own in the
 * checkout, which git would add as a commit each, and fail to add while they have none.
 */
async function toLeaveOut(root: string): Promise<{ large: LeftOut[]; repositories: string[] }> {
	const untracked = split0((await git(root, ["ls-files", "-z", "--others", "--exclude-standard"])).stdout);
	const large: LeftOut[] = [];
	const repositories: string[] = [];
	for (const path of untracked) {
		if (path.endsWith("/")) {
			repositories.push(path.slice(0, -1));
			continue;
		}
		try {
			const stats = await lstat(join(root, path));
			if (stats.isFile() && stats.size > LEFT_OUT_BYTES) large.push({ path, size: stats.size });
		} catch {
			// Gone since git listed it.
		}
	}
	return { large, repositories };
}

/**
 * Copies the checkout's index to be an index of its own, with the time the checkout's was written, to the second: git
 * trusts an entry's file times only when they are older than its index, and checks the content of a file changed in
 * the second its index was written, which a copy made later would have it trust, missing a change that kept the size.
 */
export async function seedIndex(checkoutIndex: string, index: string): Promise<void> {
	const written = await stat(checkoutIndex);
	await copyFile(checkoutIndex, index);
	await utimes(index, written.atime, Math.floor(written.mtimeMs / 1000));
}

/**
 * The checkout's files as a tree, in an index of its own, which a first snapshot seeds from the checkout's, so only the
 * files that changed since are hashed.
 */
export async function snapshot(root: string, index: string): Promise<Snapshot> {
	await mkdir(dirname(index), { recursive: true });
	const own = await lstat(index).catch(() => undefined);
	if (!own) {
		const checkoutIndex = await gitText(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
		await seedIndex(checkoutIndex, index).catch(() => rm(index, { force: true }));
	}
	const { large, repositories } = await toLeaveOut(root);
	const leftOut = [...large.map((file) => file.path), ...repositories];
	const literal = (magic: string) => leftOut.map((path) => `:(${magic})${path}`);
	await git(root, ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"], {
		index,
		input: nul([".", ...literal("exclude,literal")]),
	});
	// Left out now, but snapshotted while it was smaller.
	if (leftOut.length > 0) {
		await git(
			root,
			["rm", "--cached", "-f", "-q", "--ignore-unmatch", "--pathspec-from-file=-", "--pathspec-file-nul"],
			{
				index,
				input: nul(literal("literal")),
			},
		);
	}
	return { tree: await gitText(root, ["write-tree"], { index }), leftOut: large };
}

/** A file's bytes in a checkpoint, as git would write them to the checkout, or undefined if it has none there. */
export async function fileAt(root: string, commit: string, path: string): Promise<Buffer | undefined> {
	const { code, stdout } = await gitBytes(root, ["cat-file", "--filters", `${commit}:${path}`], { allowed: [128] });
	return code === 0 ? stdout : undefined;
}

/**
 * A checkpoint's bytes of a file with the line endings the file has now: git may keep the lines of one that ends them as
 * Windows does without their carriage returns.
 */
export function withLineEndingsOf(file: Buffer, copy: Buffer): Buffer {
	const text = file.toString("latin1");
	if (!text.includes("\r\n") || /(^|[^\r])\n/.test(text) || copy.includes("\r")) return copy;
	return Buffer.from(copy.toString("latin1").replaceAll("\n", "\r\n"), "latin1");
}

/**
 * Merges into ours what changed from base to theirs, as git merge-file does: the merged bytes, or undefined where the
 * two changed the same lines, or the file is not text.
 */
export async function mergeInto(ours: Buffer, base: Buffer, theirs: Buffer): Promise<Buffer | undefined> {
	const folder = await mkdtemp(join(tmpdir(), "castro-merge-"));
	try {
		const oursFile = join(folder, "ours");
		const baseFile = join(folder, "base");
		const theirsFile = join(folder, "theirs");
		await Promise.all([writeFile(oursFile, ours), writeFile(baseFile, base), writeFile(theirsFile, theirs)]);
		// git merge-file exits with how many conflicts it found.
		const conflicts = Array.from({ length: 127 }, (_, count) => count + 1);
		const merged = await gitBytes(folder, ["merge-file", "-p", "-q", oursFile, baseFile, theirsFile], {
			allowed: conflicts,
		}).catch(() => undefined);
		return merged?.code === 0 ? merged.stdout : undefined;
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
}

/** The files that differ between two commits or trees. */
export async function changedFiles(root: string, from: string, to: string): Promise<ChangedFile[]> {
	const fields = split0((await git(root, ["diff-tree", "-r", "-z", "--no-renames", "--name-status", from, to])).stdout);
	const files: ChangedFile[] = [];
	for (let at = 0; at + 1 < fields.length; at += 2) {
		const code = fields[at] ?? "";
		const path = fields[at + 1] ?? "";
		files.push({ path, status: code === "A" ? "added" : code === "D" ? "deleted" : "modified" });
	}
	return files;
}

type Trailers = Map<string, string[]>;

function trailersOf(message: string): Trailers {
	const trailers: Trailers = new Map();
	for (const [, key, value] of message.matchAll(/^Castro-([A-Za-z-]+): (.*)$/gm)) {
		if (!key || value === undefined) continue;
		trailers.set(key, [...(trailers.get(key) ?? []), value]);
	}
	return trailers;
}

const first = (trailers: Trailers, key: string) => trailers.get(key)?.[0];
const number = (trailers: Trailers, key: string) => Number(first(trailers, key) ?? Number.NaN);

function leftOutTrailers(leftOut: readonly LeftOut[]): string[] {
	return leftOut.map((file) => `Castro-Left-Out: ${file.size} ${JSON.stringify(file.path)}`);
}

function leftOutOf(trailers: Trailers): LeftOut[] {
	return (trailers.get("Left-Out") ?? []).flatMap((value) => {
		const match = /^(\d+) (".*")$/.exec(value);
		if (!match?.[1] || !match[2]) return [];
		try {
			return [{ size: Number(match[1]), path: JSON.parse(match[2]) as string }];
		} catch {
			return [];
		}
	});
}

/** The first line of what started a turn, as its title. */
export function turnTitle(text: string): string {
	const line =
		text
			.split("\n")
			.find((each) => each.trim())
			?.trim() ?? "";
	if (!line) return "(no message)";
	return line.length > TITLE_CHARS ? `${line.slice(0, TITLE_CHARS - 1)}…` : line;
}

/** What a checkpoint records about the session at the time, which retention reads from a session's last one. */
export interface SessionFacts {
	session: string;
	/** Every task the session's turns worked on, by their ids. */
	tasks: string[];
	/** When the checkpoint was taken. */
	time: number;
}

/** A session's checkpoints, one chain of commits under its ref, each taken in turn. */
export class SessionCheckpoints {
	readonly root: string;
	readonly session: string;
	readonly #index: string;
	#queue: Promise<unknown> = Promise.resolve();
	/** What the session's last checkpoint recorded: its last turn's number and its tasks. */
	#known: { turn: number; tasks: Set<string> } | undefined;

	constructor(root: string, session: string, index: string) {
		this.root = root;
		this.session = session;
		this.#index = index;
	}

	get ref(): string {
		return `${CHECKPOINT_REFS}${this.session}`;
	}

	/** Runs one change to the session's checkpoints after those before it. */
	#serial<T>(work: () => Promise<T>): Promise<T> {
		const next = this.#queue.then(work, work);
		this.#queue = next.catch(() => undefined);
		return next;
	}

	async #knownFacts(head: string | undefined): Promise<{ turn: number; tasks: Set<string> }> {
		if (this.#known) return this.#known;
		if (!head) {
			this.#known = { turn: 0, tasks: new Set() };
			return this.#known;
		}
		const trailers = trailersOf(await gitText(this.root, ["log", "-1", "--format=%B", head]));
		const turn = number(trailers, "Turn");
		const before = number(trailers, "Between");
		this.#known = {
			turn: Number.isFinite(turn) ? turn : Number.isFinite(before) ? before - 1 : 0,
			tasks: new Set((first(trailers, "Tasks") ?? "").split(" ").filter(Boolean)),
		};
		return this.#known;
	}

	async #commit(tree: string, parent: string | undefined, message: string): Promise<string> {
		const parents = parent ? ["-p", parent] : [];
		const commit = await gitText(this.root, ["commit-tree", "--no-gpg-sign", tree, ...parents, "-F", "-"], {
			identity: true,
			input: message,
		});
		await git(this.root, ["update-ref", "-m", "castro checkpoint", this.ref, commit, parent ?? ""]);
		return commit;
	}

	/**
	 * Takes the checkpoint a turn starts from: the session's last one again when nothing changed since, or else one of
	 * your changes before the turn. Answers the turn's number with it.
	 */
	startTurn(task: string | undefined): Promise<{ turn: number; start: string; leftOut: LeftOut[] }> {
		return this.#serial(async () => {
			const head = await resolveCommit(this.root, this.ref);
			const known = await this.#knownFacts(head);
			const turn = known.turn + 1;
			if (task) known.tasks.add(task);
			const { tree, leftOut } = await snapshot(this.root, this.#index);
			if (head && (await gitText(this.root, ["rev-parse", `${head}^{tree}`])) === tree) {
				return { turn, start: head, leftOut };
			}
			const message = [
				head ? `Before turn ${turn}` : "Where the session started",
				"",
				`Castro-Between: ${turn}`,
				`Castro-Session: ${this.session}`,
				`Castro-Tasks: ${[...known.tasks].join(" ")}`,
				`Castro-Time: ${Date.now()}`,
				...leftOutTrailers(leftOut),
				"",
			].join("\n");
			return { turn, start: await this.#commit(tree, head, message), leftOut };
		});
	}

	/** Takes the checkpoint a turn ends at, whose parent is where it started, recording the turn. */
	endTurn(turn: { turn: number; start: string; task?: string; title: string; started: number }): Promise<TurnRecord> {
		return this.#serial(async () => {
			const known = await this.#knownFacts(turn.start);
			if (turn.task) known.tasks.add(turn.task);
			const { tree, leftOut } = await snapshot(this.root, this.#index);
			const files = (await changedFiles(this.root, turn.start, tree)).length;
			const ended = Date.now();
			const message = [
				turnTitle(turn.title),
				"",
				`Castro-Turn: ${turn.turn}`,
				`Castro-Session: ${this.session}`,
				...(turn.task ? [`Castro-Task: ${turn.task}`] : []),
				`Castro-Tasks: ${[...known.tasks].join(" ")}`,
				`Castro-Started: ${turn.started}`,
				`Castro-Ended: ${ended}`,
				`Castro-Time: ${ended}`,
				`Castro-Files: ${files}`,
				...leftOutTrailers(leftOut),
				"",
			].join("\n");
			const end = await this.#commit(tree, turn.start, message);
			known.turn = turn.turn;
			return {
				end,
				start: turn.start,
				turn: turn.turn,
				session: this.session,
				...(turn.task ? { task: turn.task } : {}),
				title: turnTitle(turn.title),
				started: turn.started,
				ended,
				files,
				leftOut,
			};
		});
	}
}

/** A session's turns, the oldest first, as its checkpoints record them; none for a session without checkpoints. */
export async function turnsOfSession(root: string, session: string): Promise<TurnRecord[]> {
	const ref = `${CHECKPOINT_REFS}${session}`;
	if (!(await resolveCommit(root, ref))) return [];
	const log = (await git(root, ["log", "--first-parent", "-z", "--format=%H%x1f%P%x1f%B", ref])).stdout;
	const turns: TurnRecord[] = [];
	for (const record of split0(log)) {
		const [commit, parents, message] = record.split("\x1f");
		if (!commit || !message) continue;
		const trailers = trailersOf(message);
		const turn = number(trailers, "Turn");
		const start = parents?.split(" ")[0];
		if (!Number.isFinite(turn) || !start) continue;
		const task = first(trailers, "Task");
		turns.push({
			end: commit,
			start,
			turn,
			session: first(trailers, "Session") ?? session,
			...(task ? { task } : {}),
			title: message.split("\n")[0] ?? "",
			started: number(trailers, "Started"),
			ended: number(trailers, "Ended"),
			files: number(trailers, "Files"),
			leftOut: leftOutOf(trailers),
		});
	}
	return turns.reverse();
}

/** What the last checkpoint of every session with checkpoints in a repository records. */
export async function checkpointedSessions(root: string): Promise<SessionFacts[]> {
	const listed = (await git(root, ["for-each-ref", "--format=%(refname)%1f%(contents)%00", CHECKPOINT_REFS])).stdout;
	return split0(listed).flatMap((record) => {
		const [ref, message] = record.replace(/^\n/, "").split("\x1f");
		if (!ref?.startsWith(CHECKPOINT_REFS) || message === undefined) return [];
		const trailers = trailersOf(message);
		return [
			{
				session: ref.slice(CHECKPOINT_REFS.length),
				tasks: (first(trailers, "Tasks") ?? "").split(" ").filter(Boolean),
				time: number(trailers, "Time"),
			},
		];
	});
}

/** Deletes a session's checkpoints; git's housekeeping clears the commits nothing else refers to. */
export async function deleteSessionCheckpoints(root: string, session: string): Promise<void> {
	await git(root, ["update-ref", "-d", `${CHECKPOINT_REFS}${session}`]);
}
