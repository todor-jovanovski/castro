// The agent's edit, write and read tools (ADR-0006, the spec's "Edits and review"): pi's own, as models know them,
// with the file operations they use replaced, as pi lets a tool's be for a remote machine, so pi's matching, its diffs
// and how its calls are drawn stay as they are. A file the session's workspace's editor server has loaded is edited
// through that loaded copy, which saves it, and read from it while it holds unsaved changes
// (nvim/lua/castro/files.lua); every other file, and every file while no editor server runs or one does not answer
// within EDITOR_FILE_MS, straight on disk. The agent never sees which way a call went. While ask before editing is on,
// an edit or write is a proposed edit, made only once you accept it, as you leave it (docs/phase-3-plan.md step 6).
import { constants } from "node:fs";
import { access, mkdir, open, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
	type AgentToolResult,
	createEditToolDefinition,
	createReadToolDefinition,
	createWriteToolDefinition,
	detectSupportedImageMimeTypeFromFile,
	type EditOperations,
	type ExtensionAPI,
	type ExtensionContext,
	generateDiffString,
	generateUnifiedPatch,
	type ReadOperations,
	type WriteOperations,
} from "@earendil-works/pi-coding-agent";
import { mergeInto } from "../checkpoints/checkpoints.ts";
import { log } from "../log.ts";
import type { EditorLink } from "./editor-link.ts";

/** How long the editor server has to answer each of a call's requests before the call goes on on disk. */
export const EDITOR_FILE_MS = 5000;
/** How soon a request is made again that the editor server was too busy for, as in the middle of a mapping. */
const LATER_MS = 100;
/** How many times an edit is made again when the loaded copy changed between reading it and editing it. */
const ATTEMPTS = 3;

/** What the editor server answers in place of a result: try again shortly, too late, or it is stopping. */
type Unavailable = { later: true } | { late: true } | { stopping: true };
/** Why the editor server refused a change, for the agent and, when a conflict stopped it, for you. */
type Refused = { refused: string; yours?: string };
/** A loaded copy's text is in base64, so a line that is not UTF-8 keeps its bytes on the way. */
type ReadAnswer = { disk: true } | { bytes: string; tick: number } | Refused | Unavailable;
type WriteAnswer = { disk: true } | { written: true } | { changed: true } | Refused | Unavailable;

/** A change the editor server refused, with why for the agent as its message, and why for you. */
export class RefusedChange extends Error {
	readonly yours: string;

	constructor({ refused, yours }: Refused) {
		super(refused);
		this.name = "RefusedChange";
		this.yours = yours ?? refused;
	}
}

/** An edit to make again: its loaded copy changed since it was read, or the editor server stopped answering. */
class TryAgain extends Error {
	readonly path: string;
	readonly onDisk: boolean;

	constructor(path: string, onDisk: boolean) {
		super(
			onDisk
				? `the editor server did not answer as ${path} was saved`
				: `${path} changed in the editor while it was edited`,
		);
		this.path = path;
		this.onDisk = onDisk;
	}
}

/** What pi's tools fail with when their call is stopped, as with Esc. */
const aborted = () => new Error("Operation aborted");

/**
 * Asks the editor server about a file, again while it is too busy to answer, until EDITOR_FILE_MS passes. Undefined
 * leaves the file to the disk: no editor server runs, it is stopping, or it did not answer in time.
 */
async function ask<T extends object>(
	link: EditorLink | undefined,
	name: "read" | "write",
	path: string,
	args: unknown[],
	signal: AbortSignal | undefined,
): Promise<Exclude<T, Unavailable> | undefined> {
	if (!link) return undefined;
	const deadline = Date.now() + EDITOR_FILE_MS;
	for (;;) {
		let answer: T | Unavailable | undefined;
		try {
			answer = await link.fileRequest<T | Unavailable>(name, [path, ...args], deadline, signal);
		} catch (error) {
			if (signal?.aborted) throw aborted();
			log(
				"agent",
				`${name} ${path} goes on on disk, since the editor server did not answer: ${(error as Error).message}`,
			);
			return undefined;
		}
		if (answer === undefined || "late" in answer || "stopping" in answer) return undefined;
		if (!("later" in answer)) return answer as Exclude<T, Unavailable>;
		if (Date.now() + LATER_MS >= deadline) {
			log("agent", `${name} ${path} goes on on disk, since the editor server stayed too busy to take it`);
			return undefined;
		}
		await sleep(LATER_MS, undefined, { signal }).catch(() => {
			throw aborted();
		});
	}
}

