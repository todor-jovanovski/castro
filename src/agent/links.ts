// Castro's file links (the spec's "Agent and editor"): every file reference pi shows becomes a castro: link, an address
// no app claims, so a plain click does nothing and Ctrl+click opens the file at its line in this workspace's editor,
// through the herdr plugin's link handler. Links change only what is displayed.
// References are `path`, `path:line`, `path:line:column`, `path:line-line`, `path#L12` and the compiler style
// `path(12,5)`, relative to a folder, absolute or under ~, and only paths that exist become links, so a file about to be
// created, or a word that merely looks like a path, is never a dead link.
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** A file reference found in text, by where it is in it. */
export interface Reference {
	start: number;
	end: number;
	/** As written. */
	path: string;
	line?: number;
	column?: number;
}

const PATH = String.raw`(?:~\/|\.{1,2}\/|\/)?(?:[\w@+-][\w.@+-]*\/)*[\w@+-](?:[\w.@+-]*[\w@+-])?`;
const POSITION = String.raw`(?::(\d+)(?:-\d+|:(\d+))?|#L(\d+)(?:C(\d+))?(?:-L?\d+)?|\((\d+),(\d+)\))?`;
/** A reference, not inside a longer path or word. */
const REFERENCE = new RegExp(String.raw`(?<![\w@.~/+-])(${PATH})${POSITION}`, "g");
const WHOLE_REFERENCE = new RegExp(`^(${PATH})${POSITION}$`);

