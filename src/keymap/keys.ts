// Keys as the keymap writes them, one way for every tool (the spec's "Keybindings"), such as cmd+shift+o: the modifiers
// cmd, ctrl, alt (or option) and shift, then one key of a US keyboard, unshifted, or a named key such as esc or f5.
// Each tool names the same chord its own way, so a key is written in each tool's notation, and what each tool already
// uses is read back from its notation, to find the keys that are taken.

export interface Key {
	readonly cmd: boolean;
	readonly ctrl: boolean;
	readonly alt: boolean;
	readonly shift: boolean;
	/** A letter, digit or unshifted symbol of a US keyboard, or a named key, as the keymap names them. */
	readonly base: string;
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const DIGITS = "0123456789";
const SYMBOLS = "`-=[]\\;',./";
const FUNCTION_KEYS = Array.from({ length: 12 }, (_, index) => `f${index + 1}`);
const NAMED_KEYS = [
	"esc",
	"enter",
	"tab",
	"space",
	"backspace",
	"delete",
	"up",
	"down",
	"left",
	"right",
	"home",
	"end",
	"pageup",
	"pagedown",
	...FUNCTION_KEYS,
];

/** Every key the keymap can name besides its modifiers. */
const BASES = new Set([...LETTERS, ...DIGITS, ...SYMBOLS, ...NAMED_KEYS]);

/** What shift turns each digit and symbol into on a US keyboard. */
const SHIFTED: Readonly<Record<string, string>> = {
	"`": "~",
	"1": "!",
	"2": "@",
	"3": "#",
	"4": "$",
	"5": "%",
	"6": "^",
	"7": "&",
	"8": "*",
	"9": "(",
	"0": ")",
	"-": "_",
	"=": "+",
	"[": "{",
	"]": "}",
	"\\": "|",
	";": ":",
	"'": '"',
	",": "<",
	".": ">",
	"/": "?",
};
const UNSHIFTED: Readonly<Record<string, string>> = Object.fromEntries(
	Object.entries(SHIFTED).map(([base, shifted]) => [shifted, base]),
);

const MODIFIERS = { cmd: "cmd", ctrl: "ctrl", alt: "alt", option: "alt", shift: "shift" } as const;
type Modifier = (typeof MODIFIERS)[keyof typeof MODIFIERS];

/** Names other tools use, which the keymap writes one way. */
const ALIASES: Readonly<Record<string, string>> = {
	command: "cmd",
	super: "cmd",
	meta: "alt",
	opt: "alt",
	control: "ctrl",
	escape: "esc",
	return: "enter",
	del: "delete",
	bs: "backspace",
	pgup: "pageup",
	pgdown: "pagedown",
	pgdn: "pagedown",
	arrowup: "up",
	arrowdown: "down",
	arrowleft: "left",
	arrowright: "right",
};

export function keyId(key: Key): string {
	const modifiers = (["cmd", "ctrl", "alt", "shift"] as const).filter((modifier) => key[modifier]);
	return [...modifiers, key.base].join("+");
}

export function isFunctionKey(key: Key): boolean {
	return FUNCTION_KEYS.includes(key.base);
}

/** A key the keymap may bind: a chord with cmd, ctrl or alt, or a function key, since the rest type text. */
export function isShortcut(key: Key): boolean {
	return key.cmd || key.ctrl || key.alt || isFunctionKey(key);
}

/** The key as the keymap writes it, or why it is not one, naming the closest key when there is one. */
export function parseKey(text: string): { key: Key } | { error: string } {
	const parsed = parseTokens(text);
	if ("key" in parsed) {
		if (isShortcut(parsed.key)) return parsed;
		return {
			error: `${text} has no cmd, ctrl or alt, and is not a function key, so it would take a key you type with`,
		};
	}
	const closest = closestKey(text);
	return { error: closest ? `${parsed.error}; did you mean ${closest}?` : parsed.error };
}

/**
 * A key's modifiers and key, as written between its separators; the key after the last one may be a plus itself, as
 * in cmd++, which herdr writes that way too.
 */
function splitKey(text: string): string[] {
	const trimmed = text.trim();
	if (!trimmed) return [];
	const plus = trimmed === "+" || trimmed.endsWith("++");
	const tokens = (plus ? trimmed.slice(0, -1) : trimmed).split("+").map((token) => token.trim());
	if (plus) tokens[tokens.length - 1] = "+";
	return tokens;
}

function parseTokens(text: string): { key: Key } | { error: string } {
	const tokens = splitKey(text.toLowerCase());
	if (tokens.length === 0) return { error: "a key is empty" };
	const modifiers = new Set<Modifier>();
	let base: string | undefined;
	for (const token of tokens) {
		const modifier = MODIFIERS[token as keyof typeof MODIFIERS];
		if (modifier) {
			if (modifiers.has(modifier)) return { error: `${text} names ${modifier} twice` };
			modifiers.add(modifier);
			continue;
		}
		if (base !== undefined) return { error: `${text} names two keys, ${base} and ${token}` };
		if (/^f\d+$/.test(token) && !BASES.has(token))
			return { error: `${text} has ${token}, and function keys stop at f12, the last one pi names` };
		if (!BASES.has(token)) return { error: `${text} has no key ${token || "between two +"}` };
		base = token;
	}
	if (base === undefined) return { error: `${text} has only modifiers` };
	return {
		key: {
			cmd: modifiers.has("cmd"),
			ctrl: modifiers.has("ctrl"),
			alt: modifiers.has("alt"),
			shift: modifiers.has("shift"),
			base,
		},
	};
}

/** The valid key someone most likely meant, from the names other tools use, shifted symbols and typos. */
function closestKey(text: string): string | undefined {
	let shift = false;
	const repaired = splitKey(text.toLowerCase()).map((token) => {
		const known = token in MODIFIERS || BASES.has(token);
		if (known) return token;
		if (ALIASES[token]) return ALIASES[token];
		if (UNSHIFTED[token]) {
			shift = true;
			return UNSHIFTED[token];
		}
		if (/^f\d+$/.test(token)) return token;
		const closest = closestName(token, [...Object.keys(MODIFIERS), ...BASES, ...Object.keys(ALIASES)]) ?? token;
		return ALIASES[closest] ?? closest;
	});
	if (shift && !repaired.includes("shift")) repaired.splice(-1, 0, "shift");
	const parsed = parseTokens(repaired.join("+"));
	return "key" in parsed && isShortcut(parsed.key) ? keyId(parsed.key) : undefined;
}

/** The name nearest to one that is not known, if any is near enough to be a typo of it. */
export function closestName(name: string, names: Iterable<string>): string | undefined {
	let best: string | undefined;
	// Short names are near too many others for a guess to help.
	let bestDistance = (name.length <= 3 ? 1 : name.length <= 8 ? 2 : 3) + 1;
	for (const candidate of names) {
		const distance = editDistance(name.toLowerCase(), candidate.toLowerCase());
		if (distance < bestDistance) {
			best = candidate;
			bestDistance = distance;
		}
	}
	return best;
}

function editDistance(a: string, b: string): number {
	let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
	for (let i = 1; i <= a.length; i++) {
		const current = [i];
		for (let j = 1; j <= b.length; j++) {
			const substitution = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
			current.push(Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, substitution));
		}
		previous = current;
	}
	return previous[b.length] ?? 0;
}

