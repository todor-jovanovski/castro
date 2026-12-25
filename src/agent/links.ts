// Castro's file links (the spec's "Agent and editor"): every file reference pi shows becomes a castro: link, an address
// no app claims, so a plain click does nothing, where pi would open a file: link's file in its default app, and a click
// with Cmd in Casterm opens the file at its line beside the agent. Links change only what is displayed.
// References are `path`, `path:line`, `path:line:column`, `path:line-line`, `path#L12` and the compiler style
// `path(12,5)`, relative to a folder, absolute or under ~, and only paths that exist become links, so a file about to be
// created, or a word that merely looks like a path, is never a dead link.
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getCapabilities } from "@earendil-works/pi-tui";
import { type Line, type Run, textOf } from "../tui/ink.ts";

/** A file reference found in text, by where it is in it. */
export interface Reference {
	start: number;
	end: number;
	/** As written. */
	path: string;
	line?: number;
	column?: number;
}

const PATH = String.raw`(?:~\/|\.{1,2}\/|\/)?(?:\.?[\w@+-][\w.@+-]*\/)*\.?[\w@+-](?:[\w.@+-]*[\w@+-])?`;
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
		let exists = false;
		try {
			const found = statSync(path);
			// Not what an editor has nothing to show of, as the /dev/null of many a command.
			exists = found.isFile() || found.isDirectory();
		} catch {}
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

// Lines of Castro's terminal UI

/** Whether the terminal shows links at all, asked as each line is linked, since pi's settings may change it. */
const showsLinks = () => getCapabilities().hyperlinks;

/** A line with its file references linked, and pi's own file: links made castro: ones; what links already stays. */
export function linked(line: Line, link: Linker): Line {
	if (!showsLinks()) return line;
	const spans = findReferences(textOf(line)).flatMap(({ start, end, ...found }) => {
		const url = link({ start, end, ...found });
		return url ? [{ start, end, url }] : [];
	});
	let at = 0;
	return line.flatMap((one): Run[] => {
		const from = at;
		at += one.t.length;
		if (one.link) return [{ ...one, link: castroForFileUrl(one.link) }];
		if (one.raw !== undefined) return [one];
		const parts: Run[] = [];
		let place = from;
		for (const { start, end, url } of spans) {
			const [first, last] = [Math.max(place, start), Math.min(at, end)];
			if (last <= first) continue;
			if (first > place) parts.push({ ...one, t: one.t.slice(place - from, first - from) });
			parts.push({ ...one, t: one.t.slice(first - from, last - from), link: url });
			place = last;
		}
		if (place < at || parts.length === 0) parts.push({ ...one, t: one.t.slice(place - from) });
		return parts;
	});
}

/** A text that names a file, as a step's target does, linked to it at a line. */
export function linkedTo(one: Run, path: string, line?: number): Run {
	return showsLinks() ? { ...one, link: castroUrl(path, line) } : one;
}