function positive(value: string | undefined): number | undefined {
	const number = Number(value);
	return value !== undefined && Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

function reference(match: RegExpExecArray, start: number): Reference | undefined {
	const [text, path, colonLine, colonColumn, hashLine, hashColumn, parenLine, parenColumn] = match;
	// A word on its own is no reference: a path has a folder or an extension.
	if (!path || !/[./]/.test(path) || /^\.+$/.test(path)) return undefined;
	const line = positive(colonLine ?? hashLine ?? parenLine);
	const column = line === undefined ? undefined : positive(colonColumn ?? hashColumn ?? parenColumn);
	return {
		start,
		end: start + (text?.length ?? 0),
		path,
		...(line !== undefined && { line }),
		...(column !== undefined && { column }),
	};
}

/** The file references in a text. */
export function findReferences(text: string): Reference[] {
	const found: Reference[] = [];
	for (const match of text.matchAll(REFERENCE)) {
		const at = reference(match as RegExpExecArray, match.index);
		if (at) found.push(at);
	}
	return found;
}

/** A whole text as one file reference, as inline code holds one, if it is one. */
export function wholeReference(text: string): Reference | undefined {
	const match = WHOLE_REFERENCE.exec(text);
	return match ? reference(match, 0) : undefined;
}

/** Castro's address for a file at a line and column: the file: URL under Castro's scheme, as castro:///abs#L12C5. */
export function castroUrl(path: string, line?: number, column?: number): string {
	const fragment = line === undefined ? "" : `#L${line}${column === undefined ? "" : `C${column}`}`;
	return `${pathToFileURL(path).href.replace(/^file:/, "castro:")}${fragment}`;
}

/** How long a path that does not exist is taken not to, before it is checked again, as when it is about to be made. */
const MISSING_FOR_MS = 5000;

/**
 * Finds what references name on disk, from folders a reference may be relative to, remembering what it found, since
 * pi renders the same text again and again.
 */
export class PathResolver {
	readonly #home: string;
	readonly #found = new Map<string, true | number>();

	constructor(home: string = homedir()) {
		this.#home = home;
	}

	/** The absolute path a reference names, if it exists, trying each folder in turn for a relative one. */
	resolve(path: string, folders: readonly string[]): string | undefined {
		const candidates = path.startsWith("~/")
			? [join(this.#home, path.slice(2))]
			: isAbsolute(path)
				? [path]
				: folders.map((folder) => resolve(folder, path));
		return candidates.find((candidate) => this.#exists(candidate));
	}

	#exists(path: string): boolean {
		const known = this.#found.get(path);
		if (known === true) return true;
		if (known !== undefined && Date.now() - known < MISSING_FOR_MS) return false;
		let exists: boolean;
		try {
			statSync(path);
			exists = true;
		} catch {
			exists = false;
		}
		this.#found.set(path, exists || Date.now());
		return exists;
	}
}

/** Resolves a reference's path to the address it links to, if it names something that exists. */
export type Linker = (reference: Reference) => string | undefined;

export function linkerFor(resolver: PathResolver, folders: () => readonly string[]): Linker {
	return (found) => {
		const path = resolver.resolve(found.path, folders());
		return path && castroUrl(path, found.line, found.column);
	};
}

// Markdown

/** What prose holds that must stay as it is: links, autolinks and web addresses. */
const PROTECTED = /\[[^\]\n]*\]\([^)\n]*\)|<[^>\s]+>|\b(?:https?|ftp|mailto):\/*[^\s<>()]+/g;
const FILE_URL = /\bfile:\/\/(\/[^\s<>()[\]]*)/g;

const MARKDOWN_LINK = /^\[([^\]\n]*)\]\(<?([^)>\n]*)>?\)$/;

function castroForFileUrl(url: string): string {
	return url.replace(/^file:/, "castro:");
}

/**
 * Writes a link to an address into Markdown. pi turns only Markdown links to web, mail and file: addresses into
 * hyperlinks, so castro: links go into the Markdown as the terminal's hyperlinks themselves.
 */
export type LinkWriter = (text: string, url: string) => string;

/** The castro: address a Markdown link's target names: a file: URL, or a path to a file that exists. */
function markdownLinkTarget(target: string, link: Linker): string | undefined {
	if (target.startsWith("file://")) return castroForFileUrl(target);
	if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return undefined;
	const found = wholeReference(target);
	return found && link(found);
}

/** Links the references in a stretch of prose, rewriting links to files as castro: ones on the way. */
function linkProse(text: string, link: Linker, write: LinkWriter): string {
	let out = "";
	let last = 0;
	const linkPlain = (plain: string) => {
		let linked = "";
		let from = 0;
		for (const match of plain.matchAll(FILE_URL)) {
			linked += linkReferences(plain.slice(from, match.index), link, write);
			linked += write(match[0], castroForFileUrl(match[0]));
			from = match.index + match[0].length;
		}
		return linked + linkReferences(plain.slice(from), link, write);
	};
	for (const match of text.matchAll(PROTECTED)) {
		out += linkPlain(text.slice(last, match.index));
		const kept = match[0];
		const markdownLink = MARKDOWN_LINK.exec(kept);
		const target = markdownLink && markdownLinkTarget(markdownLink[2] ?? "", link);
		if (markdownLink && target) out += write(markdownLink[1] ?? "", target);
		else if (kept.startsWith("<file://")) out += write(kept.slice(1, -1), castroForFileUrl(kept.slice(1, -1)));
		else out += kept;
		last = match.index + kept.length;
	}
	return out + linkPlain(text.slice(last));
}

function linkReferences(text: string, link: Linker, write: LinkWriter): string {
	let out = "";
	let last = 0;
	for (const found of findReferences(text)) {
		const url = link(found);
		if (!url) continue;
		out += text.slice(last, found.start) + write(text.slice(found.start, found.end), url);
		last = found.end;
	}
	return out + text.slice(last);
}

/** Links the references in a line of Markdown outside fenced code: in prose, and inline code holding one alone. */
function linkMarkdownLine(line: string, link: Linker, write: LinkWriter): string {
	let out = "";
	let index = 0;
	let prose = 0;
	while (index < line.length) {
		if (line[index] !== "`") {
			index++;
			continue;
		}
		const run = /^`+/.exec(line.slice(index))?.[0] ?? "`";
		const close = line.indexOf(run, index + run.length);
		// A run of the same length closes it, not a longer one.
		let end = close;
		while (end !== -1 && line[end + run.length] === "`") end = line.indexOf(run, end + run.length + 1);
		if (end === -1) {
			index += run.length;
			continue;
		}
		out += linkProse(line.slice(prose, index), link, write);
		const span = line.slice(index, end + run.length);
		const found = wholeReference(line.slice(index + run.length, end).trim());
		const url = found && link(found);
		out += url ? write(span, url) : span;
		index = end + run.length;
		prose = index;
	}
	return out + linkProse(line.slice(prose), link, write);
}

/** Markdown with its file references as castro: links, leaving fenced code blocks as they are. */
export function linkMarkdown(markdown: string, link: Linker, write: LinkWriter): string {
	let fence: string | undefined;
	return markdown
		.split("\n")
		.map((line) => {
			const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
			if (fence) {
				if (marker && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker)
					fence = undefined;
				return line;
			}
			if (marker) {
				fence = marker;
				return line;
			}
			return linkMarkdownLine(line, link, write);
		})
		.join("\n");
}

// Lines a terminal shows

// biome-ignore lint/suspicious/noControlCharactersInRegex: an OSC 8 hyperlink starts with Esc and ends with BEL or Esc \.
const OSC8_FILE = /\x1b\]8;;file:\/\/([^\x07\x1b]*)(\x07|\x1b\\)/g;

