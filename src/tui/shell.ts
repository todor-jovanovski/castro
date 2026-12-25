// A shell command as the page shows it: the programs it runs told apart from what they are given and from what stands
// between them, so what it does can be read at a glance. It knows only as much of the shell as that takes.
import type { Color } from "@earendil-works/pi-tui";
import { Joined, type Line } from "./ink.ts";

export interface ShellInks {
	/** The programs a command is run for. */
	program: Color;
	/** What they are given, and the programs that only say or prepare something. */
	rest: Color;
	/** What stands between them, as `|` and `do`. */
	between: Color;
}

const TOKEN = new RegExp(
	[
		/(?<air>\s+)/,
		/(?<comment>(?<=^|\s)#.*)/,
		// Where output goes, whose signs are no `&` or `|` between commands.
		/(?<goes>\d*(?:<<<|<<-?|>>|[<>]&[\d-]?|&>>?|>\||[<>]))/,
		/(?<sum>\$\(\((?:[^()]|\([^()]*\))*\)\))/,
		/(?<between>&&|\|\||\|&|;;|\$\(|[;|&()`])/,
		// A word may have quotes in it, and quotes that end on another line go on to the end of this one.
		/(?<word>(?:\\.|'[^']*(?:'|$)|"(?:\\.|[^"\\])*(?:"|$)|\$(?!\()|[^\s'"\\;|&()<>`$]|\\$)+)/,
	]
		.map(({ source }) => source)
		.join("|"),
	"g",
);

/** Words of the shell itself, after which another command begins, and those after which none does. */
const LEADS = new Set(["do", "then", "else", "elif", "if", "while", "until", "!", "{", "time"]);
const ENDS = new Set(["for", "in", "case", "esac", "done", "fi", "}", "select", "function", "[", "[["]);
/** Programs that run the one they are given. */
const RUNS_ANOTHER = new Set(["sudo", "env", "command", "exec", "nohup"]);
/** Programs that only say or prepare something, which are not what a command is run for. */
const SAY_LITTLE = new Set([
	...["echo", "printf", "cd", "set", "export", "unset", "local", ".", "source", "sleep", "wait"],
	...["true", "false", ":", "break", "continue", "return", "exit"],
]);
const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/;

/** A line of a command. */
export function shellLine(text: string, { program, rest, between }: ShellInks): Line {
	const line = new Joined();
	let isNext = true;
	let isAfterRunner = false;
	let at = 0;
	for (const { 0: token, index, groups = {} } of text.matchAll(TOKEN)) {
		if (index > at) line.add(text.slice(at, index), rest);
		at = index + token.length;
		if (groups.air) {
			line.add(token);
			continue;
		}
		if (groups.between) {
			// The list of an array, `names=(a b)`, is none of commands.
			isNext = token !== ")" && !(token === "(" && text[index - 1] === "=");
			line.add(token, between);
			continue;
		}
		const isOfShell = isNext && !isAfterRunner && (LEADS.has(token) || ENDS.has(token));
		if (groups.comment || groups.goes || isOfShell) {
			if (isOfShell) isNext = LEADS.has(token);
			line.add(token, between);
			continue;
		}
		if (!isNext || groups.sum || ASSIGNMENT.test(token) || (isAfterRunner && token.startsWith("-"))) {
			line.add(token, rest);
			continue;
		}
		isAfterRunner = RUNS_ANOTHER.has(token);
		isNext = isAfterRunner;
		line.add(token, SAY_LITTLE.has(token) ? rest : program);
	}
	if (at < text.length) line.add(text.slice(at), rest);
	return line.line;
}
