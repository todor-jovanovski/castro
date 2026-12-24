// Keys as the signs on them, as ⌃O for ctrl+o, which take less room and are told apart from words. The signs of the
// keys that are held are those of a Mac's keyboard; elsewhere they go by their names.
const SIGNS: Record<string, string> = {
	enter: "↵",
	return: "↵",
	escape: "esc",
	tab: "⇥",
	up: "↑",
	down: "↓",
	left: "←",
	right: "→",
	backspace: "⌫",
	delete: "⌦",
	pageup: "pgup",
	pagedown: "pgdn",
};
const HELD: readonly (readonly [name: string, sign: string])[] = [
	["ctrl", "⌃"],
	["alt", "⌥"],
	["option", "⌥"],
	["shift", "⇧"],
	["super", "⌘"],
	["cmd", "⌘"],
];

/** A key as pi names it, such as `ctrl+alt+b`, as the signs on it. */
export function keySign(key: string, isMac = process.platform === "darwin"): string {
	const parts = key.toLowerCase().split("+");
	// The key itself may be a plus.
	const name = parts.at(-1) === "" ? "+" : (parts.at(-1) as string);
	const held = HELD.filter(([modifier]) => parts.slice(0, -1).includes(modifier));
	const sign = SIGNS[name] ?? (name.length === 1 ? name.toUpperCase() : name);
	if (!isMac) return [...held.map(([modifier]) => modifier), sign].join("+");
	return `${held.map(([, each]) => each).join("")}${sign.length > 1 && held.length > 0 ? ` ${sign}` : sign}`;
}