/** A line with pi's file:// links, as its tool headers have, made castro: links, at a line when one is known. */
export function retargetFileLinks(line: string, at?: { line?: number; column?: number }): string {
	return line.replace(OSC8_FILE, (_, path: string, end: string) => {
		const fragment = at?.line === undefined ? "" : `#L${at.line}${at.column === undefined ? "" : `C${at.column}`}`;
		return `\x1b]8;;castro://${path}${fragment}${end}`;
	});
}

/** Where the escape sequence starting at an index ends. */
function escapeEnd(line: string, start: number): number {
	const kind = line[start + 1];
	if (kind === "[") {
		let index = start + 2;
		while (index < line.length && !/[@-~]/.test(line[index] ?? "")) index++;
		return index + 1;
	}
	if (kind === "]" || kind === "_" || kind === "P" || kind === "^") {
		for (let index = start + 2; index < line.length; index++) {
			if (line[index] === "\x07") return index + 1;
			if (line[index] === "\x1b" && line[index + 1] === "\\") return index + 2;
		}
		return line.length;
	}
	return Math.min(start + 2, line.length);
}

/** A line's visible text, and where each of its characters is in the line, with one more for its end. */
function visibleText(line: string): { text: string; at: number[] } {
	let text = "";
	const at: number[] = [];
	for (let index = 0; index < line.length; ) {
		if (line[index] === "\x1b") {
			index = escapeEnd(line, index);
			continue;
		}
		at.push(index);
		text += line[index];
		index++;
	}
	at.push(line.length);
	return { text, at };
}

function hyperlinked(line: string, spans: { start: number; end: number; url: string }[], at: number[]): string {
	let out = line;
	for (const span of [...spans].sort((a, b) => b.start - a.start)) {
		const open = at[span.start] ?? line.length;
		// Right after its last character, so a style that ends there ends outside the link.
		const close = (at[span.end - 1] ?? line.length - 1) + 1;
		out = `${out.slice(0, open)}\x1b]8;;${span.url}\x1b\\${out.slice(open, close)}\x1b]8;;\x1b\\${out.slice(close)}`;
	}
	return out;
}

/** A line a terminal shows, with its file references linked, keeping its colours; one with links stays as it is. */
export function linkTerminalLine(line: string, link: Linker): string {
	if (line.includes("\x1b]8;")) return line;
	const { text, at } = visibleText(line);
	const spans = findReferences(text).flatMap((found) => {
		const url = link(found);
		return url ? [{ start: found.start, end: found.end, url }] : [];
	});
	return spans.length > 0 ? hyperlinked(line, spans, at) : line;
}

/** A line with the last place it shows some text linked, as a tool header shows the path it works in. */
export function linkShownText(line: string, shown: string, url: string): string {
	if (!shown || line.includes("\x1b]8;")) return line;
	const { text, at } = visibleText(line);
	const start = text.lastIndexOf(shown);
	if (start === -1) return line;
	return hyperlinked(line, [{ start, end: start + shown.length, url }], at);
}