function withBase(key: Omit<Key, "base">, base: string): Key {
	return { cmd: key.cmd, ctrl: key.ctrl, alt: key.alt, shift: key.shift, base };
}

/**
 * A key from a single character as a tool names it: an uppercase letter or a shifted symbol is the unshifted key with
 * shift. Undefined for a character the keymap cannot name.
 */
function fromCharacter(modifiers: Omit<Key, "base">, character: string): Key | undefined {
	if (LETTERS.includes(character)) return withBase(modifiers, character);
	if (LETTERS.includes(character.toLowerCase()))
		return withBase({ ...modifiers, shift: true }, character.toLowerCase());
	if (UNSHIFTED[character]) return withBase({ ...modifiers, shift: true }, UNSHIFTED[character]);
	return BASES.has(character) ? withBase(modifiers, character) : undefined;
}

// herdr (src/config/keybinds.rs in herdr 0.9.4, parse_key_combo): modifiers and a key joined by +, case-insensitive.

const HERDR_NAMED: Readonly<Record<string, string>> = {
	esc: "esc",
	enter: "enter",
	tab: "tab",
	space: "space",
	backspace: "backspace",
	up: "up",
	down: "down",
	left: "left",
	right: "right",
};

/** The key in herdr's notation, or undefined if herdr cannot bind it, as with home, end and the page keys. */
export function herdrKey(key: Key): string | undefined {
	const base = HERDR_NAMED[key.base] ?? (key.base.length === 1 || isFunctionKey(key) ? key.base : undefined);
	return base && keyId(withBase(key, base));
}

