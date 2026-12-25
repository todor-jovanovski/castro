// The agent's edit and write tools (the spec's "Edits and review"): pi's own, as models know them, with the file
// operations they use replaced, as pi lets a tool's be for a remote machine, so pi's matching, its diffs and how its
// calls are drawn stay as they are. An edit keeps the bytes of the lines it leaves as they were, whatever their
// encoding. While ask before editing is on, an edit or write is a proposed edit, made only once you accept it, as you
// leave it.
import { constants } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative } from "node:path";
import {
	type AgentToolResult,
	createEditToolDefinition,
	createWriteToolDefinition,
	type EditOperations,
	type ExtensionAPI,
	type ExtensionContext,
	generateDiffString,
	generateUnifiedPatch,
	type WriteOperations,
} from "@earendil-works/pi-coding-agent";
import { mergeInto } from "../checkpoints/checkpoints.ts";
import { log } from "../log.ts";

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

/** A file's bytes, or undefined where it does not exist. */
async function bytesOf(path: string): Promise<Buffer | undefined> {
	return readFile(path).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return undefined;
		throw error;
	});
}

/** Whether a file may be edited, as pi's own edit tool asks before it reads one. */
const editable = (path: string) => access(path, constants.R_OK | constants.W_OK);

/** The file operations of one edit, which puts back the bytes of the lines it left as they were. */
function editOperations(): EditOperations {
	const original = new Map<string, Buffer>();
	return {
		readFile: async (path) => {
			const bytes = await readFile(path);
			original.set(path, bytes);
			return bytes;
		},
		writeFile: (path, content) => writeFile(path, withOriginalBytes(original.get(path), content)),
		access: editable,
	};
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
async function makeAccepted(edit: ProposedEdit, accepted: Buffer, asker: EditAsker): Promise<boolean> {
	const current = await bytesOf(edit.path);
	const unchanged = current && edit.before ? current.equals(edit.before) : current === edit.before;
	if (unchanged) {
		await mkdir(dirname(edit.path), { recursive: true });
		await writeFile(edit.path, accepted);
		return false;
	}
	const merged = current && edit.before && (await mergeInto(current, edit.before, accepted));
	if (!merged) {
		asker.tell(`Did not make the edit you accepted to ${edit.shown}: it changed meanwhile where the edit changes it`);
		throw new Error(
			`${edit.shown} changed while the user looked at this edit, where the edit changes it, so it was not changed; read it again before editing it`,
		);
	}
	await writeFile(edit.path, merged);
	return true;
}

/** The file operations of one call while ask before editing is on, whose write waits for your answer. */
class ProposedCall {
	readonly #asker: EditAsker;
	readonly #cwd: string;
	readonly #signal: AbortSignal | undefined;
	/** The edit you accepted, once it is made. */
	accepted: Accepted | undefined;

	constructor(asker: EditAsker, cwd: string, signal: AbortSignal | undefined) {
		this.#asker = asker;
		this.#cwd = cwd;
		this.#signal = signal;
	}

	/** Asks you about the edit, and makes it as you accept it, or fails with why you rejected it. */
	async #propose(tool: ProposedEdit["tool"], path: string, before: Buffer | undefined, after: Buffer) {
		const within = relative(this.#cwd, path);
		const shown = within && !within.startsWith("..") && !isAbsolute(within) ? within : path;
		const edit: ProposedEdit = { tool, path, shown, before, after };
		const answer = await this.#asker.propose(edit, this.#signal);
		if ("rejected" in answer) throw new Error(rejection(shown, answer.rejected));
		const merged = await makeAccepted(edit, answer.accepted, this.#asker);
		this.accepted = { edit, accepted: answer.accepted, merged };
		log("agent", `made the edit to ${path} you accepted${merged ? ", merged into the file as it is now" : ""}`);
	}

	editOperations(): EditOperations {
		const original = new Map<string, Buffer>();
		return {
			readFile: async (path) => {
				const bytes = await readFile(path);
				original.set(path, bytes);
				return bytes;
			},
			writeFile: (path, content) => {
				const before = original.get(path);
				return this.#propose("edit", path, before, withOriginalBytes(before, content));
			},
			access: editable,
		};
	}

	writeOperations(): WriteOperations {
		return {
			writeFile: async (path, content) =>
				this.#propose("write", path, await bytesOf(path), Buffer.from(content, "utf8")),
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

/** Castro's edit and write, with what asks you about each while ask before editing is on. */
export function fileTools(cwd: string, asker: (ctx: ExtensionContext) => EditAsker | undefined) {
	const edit = createEditToolDefinition(cwd);
	const write = createWriteToolDefinition(cwd);
	/** Runs a call as a proposed edit, while ask before editing is on. */
	const proposed = <T>(
		ctx: ExtensionContext,
		asking: EditAsker,
		signal: AbortSignal | undefined,
		run: (call: ProposedCall) => Promise<AgentToolResult<T>>,
	) =>
		oneAtATime(async () => {
			const call = new ProposedCall(asking, ctx.cwd, signal);
			return call.result(await run(call));
		});
	return {
		edit: {
			...edit,
			execute: (id, params, signal, onUpdate, ctx) => {
				const run = (operations: EditOperations) =>
					createEditToolDefinition(ctx.cwd, { operations }).execute(id, params, signal, onUpdate, ctx);
				const asking = asker(ctx);
				return asking ? proposed(ctx, asking, signal, (call) => run(call.editOperations())) : run(editOperations());
			},
		} satisfies typeof edit,
		write: {
			...write,
			execute: (id, params, signal, onUpdate, ctx) => {
				const run = (operations?: WriteOperations) =>
					createWriteToolDefinition(ctx.cwd, operations && { operations }).execute(id, params, signal, onUpdate, ctx);
				const asking = asker(ctx);
				return asking ? proposed(ctx, asking, signal, (call) => run(call.writeOperations())) : run();
			},
		} satisfies typeof write,
	};
}

export function registerFileTools(pi: ExtensionAPI, asker: (ctx: ExtensionContext) => EditAsker | undefined): void {
	const tools = fileTools(process.cwd(), asker);
	pi.registerTool(tools.edit);
	pi.registerTool(tools.write);
}
