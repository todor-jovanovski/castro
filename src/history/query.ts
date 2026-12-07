// The words you search session history with, as SQLite's full-text index takes them, and the snippet of a match that
// shows them. Each word is quoted, so no punctuation is read as the index's own syntax; a "quoted phrase" matches its
// words in a row, and every word or phrase must match. The index stems words, so restart finds restarted, which a
// snippet marks by each word's start.

const WORD = /[\p{L}\p{N}\p{M}]+/gu;

export interface HistoryQuery {
	/** The query in the full-text index's syntax. */
	match: string;
	/** The words searched for, lowercased, which a snippet marks. */
	terms: string[];
}

/**
 * The query for what you typed, or undefined when it holds no word. With prefix, the last word also matches words it
 * begins, as for a search that runs as you type.
 */
export function historyQuery(words: string, { prefix = false }: { prefix?: boolean } = {}): HistoryQuery | undefined {
	const parts: string[] = [];
	const terms = new Set<string>();
	let lastIsWord = false;
	for (const [, phrase, word] of words.matchAll(/"([^"]*)"?|(\S+)/g)) {
		const tokens = (phrase ?? word ?? "").toLowerCase().match(WORD) ?? [];
		if (tokens.length === 0) continue;
		for (const token of tokens) terms.add(token);
		parts.push(`"${tokens.join(" ")}"`);
		lastIsWord = word !== undefined;
	}
	if (parts.length === 0) return undefined;
	if (prefix && lastIsWord && !/\s$/.test(words)) parts[parts.length - 1] += "*";
	return { match: parts.join(" "), terms: [...terms] };
}

function escaped(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * What marks a searched word in a text: a word of three letters or fewer as it is, and a longer one in every word it
 * begins, but for the last two letters of a long one, which stemming may change, as restart for restarted.
 */
function termSource(term: string): string {
	if (term.length <= 3) return `${escaped(term)}(?![\\p{L}\\p{N}\\p{M}])`;
	const start = term.length <= 5 ? term : term.slice(0, term.length - 2);
	return `${escaped(start)}[\\p{L}\\p{N}\\p{M}]*`;
}

function termRegExp(terms: readonly string[]): RegExp | undefined {
	if (terms.length === 0) return undefined;
	const sources = [...new Set(terms)].sort((a, b) => b.length - a.length).map(termSource);
	return new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])(?:${sources.join("|")})`, "giu");
}

/** Where the searched words are in a text, as [start, end) pairs. */
export function termRanges(text: string, terms: readonly string[]): [number, number][] {
	const pattern = termRegExp(terms);
	if (!pattern) return [];
	return [...text.matchAll(pattern)].map((match) => [match.index, match.index + match[0].length]);
}

/** Whether a text holds one of the searched words. */
export function hasTerm(text: string, terms: readonly string[]): boolean {
	return termRegExp(terms)?.test(text) ?? false;
}

/** Where a snippet centers: the first of the longest searched word, which says most of what was searched for. */
function focus(text: string, terms: readonly string[]): number {
	const longest = [...terms].sort((a, b) => b.length - a.length)[0];
	if (longest === undefined) return 0;
	return termRanges(text, [longest])[0]?.[0] ?? termRanges(text, terms)[0]?.[0] ?? 0;
}

/** About so many characters of a text on one line, around the first searched word in it, with … where it was cut. */
export function snippet(text: string, terms: readonly string[], width: number): string {
	const flat = text.replace(/\s+/g, " ").trim();
	if (flat.length <= width) return flat;
	const first = focus(flat, terms);
	let start = Math.max(0, Math.min(first - Math.floor(width * 0.3), flat.length - width));
	if (start > 0) {
		const space = flat.indexOf(" ", start);
		if (space !== -1 && space < first && space - start < 15) start = space + 1;
	}
	const end = Math.min(flat.length, start + width);
	return `${start > 0 ? "…" : ""}${flat.slice(start, end).trim()}${end < flat.length ? "…" : ""}`;
}