const HERDR_READ_NAMES: Readonly<Record<string, string>> = {
	escape: "esc",
	return: "enter",
	bs: "backspace",
	minus: "-",
	comma: ",",
	period: ".",
	slash: "/",
	backslash: "\\",
	quote: "'",
	double_quote: '"',
	"double-quote": '"',
	semicolon: ";",
	colon: ":",
	percent: "%",
	ampersand: "&",
	backtick: "`",
	plus: "+",
};

/**
 * The keys a binding of herdr's takes, read from its notation: one, or nine for a range such as alt+1..9; none for a
 * binding behind herdr's prefix, or one the keymap cannot name.
 */
export function fromHerdrKey(text: string): Key[] {
	const modifiers = { cmd: false, ctrl: false, alt: false, shift: false };
	let base: string | undefined;
	for (const token of splitKey(text)) {
		const lower = token.toLowerCase();
		if (lower === "prefix" || lower === "hyper") return [];
		if (lower === "cmd" || lower === "command" || lower === "super") modifiers.cmd = true;
		else if (lower === "ctrl" || lower === "control") modifiers.ctrl = true;
		else if (lower === "alt" || lower === "option" || lower === "meta") modifiers.alt = true;
		else if (lower === "shift") modifiers.shift = true;
		else if (base === undefined) base = token;
		else return [];
	}
	if (base === undefined) return [];
	if (base === "1..9") return [..."123456789"].map((digit) => withBase(modifiers, digit));
	const lower = base.toLowerCase();
	const named = HERDR_READ_NAMES[lower] ?? (NAMED_KEYS.includes(lower) ? lower : undefined);
	if (named && named.length > 1) return [withBase(modifiers, named)];
	const key = fromCharacter(modifiers, named ?? base);
	return key ? [key] : [];
}

// WezTerm: { key = "t", mods = "SUPER" }, with its own names for the keys that are not characters.

const WEZTERM_NAMED: Readonly<Record<string, string>> = {
	esc: "Escape",
	enter: "Enter",
	tab: "Tab",
	space: "Space",
	backspace: "Backspace",
	delete: "Delete",
	up: "UpArrow",
	down: "DownArrow",
	left: "LeftArrow",
	right: "RightArrow",
	home: "Home",
	end: "End",
	pageup: "PageUp",
	pagedown: "PageDown",
	...Object.fromEntries(FUNCTION_KEYS.map((name) => [name, name.toUpperCase()])),
};
const WEZTERM_READ_NAMES: Readonly<Record<string, string>> = {
	...Object.fromEntries(Object.entries(WEZTERM_NAMED).map(([name, wezterm]) => [wezterm.toLowerCase(), name])),
	return: "enter",
};

export interface WeztermKey {
	key: string;
	mods: string;
}

function weztermMods(key: Omit<Key, "base">): string {
	const mods = [key.shift && "SHIFT", key.alt && "ALT", key.ctrl && "CTRL", key.cmd && "SUPER"].filter(Boolean);
	return mods.length > 0 ? mods.join("|") : "NONE";
}

