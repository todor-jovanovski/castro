// What you send from the editor, as it lands in your next message (the spec's "Agent and editor"): a reference, then
// the selected lines in a fenced code block, or each error under the cursor with its line of code, or the cursor's
// line as a reference alone, after where a debugged app is stopped, when one is. The model sees what you saw, without
// reading the file.
import type { SentFromEditor } from "./editor-link.ts";
import { displayPath } from "./location-line.ts";

/** The two parts that go into pi's editor: the reference, which stays visible, and the code, which pi may fold. */
export interface SentText {
	reference: string;
	code?: string;
}

/** A fenced code block, with a fence longer than any run of backticks in the code. */
export function fenced(code: string, language: string): string {
	const longest = Math.max(0, ...[...code.matchAll(/`+/g)].map((run) => run[0].length));
	const fence = "`".repeat(Math.max(3, longest + 1));
	return `${fence}${language}\n${code}\n${fence}`;
}

export function sentText(sent: SentFromEditor, cwd: string, home?: string): SentText {
	const text = fileText(sent, cwd, home);
	const { frame } = sent;
	if (!frame) return text;
	const at = frame.path ? `${displayPath(frame.path, cwd, home)}${frame.line ? `:${frame.line}` : ""}` : "";
	const where = [at, frame.name && `in ${frame.name}`].filter(Boolean).join(" ");
	const stopped = `The debugger has ${frame.app} stopped${where ? ` at ${where}` : ""}.`;
	const fromFrame = sent.from === frame.line && sent.path === frame.path && !sent.text && sent.diagnostics.length === 0;
	return fromFrame ? { reference: stopped } : { ...text, reference: `${stopped}\n${text.reference}` };
}

function fileText(sent: SentFromEditor, cwd: string, home?: string): SentText {
	const file = displayPath(sent.path, cwd, home);
	if (sent.text !== undefined) {
		const lines = sent.from === sent.to ? `${sent.from}` : `${sent.from}-${sent.to}`;
		return { reference: `${file}:${lines}`, code: fenced(sent.text, sent.filetype) };
	}
	if (sent.diagnostics.length === 0)
		return { reference: `${file}:${sent.from}${sent.column ? `:${sent.column}` : ""}` };
	const described = sent.diagnostics.map((diagnostic) => {
		const code = diagnostic.code ? ` ${diagnostic.code}` : "";
		const source = diagnostic.source ? ` (${diagnostic.source})` : "";
		return `${file}:${diagnostic.line}:${diagnostic.column}: ${diagnostic.severity}${code}${source}: ${diagnostic.message}`;
	});
	const lines = new Map(sent.diagnostics.map((diagnostic) => [diagnostic.line, diagnostic.text]));
	const code = [...lines].sort(([a], [b]) => a - b).map(([, text]) => text);
	return { reference: described.join("\n"), code: fenced(code.join("\n"), sent.filetype) };
}
