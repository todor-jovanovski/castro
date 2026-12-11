// JSON with comments and trailing commas, as VS Code's files and launchSettings.json are written.

/** Parses JSON that may hold // and /* *\/ comments and trailing commas; throws as JSON.parse does otherwise. */
export function parseJsonc(text: string): unknown {
	return JSON.parse(withoutTrailingCommas(withoutComments(text.replace(/^\uFEFF/, ""))));
}

/** The text with its comments blanked out, keeping strings whole and every line where it was. */
function withoutComments(text: string): string {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const char = text[i];
		if (char === '"') {
			const end = stringEnd(text, i);
			out += text.slice(i, end);
			i = end;
		} else if (char === "/" && text[i + 1] === "/") {
			while (i < text.length && text[i] !== "\n") i++;
		} else if (char === "/" && text[i + 1] === "*") {
			const end = text.indexOf("*/", i + 2);
			const comment = text.slice(i, end === -1 ? text.length : end + 2);
			out += comment.replace(/[^\n]/g, " ");
			i += comment.length;
		} else {
			out += char;
			i++;
		}
	}
	return out;
}

/** The commas that end an object or array, which JSON refuses, taken out. */
function withoutTrailingCommas(text: string): string {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const char = text[i];
		if (char === '"') {
			const end = stringEnd(text, i);
			out += text.slice(i, end);
			i = end;
			continue;
		}
		if (char === ",") {
			let next = i + 1;
			while (next < text.length && /\s/.test(text[next] ?? "")) next++;
			if (text[next] === "}" || text[next] === "]") {
				i++;
				continue;
			}
		}
		out += char;
		i++;
	}
	return out;
}

/** Where the string starting at a quote ends, just past its closing quote. */
function stringEnd(text: string, start: number): number {
	let i = start + 1;
	while (i < text.length) {
		if (text[i] === "\\") i += 2;
		else if (text[i] === '"') return i + 1;
		else i++;
	}
	return text.length;
}
