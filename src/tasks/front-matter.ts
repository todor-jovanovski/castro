// The header Castro keeps atop the Markdown files of tasks and ideas (the spec's "Tasks and sessions" and "Ideas"): one
// `key: value` per line between two `---` lines, as front matter is in Markdown elsewhere. A value is plain text, or
// JSON where plain text would not do, such as a list, so the header reads as YAML too. You may edit the files, so
// reading is lenient: a line it does not understand is left out, and a file without a header has an empty one.

export type HeaderValue = string | string[];
export type Header = Record<string, HeaderValue>;

const FENCE = "---";

/** A file's header and the Markdown below it. */
export function parseFrontMatter(text: string): { header: Header; body: string } {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	if (lines[0]?.trim() !== FENCE) return { header: {}, body: text };
	const end = lines.findIndex((line, index) => index > 0 && line.trim() === FENCE);
	if (end === -1) return { header: {}, body: text };
	const header: Header = {};
	for (const line of lines.slice(1, end)) {
		const match = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
		if (!match?.[1]) continue;
		const value = parseValue(match[2]?.trim() ?? "");
		if (value !== undefined) header[match[1]] = value;
	}
	return { header, body: lines.slice(end + 1).join("\n") };
}

function parseValue(raw: string): HeaderValue | undefined {
	if (!raw.startsWith("[") && !raw.startsWith('"')) return raw;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (typeof parsed === "string") return parsed;
		if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === "string");
	} catch {}
	return raw;
}

/** A header and body as one file, leaving out empty values. */
export function writeFrontMatter(header: Header, body: string): string {
	const lines = Object.entries(header).flatMap(([key, value]) => {
		if (Array.isArray(value)) return value.length > 0 ? [`${key}: ${JSON.stringify(value)}`] : [];
		return value ? [`${key}: ${plainOrQuoted(value)}`] : [];
	});
	return `${FENCE}\n${lines.join("\n")}\n${FENCE}\n${body.replace(/^\n+/, "")}`;
}

/** Text as it is, unless it would read back as something else, or span lines. */
function plainOrQuoted(value: string): string {
	return /^[["]|\n|^\s|\s$/.test(value) ? JSON.stringify(value) : value;
}

export function headerText(header: Header, key: string): string | undefined {
	const value = header[key];
	return typeof value === "string" && value ? value : undefined;
}

export function headerList(header: Header, key: string): string[] {
	const value = header[key];
	if (Array.isArray(value)) return value;
	return value ? [value] : [];
}