/**
 * The file operations of one try of one call: through the loaded copies of the files it reads and writes, or all on
 * disk once the editor server did not answer, so a call never waits on it twice.
 */
class FileCall {
	readonly #link: EditorLink | undefined;
	#onDisk: boolean;
	/** The call's, which stops it waiting on the editor server. */
	readonly #signal: AbortSignal | undefined;
	/** What each file's text was read from: the loaded copy's changedtick, or the disk. */
	readonly #read = new Map<string, number | "disk">();
	/** Each file's bytes as read, whose lines that are not UTF-8 a write puts back. */
	readonly #original = new Map<string, Buffer>();

	constructor(link: EditorLink | undefined, onDisk: boolean, signal: AbortSignal | undefined) {
		this.#link = link;
		this.#onDisk = onDisk;
		this.#signal = signal;
	}

	/** The text an edit is made to: the loaded copy's, made ready for the edit, or the file's on disk. */
	async readForEdit(path: string): Promise<Buffer> {
		const bytes = await this.#readForEdit(path);
		this.#original.set(path, bytes);
		return bytes;
	}

	async #readForEdit(path: string): Promise<Buffer> {
		if (this.#onDisk) return readFile(path);
		const answer = await ask<ReadAnswer>(this.#link, "read", path, ["edit"], this.#signal);
		if (answer === undefined) {
			this.#onDisk = true;
			return readFile(path);
		}
		if ("refused" in answer) throw new RefusedChange(answer);
		if ("bytes" in answer) {
			this.#read.set(path, answer.tick);
			return Buffer.from(answer.bytes, "base64");
		}
		this.#read.set(path, "disk");
		return readFile(path);
	}

	/** Writes a file's new text through its loaded copy, which saves it, or on disk. */
	write(path: string, content: string): Promise<void> {
		return this.writeBytes(path, withOriginalBytes(this.#original.get(path), content));
	}

	/** Writes a file's new bytes through its loaded copy, which saves it, or on disk. */
	async writeBytes(path: string, bytes: Buffer): Promise<void> {
		if (!this.#onDisk) {
			const base = this.#read.get(path);
			const args = [bytes.toString("base64"), base ?? null];
			const answer = await ask<WriteAnswer>(this.#link, "write", path, args, this.#signal);
			if (answer === undefined) {
				// Made from the loaded copy, the edit is made again to the file on disk, unless the editor server saved it
				// and only its answer came too late.
				if (typeof base === "number") {
					if (await holds(path, bytes)) return;
					throw new TryAgain(path, true);
				}
			} else if ("refused" in answer) {
				throw new RefusedChange(answer);
			} else if ("changed" in answer) {
				throw new TryAgain(path, false);
			} else if ("written" in answer) {
				log("agent", `changed ${path} through the editor server's loaded copy`);
				return;
			}
		}
		await writeFile(path, bytes);
	}

	editOperations(): EditOperations {
		return {
			readFile: (path) => this.readForEdit(path),
			writeFile: (path, content) => this.write(path, content),
			access: (path) => access(path, constants.R_OK | constants.W_OK),
		};
	}

	writeOperations(): WriteOperations {
		return {
			writeFile: (path, content) => this.write(path, content),
			mkdir: async (dir) => {
				await mkdir(dir, { recursive: true });
			},
		};
	}

	/** Reads the loaded copy of a file while it holds unsaved changes, and the file on disk otherwise. */
	readOperations(): ReadOperations {
		let copy: Buffer | undefined;
		return {
			access: async (path) => {
				const answer = this.#onDisk
					? undefined
					: await ask<ReadAnswer>(this.#link, "read", path, ["read"], this.#signal);
				if (answer && "bytes" in answer) {
					copy = Buffer.from(answer.bytes, "base64");
					return;
				}
				await access(path, constants.R_OK);
			},
			detectImageMimeType: (path) =>
				copy === undefined ? detectSupportedImageMimeTypeFromFile(path) : Promise.resolve(null),
			readFile: (path) => (copy === undefined ? readFile(path) : Promise.resolve(copy)),
			createReadStream: (path) => (copy === undefined ? fileChunks(path) : chunk(copy)),
		};
	}
}

/** Whether a file holds these bytes. */
async function holds(path: string, bytes: Buffer): Promise<boolean> {
	try {
		return (await readFile(path)).equals(bytes);
	} catch {
		return false;
	}
}

const NEWLINE = Buffer.from("\n");

/**
 * The bytes of a file's new text, with the bytes put back of each line that reading the file as UTF-8 changed, as pi's
 * tools read it, and the edit left as it was, so a line that is not UTF-8, as in a file of another encoding, is never
 * written back damaged. A line whose reading as UTF-8 two different lines share is left as it reads.
 */
export function withOriginalBytes(original: Buffer | undefined, content: string): Buffer {
	const bytes = Buffer.from(content, "utf8");
	if (!original || !content.includes("\uFFFD")) return bytes;
	const damaged = new Map<string, Buffer | null>();
	for (let start = 0; start <= original.length; ) {
		const found = original.indexOf(NEWLINE, start);
		const end = found === -1 ? original.length : found;
		const line = original.subarray(start, end);
		const read = line.toString("utf8");
		if (!Buffer.from(read, "utf8").equals(line)) {
			const seen = damaged.get(read);
			damaged.set(read, seen === undefined || seen?.equals(line) ? line : null);
		}
		start = end + 1;
	}
	if (damaged.size === 0) return bytes;
	const lines = content.split("\n").map((line) => damaged.get(line) ?? Buffer.from(line, "utf8"));
	return Buffer.concat(lines.flatMap((line, index) => (index === 0 ? [line] : [NEWLINE, line])));
}

/** A file's chunks up to its size when opened, as pi's read tool streams a local file. */
async function* fileChunks(path: string): AsyncIterable<Uint8Array> {
	const handle = await open(path, "r");
	try {
		const stats = await handle.stat();
		const end = stats.isFile() && stats.size > 0 ? stats.size - 1 : undefined;
		yield* handle.createReadStream({ end, autoClose: false });
	} finally {
		await handle.close();
	}
}

async function* chunk(bytes: Buffer): AsyncIterable<Uint8Array> {
	yield bytes;
}

/** Runs a call's tries: again while its loaded copy changes under it, and on disk once the editor server stops answering. */
async function tries<T>(run: (onDisk: boolean) => Promise<T>): Promise<T> {
	let onDisk = false;
	for (let attempt = 1; ; attempt++) {
		try {
			return await run(onDisk);
		} catch (error) {
			if (!(error instanceof TryAgain)) throw error;
			if (!error.onDisk && attempt >= ATTEMPTS) {
				throw new Error(
					`${error.path} kept changing in the editor while it was edited, so it was not changed; read it again and retry`,
				);
			}
			log("agent", `editing ${error.path} again${error.onDisk ? " on disk" : ""}: ${error.message}`);
			onDisk ||= error.onDisk;
		}
	}
}

/**
 * Changes a file as the edit tool does, through its loaded copy when the editor server has one: change gets its bytes
 * now, or undefined where it does not exist, and answers its new bytes, or undefined to leave it as it is. It is made
 * again while the copy changes under it, and on disk once the editor server stops answering.
 */
export function changeFile(
	link: EditorLink | undefined,
	path: string,
	change: (current: Buffer | undefined) => Promise<Buffer | undefined>,
): Promise<void> {
	return tries(async (onDisk) => {
		const call = new FileCall(link, onDisk, undefined);
		const current = await call.readForEdit(path).catch((error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return undefined;
			throw error;
		});
		const next = await change(current);
		if (!next) return;
		await mkdir(dirname(path), { recursive: true });
		await call.writeBytes(path, next);
	});
}

/** An edit or write the agent proposes while ask before editing is on, for you to accept, adjust or reject. */
export interface ProposedEdit {
	tool: "edit" | "write";
	/** Absolute. */
	path: string;
	/** As the agent works with it: relative to its folder, when it is in it. */
	shown: string;
	/** The file's bytes the edit was made to, or undefined for a file not there yet. */
	before: Buffer | undefined;
	/** The file's bytes as the edit makes them. */
	after: Buffer;
}

/** Your answer to a proposed edit: the bytes you accept, the agent's or as you changed them, or why you rejected it. */
export type EditAnswer = { accepted: Buffer } | { rejected: string };

/** What asks you about the agent's proposed edits. */
export interface EditAsker {
	/** Asks you about a proposed edit; fails once the call stops, as with Esc. */
	propose(edit: ProposedEdit, signal: AbortSignal | undefined): Promise<EditAnswer>;
	/** Tells you why an edit you accepted was not made. */
	tell(message: string): void;
}

/** What the agent is told of an edit you rejected, with what you said. */
function rejection(shown: string, reason: string): string {
	const said = reason.trim();
	return said
		? `The user rejected this edit, so ${shown} is unchanged. They said: ${said}`
		: `The user rejected this edit, so ${shown} is unchanged.`;
}

/** What you said as you rejected an edit, off what the agent was told of it; undefined where you did not reject it. */
export function rejectedWith(told: string): string | undefined {
	const match = /^The user rejected this edit, so .* is unchanged\.(?: They said: ([\s\S]*))?$/.exec(told.trim());
	return match ? (match[1] ?? "") : undefined;
}

/** A proposed edit you accepted, as it was made. */
interface Accepted {
	edit: ProposedEdit;
	/** What you accepted, which differs from the agent's edit where you changed it. */
	accepted: Buffer;
	/** Whether the file changed while you looked, so your accepted edit was merged into it. */
	merged: boolean;
}

/** One proposed call at a time, in the order the agent made them, so you answer them one by one. */
let proposing: Promise<unknown> = Promise.resolve();

function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
	const turn = proposing.then(run, run);
	proposing = turn.catch(() => undefined);
	return turn;
}

/** A file's text as a diff shows it: without a byte order mark, with lines ending in a line feed. */
export const diffText = (bytes: Buffer | undefined) =>
	(bytes?.toString("utf8") ?? "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

/**
 * Makes an edit you accepted: the bytes you accepted where the file is still as the edit found it, or else your accepted
 * change merged into the file as it is now, as git merge-file does; it fails where the two changed the same lines.
 * Returns whether it merged.
 */
async function makeAccepted(
	link: EditorLink | undefined,
	edit: ProposedEdit,
	accepted: Buffer,
	asker: EditAsker,
): Promise<boolean> {
	let merged = false;
	let conflict = false;
	try {
		await changeFile(link, edit.path, async (current) => {
			merged = false;
			conflict = false;
			const unchanged = current && edit.before ? current.equals(edit.before) : current === edit.before;
			if (unchanged) return accepted;
			const into = current && edit.before && (await mergeInto(current, edit.before, accepted));
			if (into) {
				merged = true;
				return into.equals(current) ? undefined : into;
			}
			conflict = true;
			return undefined;
		});
	} catch (error) {
		if (error instanceof RefusedChange) asker.tell(`Did not make the edit you accepted: ${error.yours}`);
		throw error;
	}
	if (conflict) {
		asker.tell(`Did not make the edit you accepted to ${edit.shown}: it changed meanwhile where the edit changes it`);
		throw new Error(
			`${edit.shown} changed while the user looked at this edit, where the edit changes it, so it was not changed; read it again before editing it`,
		);
	}
	return merged;
}

/** The file operations of one call while ask before editing is on, whose write waits for your answer. */
class ProposedCall {
	readonly #link: EditorLink | undefined;
	readonly #reading: FileCall;
	readonly #asker: EditAsker;
	readonly #cwd: string;
	readonly #signal: AbortSignal | undefined;
	/** Each file's bytes as read, which an edit is made to. */
	readonly #original = new Map<string, Buffer>();
	/** The edit you accepted, once it is made. */
	accepted: Accepted | undefined;

	constructor(link: EditorLink | undefined, asker: EditAsker, cwd: string, signal: AbortSignal | undefined) {
		this.#link = link;
		this.#reading = new FileCall(link, false, signal);
		this.#asker = asker;
		this.#cwd = cwd;
		this.#signal = signal;
	}

	async #read(path: string): Promise<Buffer> {
		const bytes = await this.#reading.readForEdit(path);
		this.#original.set(path, bytes);
		return bytes;
	}

	/** Asks you about the edit, and makes it as you accept it, or fails with why you rejected it. */
	async #propose(tool: ProposedEdit["tool"], path: string, before: Buffer | undefined, after: Buffer) {
		const within = relative(this.#cwd, path);
		const shown = within && !within.startsWith("..") && !isAbsolute(within) ? within : path;
		const edit: ProposedEdit = { tool, path, shown, before, after };
		const answer = await this.#asker.propose(edit, this.#signal);
		if ("rejected" in answer) throw new Error(rejection(shown, answer.rejected));
		const merged = await makeAccepted(this.#link, edit, answer.accepted, this.#asker);
		this.accepted = { edit, accepted: answer.accepted, merged };
		log("agent", `made the edit to ${path} you accepted${merged ? ", merged into the file as it is now" : ""}`);
	}

	editOperations(): EditOperations {
		return {
			readFile: (path) => this.#read(path),
			writeFile: (path, content) => {
				const before = this.#original.get(path);
				return this.#propose("edit", path, before, withOriginalBytes(before, content));
			},
			access: (path) => access(path, constants.R_OK | constants.W_OK),
		};
	}

	writeOperations(): WriteOperations {
		return {
			writeFile: async (path, content) => {
				const before = await this.#read(path).catch((error: NodeJS.ErrnoException) => {
					if (error.code === "ENOENT") return undefined;
					throw error;
				});
				await this.#propose("write", path, before, Buffer.from(content, "utf8"));
			},
			// Made with the file, once you accept it.
			mkdir: async () => {},
		};
	}

	/** The call's result, telling the agent how you changed its edit, or that it was merged into a file changed since. */
	result<T>(result: AgentToolResult<T>): AgentToolResult<T> {
		const made = this.accepted;
		if (!made) return result;
		const { edit, accepted, merged } = made;
		const yours = !accepted.equals(edit.after);
		if (!yours && !merged) return result;
		const before = diffText(edit.before);
		const after = diffText(accepted);
		const said: string[] = [];
		let details = result.details;
		if (yours) {
			const patch = generateUnifiedPatch(edit.shown, before, after);
			said.push(
				`The user changed this edit before accepting it, so ${edit.shown} changed as follows instead:\n\n${patch.trimEnd()}`,
			);
			if (edit.tool === "edit") details = { ...generateDiffString(before, after), patch } as T;
		} else {
			said.push(...result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])));
		}
		if (merged) {
			said.push(
				`${edit.shown} changed while the user looked at the edit, and the edit was merged into it; read it again before editing it further.`,
			);
		}
		return { ...result, content: [{ type: "text", text: said.join("\n\n") }], details };
	}
}

