/** A word for a POSIX shell's command line, quoted only when it needs to be. */
export function shellQuote(value: string): string {
	return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'"'"'`)}'`;
}

/** Words as one command line for a POSIX shell. */
export function shellLine(words: readonly string[]): string {
	return words.map(shellQuote).join(" ");
}