/**
 * Every way WezTerm's own key assignments may name the key, so that removing WezTerm's key for it removes every one:
 * WezTerm treats a letter with shift and its uppercase as one, but keeps a symbol with shift, its shifted character
 * and the shifted character with shift apart, as its defaults for Cmd+Shift+[ show.
 */
export function weztermKeys(key: Key): WeztermKey[] {
	const named = WEZTERM_NAMED[key.base];
	if (named) return [{ key: named, mods: weztermMods(key) }];
	if (LETTERS.includes(key.base)) {
		return [{ key: key.shift ? key.base.toUpperCase() : key.base, mods: weztermMods({ ...key, shift: false }) }];
	}
	const shifted = SHIFTED[key.base];
	if (!key.shift || !shifted) return [{ key: key.base, mods: weztermMods(key) }];
	return [
		{ key: key.base, mods: weztermMods(key) },
		{ key: shifted, mods: weztermMods({ ...key, shift: false }) },
		{ key: shifted, mods: weztermMods(key) },
	];
}

/** The key a WezTerm key assignment takes, or undefined for one behind its leader or one the keymap cannot name. */
export function fromWeztermKey({ key, mods }: WeztermKey): Key | undefined {
	const modifiers = { cmd: false, ctrl: false, alt: false, shift: false };
	for (const mod of mods.split("|").map((part) => part.trim().toUpperCase())) {
		if (mod === "SUPER" || mod === "CMD" || mod === "WIN") modifiers.cmd = true;
		else if (mod === "CTRL") modifiers.ctrl = true;
		else if (mod === "ALT" || mod === "OPT" || mod === "META") modifiers.alt = true;
		else if (mod === "SHIFT") modifiers.shift = true;
		else if (mod !== "NONE" && mod !== "") return undefined;
	}
	const name = key.replace(/^(phys|mapped):/, "");
	if (name.startsWith("raw:")) return undefined;
	const named = WEZTERM_READ_NAMES[name.toLowerCase()];
	if (named && name.length > 1) return withBase(modifiers, named);
	return name.length === 1 ? fromCharacter(modifiers, name) : undefined;
}

// Neovim: <D-b> and the like, written as Neovim's keytrans() writes them, with the modifiers in its order (M, C, S, D),
// so a key compares equal to what Neovim reports.

const NEOVIM_NAMED: Readonly<Record<string, string>> = {
	esc: "Esc",
	enter: "CR",
	tab: "Tab",
	space: "Space",
	backspace: "BS",
	delete: "Del",
	up: "Up",
	down: "Down",
	left: "Left",
	right: "Right",
	home: "Home",
	end: "End",
	pageup: "PageUp",
	pagedown: "PageDown",
	...Object.fromEntries(FUNCTION_KEYS.map((name) => [name, name.toUpperCase()])),
};
const NEOVIM_CHARACTERS: Readonly<Record<string, string>> = { "\\": "Bslash", "<": "lt", "|": "Bar" };
const NEOVIM_READ_NAMES: Readonly<Record<string, string>> = {
	...Object.fromEntries(Object.entries(NEOVIM_NAMED).map(([name, neovim]) => [neovim.toLowerCase(), name])),
	return: "enter",
	enter: "enter",
	escape: "esc",
	nl: "j",
	bslash: "\\",
	lt: "<",
	bar: "|",
};

function neovimNotation(key: Omit<Key, "base">, name: string): string {
	const prefix = [key.alt && "M-", key.ctrl && "C-", key.shift && "S-", key.cmd && "D-"].filter(Boolean).join("");
	return prefix || name.length > 1 ? `<${prefix}${name}>` : name;
}

/**
 * The key in Neovim's notation. A letter with shift is its uppercase, as Neovim reports Cmd+Shift+F as <D-F>, unless
 * ctrl is held too, since Neovim reads <C-f> and <C-F> as one key. A digit or symbol with shift has two names,
 * <S-D-/> and <D-?>, and which one Neovim gets depends on how the key is reported to it, so it is mapped by both.
 */