export interface FileToolsOptions {
	/** The editor server of the session's workspace, which edits go through while it runs. */
	link: (ctx: ExtensionContext) => EditorLink | undefined;
	/** Whether read makes images smaller, as pi's setting has it. */
	autoResizeImages: () => boolean;
	/** What asks you about each edit and write while ask before editing is on. */
	asker?: (ctx: ExtensionContext) => EditAsker | undefined;
}

/** Castro's edit, write and read, with the editor server of the session's workspace, if one runs. */
export function fileTools(cwd: string, { link, autoResizeImages, asker }: FileToolsOptions) {
	const edit = createEditToolDefinition(cwd);
	const write = createWriteToolDefinition(cwd);
	const read = createReadToolDefinition(cwd);
	/** Runs a call as a proposed edit, while ask before editing is on. */
	const proposed = <T>(
		ctx: ExtensionContext,
		asking: EditAsker,
		signal: AbortSignal | undefined,
		run: (call: ProposedCall) => Promise<AgentToolResult<T>>,
	) =>
		oneAtATime(async () => {
			const call = new ProposedCall(link(ctx), asking, ctx.cwd, signal);
			return call.result(await run(call));
		});
	return {
		edit: {
			...edit,
			execute: (id, params, signal, onUpdate, ctx) => {
				const asking = asker?.(ctx);
				if (asking) {
					return proposed(ctx, asking, signal, (call) =>
						createEditToolDefinition(ctx.cwd, { operations: call.editOperations() }).execute(
							id,
							params,
							signal,
							onUpdate,
							ctx,
						),
					);
				}
				return tries((onDisk) =>
					createEditToolDefinition(ctx.cwd, {
						operations: new FileCall(link(ctx), onDisk, signal).editOperations(),
					}).execute(id, params, signal, onUpdate, ctx),
				);
			},
		} satisfies typeof edit,
		write: {
			...write,
			execute: (id, params, signal, onUpdate, ctx) => {
				const asking = asker?.(ctx);
				if (asking) {
					return proposed(ctx, asking, signal, (call) =>
						createWriteToolDefinition(ctx.cwd, { operations: call.writeOperations() }).execute(
							id,
							params,
							signal,
							onUpdate,
							ctx,
						),
					);
				}
				return createWriteToolDefinition(ctx.cwd, {
					operations: new FileCall(link(ctx), false, signal).writeOperations(),
				}).execute(id, params, signal, onUpdate, ctx);
			},
		} satisfies typeof write,
		read: {
			...read,
			execute: (id, params, signal, onUpdate, ctx) =>
				createReadToolDefinition(ctx.cwd, {
					autoResizeImages: autoResizeImages(),
					operations: new FileCall(link(ctx), false, signal).readOperations(),
				}).execute(id, params, signal, onUpdate, ctx),
		} satisfies typeof read,
	};
}

export function registerFileTools(
	pi: ExtensionAPI,
	link: (ctx: ExtensionContext) => EditorLink | undefined,
	asker: (ctx: ExtensionContext) => EditAsker | undefined,
): void {
	const tools = fileTools(process.cwd(), {
		link,
		autoResizeImages: () => pi.getSettings().images?.autoResize ?? true,
		asker,
	});
	pi.registerTool(tools.edit);
	pi.registerTool(tools.write);
	pi.registerTool(tools.read);
}
