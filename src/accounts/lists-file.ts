// Writing the account lists into ~/.castro/config.toml, which is yours to edit too: only the keys of its [accounts]
// table change, each written on one line, and every other line, your comments included, stays as you wrote it.
import { ACCOUNTS_COMMENTS, ACCOUNTS_TABLE, type FolderAccountList, tomlKey } from "../settings.ts";

export interface AccountLists {
	default: string[];
	folders: FolderAccountList[];
}

/** A key's line, or lines when its list runs over several, in the [accounts] table. */
interface KeySpan {
	key: string;
	start: number;
	/** The line after the span. */
	end: number;
}

const HEADER = /^\s*\[\s*([A-Za-z0-9_-]+)\s*\]\s*(#.*)?$/;
const KEY = /^\s*("(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+)\s*=/;

function unquote(key: string): string {
	if (key.startsWith('"')) return JSON.parse(key) as string;
	if (key.startsWith("'")) return key.slice(1, -1);
	return key;
}

function listLine(key: string, names: string[]): string {
	return `${tomlKey(key)} = [${names.map((name) => JSON.stringify(name)).join(", ")}]`;
}

/** How far the brackets of a line leave a value open, outside strings and comments. */
function openBrackets(line: string, depth: number): number {
	let open = depth;
	let quote: string | undefined;
	for (let index = 0; index < line.length; index++) {
		const char = line[index];
		if (quote) {
			if (char === "\\" && quote === '"') index++;
			else if (char === quote) quote = undefined;
			continue;
		}
		if (char === "#") break;
		if (char === '"' || char === "'") quote = char;
		else if (char === "[") open++;
		else if (char === "]") open--;
	}
	return open;
}

/** The keys of the table that starts at the header's line, and the line after the table. */
function tableKeys(lines: string[], header: number): { spans: KeySpan[]; end: number } {
	const spans: KeySpan[] = [];
	let index = header + 1;
	while (index < lines.length) {
		const line = lines[index] ?? "";
		if (HEADER.test(line) || /^\s*\[\[/.test(line)) break;
		const key = KEY.exec(line);
		if (!key?.[1]) {
			index++;
			continue;
		}
		const start = index;
		let depth = openBrackets(line.slice(key[0].length), 0);
		index++;
		while (depth > 0 && index < lines.length) depth = openBrackets(lines[index++] ?? "", depth);
		spans.push({ key: unquote(key[1]), start, end: index });
	}
	return { spans, end: index };
}

/** The file with its [accounts] table holding these lists, the default one first; a missing table is added at its end. */
export function withAccountLists(text: string, lists: AccountLists): string {
	const wanted = new Map<string, string[]>([
		["default", lists.default],
		...lists.folders.map(({ folder, accounts }): [string, string[]] => [folder, accounts]),
	]);
	const lines = text.split("\n");
	const header = lines.findIndex((line) => HEADER.exec(line)?.[1] === ACCOUNTS_TABLE);
	if (header === -1) {
		const before = text === "" || text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
		const table = [
			`[${ACCOUNTS_TABLE}]`,
			...ACCOUNTS_COMMENTS,
			...[...wanted].map(([key, names]) => listLine(key, names)),
		];
		return `${text}${before}${table.join("\n")}\n`;
	}
	const { spans } = tableKeys(lines, header);
	const replacements = new Map<number, string[]>();
	const removed = new Set<number>();
	for (const span of spans) {
		const names = wanted.get(span.key);
		for (let line = span.start; line < span.end; line++) removed.add(line);
		if (names) {
			replacements.set(span.start, [listLine(span.key, names)]);
			wanted.delete(span.key);
		}
	}
	// New keys go after the last list, or after the header and the comments under it.
	let insertAfter = spans.at(-1)?.end;
	if (insertAfter === undefined) {
		insertAfter = header + 1;
		while (insertAfter < lines.length && /^\s*#/.test(lines[insertAfter] ?? "")) insertAfter++;
	}
	const added = [...wanted].map(([key, names]) => listLine(key, names));
	const result: string[] = [];
	for (let index = 0; index <= lines.length; index++) {
		if (index === insertAfter) result.push(...added);
		if (index === lines.length) break;
		const replacement = replacements.get(index);
		if (replacement) result.push(...replacement);
		else if (!removed.has(index)) result.push(lines[index] ?? "");
	}
	return result.join("\n");
}