export function neovimKeys(key: Key): string[] {
	const named = NEOVIM_NAMED[key.base];
	if (named) return [neovimNotation(key, named)];
	if (LETTERS.includes(key.base)) {
		const upper = key.shift || key.ctrl;
		return [neovimNotation({ ...key, shift: key.shift && key.ctrl }, upper ? key.base.toUpperCase() : key.base)];
	}
	const name = (character: string) => NEOVIM_CHARACTERS[character] ?? character;
	const shifted = SHIFTED[key.base];
	const keys = [neovimNotation(key, name(key.base))];
	if (key.shift && shifted) keys.push(neovimNotation({ ...key, shift: false }, name(shifted)));
	return keys;
}

/**
 * The first key of a Neovim key sequence, as keytrans() writes it, which is what a mapping on that key takes; undefined
 * for one the keymap cannot name, such as a mouse click.
 */
export function fromNeovimKey(sequence: string): Key | undefined {
	const modifiers = { cmd: false, ctrl: false, alt: false, shift: false };
	const special = /^<((?:[MACSD]-)*)([^>]+|>)>/i.exec(sequence);
	if (!special) {
		const character = [...sequence][0];
		return character === undefined ? undefined : fromCharacter(modifiers, character);
	}
	const [, prefix = "", name = ""] = special;
	for (const modifier of prefix.toUpperCase().split("-").filter(Boolean)) {
		if (modifier === "M" || modifier === "A") modifiers.alt = true;
		else if (modifier === "C") modifiers.ctrl = true;
		else if (modifier === "S") modifiers.shift = true;
		else if (modifier === "D") modifiers.cmd = true;
	}
	const named = NEOVIM_READ_NAMES[name.toLowerCase()];
	if (named === "j" && name.toLowerCase() === "nl") return withBase({ ...modifiers, ctrl: true }, "j");
	if (named && named.length > 1) return withBase(modifiers, named);
	const character = named ?? name;
	if (character.length !== 1) return undefined;
	// Neovim reads <C-f> and <C-F> as one key, so only S- means shift with ctrl.
	if (modifiers.ctrl && LETTERS.includes(character.toLowerCase())) return withBase(modifiers, character.toLowerCase());
	return fromCharacter(modifiers, character);
}

// pi (@earendil-works/pi-tui's keys.ts): modifiers ctrl, shift, alt and super, then the key, case-insensitive.

const PI_NAMED: Readonly<Record<string, string>> = { esc: "escape", pageup: "pageUp", pagedown: "pageDown" };
const PI_READ_NAMES: Readonly<Record<string, string>> = {
	escape: "esc",
	esc: "esc",
	return: "enter",
	pageup: "pageup",
	pagedown: "pagedown",
};

export function piKey(key: Key): string {
	const modifiers = [key.ctrl && "ctrl", key.shift && "shift", key.alt && "alt", key.cmd && "super"].filter(Boolean);
	return [...modifiers, PI_NAMED[key.base] ?? key.base].join("+");
}

/** The key a pi key id names, or undefined for one the keymap cannot name, such as insert. */
export function fromPiKey(id: string): Key | undefined {
	const modifiers = { cmd: false, ctrl: false, alt: false, shift: false };
	let rest = id.toLowerCase();
	for (;;) {
		const modifier = (["ctrl", "shift", "alt", "super"] as const).find((name) => rest.startsWith(`${name}+`));
		if (!modifier) break;
		modifiers[modifier === "super" ? "cmd" : modifier] = true;
		rest = rest.slice(modifier.length + 1);
	}
	const named = PI_READ_NAMES[rest] ?? (NAMED_KEYS.includes(rest) ? rest : undefined);
	if (named) return withBase(modifiers, named);
	return rest.length === 1 ? fromCharacter(modifiers, rest) : undefined;
}
