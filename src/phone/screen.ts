// What the ui tool reads of a phone's screen (docs/phase-4-plan.md's step 5): Android's view tree, from uiautomator's
// dump, and iOS's accessibility tree, from AXe, both read into one tree of elements, which reads as the browser's
// snapshot does, a line for each element with a reference the agent acts on.
//
// A reference stays the element's while it is on the screen: it is kept by the element's key, its role, its id or name
// and its place among elements of the same key, so an element the agent saw keeps its reference after an action
// changes the screen around it.

export interface Bounds {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface ScreenElement {
	role: string;
	/** What it says or is called: its text, label or description. */
	name: string;
	/** A field's text, a switch's state or a slider's value. */
	value?: string;
	/** Its id in the app: Android's resource id, iOS's accessibility identifier. */
	id?: string;
	/** Its place on the screen, in the units input takes: pixels on Android, points on iOS. */
	bounds: Bounds;
	enabled: boolean;
	checked?: boolean;
	selected?: boolean;
	focused?: boolean;
	/** Whether a tap does something, as far as the platform says. */
	clickable: boolean;
	scrollable?: boolean;
	/** The app it belongs to, on Android. */
	app?: string;
	children: ScreenElement[];
}

/** A screen read into lines, with what each reference names. */
export interface Snapshot {
	text: string;
	elements: Map<string, { element: ScreenElement; key: string }>;
}

/** The references of a device's elements by their keys, kept across reads, as the agent saw them. */
export class References {
	#byKey = new Map<string, string>();
	#next = 1;

	refFor(key: string): string {
		let ref = this.#byKey.get(key);
		if (!ref) {
			ref = `e${this.#next++}`;
			this.#byKey.set(key, ref);
		}
		return ref;
	}
}

const ANDROID_ROLES: [RegExp, string][] = [
	[/(EditText|TextInput\w*|AutoCompleteTextView)$/, "textbox"],
	[/(CheckBox|CheckedTextView)$/, "checkbox"],
	[/(Switch|SwitchCompat|SwitchMaterial|ToggleButton)$/, "switch"],
	[/RadioButton$/, "radio"],
	[/(Button|ImageButton|FloatingActionButton|Chip)$/, "button"],
	[/(SeekBar|Slider)$/, "slider"],
	[/ProgressBar$/, "progressbar"],
	[/(ImageView|Image)$/, "image"],
	[/(RecyclerView|ListView|ScrollView|NestedScrollView|GridView|ViewPager\d?)$/, "list"],
	[/(WebView)$/, "webview"],
	[/(TextView)$/, "text"],
	[/Spinner$/, "combobox"],
	[/TabWidget|TabLayout$/, "tablist"],
	[/Toolbar$/, "toolbar"],
];

/** The elements of uiautomator's XML dump of an Android screen. */
export function parseAndroidDump(xml: string): ScreenElement[] {
	const roots: ScreenElement[] = [];
	const stack: ScreenElement[] = [];
	for (const match of xml.matchAll(/<node\b([^>]*?)(\/?)>|<\/node>/g)) {
		if (match[0] === "</node>") {
			stack.pop();
			continue;
		}
		const attributes = parseAttributes(match[1] ?? "");
		const element = androidElement(attributes);
		const parent = stack.at(-1);
		if (parent) parent.children.push(element);
		else roots.push(element);
		if (match[2] !== "/") stack.push(element);
	}
	return roots;
}

function androidElement(attributes: Map<string, string>): ScreenElement {
	const className = attributes.get("class") ?? "";
	const text = attributes.get("text") ?? "";
	const description = attributes.get("content-desc") ?? "";
	const hint = attributes.get("hint") ?? "";
	const clickable = attributes.get("clickable") === "true" || attributes.get("long-clickable") === "true";
	const checkable = attributes.get("checkable") === "true";
	let role = ANDROID_ROLES.find(([pattern]) => pattern.test(className))?.[1];
	if (!role) role = checkable ? "checkbox" : clickable ? "button" : "group";
	const editable = role === "textbox";
	const resourceId = attributes.get("resource-id") ?? "";
	const element: ScreenElement = {
		role,
		name: editable ? description || hint : text || description,
		...(editable && text ? { value: attributes.get("password") === "true" ? "••••" : text } : {}),
		...(resourceId ? { id: resourceId.replace(/^[\w.]+:id\//, "") } : {}),
		bounds: androidBounds(attributes.get("bounds") ?? ""),
		enabled: attributes.get("enabled") !== "false",
		clickable,
		children: [],
	};
	if (checkable) element.checked = attributes.get("checked") === "true";
	if (attributes.get("selected") === "true") element.selected = true;
	if (attributes.get("focused") === "true") element.focused = true;
	if (attributes.get("scrollable") === "true") element.scrollable = true;
	const app = attributes.get("package");
	if (app) element.app = app;
	return element;
}

function androidBounds(text: string): Bounds {
	const [x1, y1, x2, y2] = (/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(text) ?? []).slice(1).map(Number);
	if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) {
		return { x: 0, y: 0, width: 0, height: 0 };
	}
	return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

function parseAttributes(text: string): Map<string, string> {
	const attributes = new Map<string, string>();
	for (const match of text.matchAll(/([\w:-]+)="([^"]*)"/g)) {
		attributes.set(match[1] as string, decodeEntities(match[2] as string));
	}
	return attributes;
}

function decodeEntities(text: string): string {
	return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, entity: string) => {
		const lower = entity.toLowerCase();
		if (lower === "amp") return "&";
		if (lower === "lt") return "<";
		if (lower === "gt") return ">";
		if (lower === "quot") return '"';
		if (lower === "apos") return "'";
		const code = lower.startsWith("#x") ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
		return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
	});
}

interface AxeNode {
	type?: string;
	role?: string;
	AXLabel?: string | null;
	AXValue?: string | null;
	AXUniqueId?: string | null;
	enabled?: boolean;
	frame?: { x: number; y: number; width: number; height: number };
	traits?: string[];
	children?: AxeNode[] | null;
}

const IOS_ROLES: Record<string, string> = {
	Button: "button",
	Link: "link",
	StaticText: "text",
	TextField: "textbox",
	SecureTextField: "textbox",
	SearchField: "textbox",
	TextView: "textbox",
	Image: "image",
	Switch: "switch",
	Toggle: "switch",
	CheckBox: "checkbox",
	Slider: "slider",
	PickerWheel: "combobox",
	Cell: "cell",
	Table: "list",
	CollectionView: "list",
	ScrollView: "list",
	TabBar: "tablist",
	NavigationBar: "toolbar",
	Toolbar: "toolbar",
	Alert: "dialog",
	Sheet: "dialog",
	ProgressIndicator: "progressbar",
	ActivityIndicator: "progressbar",
	SegmentedControl: "tablist",
	WebView: "webview",
	Heading: "heading",
};

/** The elements of AXe's accessibility tree of an iOS screen, from describe-ui. */
export function parseAxeTree(json: string): ScreenElement[] {
	const parsed = JSON.parse(json) as AxeNode[] | AxeNode;
	return (Array.isArray(parsed) ? parsed : [parsed]).map(iosElement);
}

function iosElement(node: AxeNode): ScreenElement {
	const type = node.type ?? node.role?.replace(/^AX/, "") ?? "";
	const role = IOS_ROLES[type] ?? (type === "Application" ? "application" : "group");
	const value = node.AXValue ?? undefined;
	const frame = node.frame ?? { x: 0, y: 0, width: 0, height: 0 };
	const element: ScreenElement = {
		role,
		name: (node.AXLabel ?? "").trim(),
		...(value !== undefined && value !== "" ? { value } : {}),
		...(node.AXUniqueId ? { id: node.AXUniqueId } : {}),
		bounds: { x: frame.x, y: frame.y, width: frame.width, height: frame.height },
		enabled: node.enabled !== false,
		clickable: ["button", "link", "textbox", "switch", "checkbox", "cell", "slider", "combobox"].includes(role),
		children: (node.children ?? []).map(iosElement),
	};
	if (role === "switch" || role === "checkbox") element.checked = value === "1" || value === "on";
	if (node.traits?.includes("selected")) element.selected = true;
	return element;
}

/** Whether an element shows anything of its own the agent would read or act on. */
function isShown(element: ScreenElement): boolean {
	if (element.bounds.width <= 0 || element.bounds.height <= 0) return false;
	if (element.role === "group" || element.role === "application") {
		return element.clickable || element.scrollable === true || element.id !== undefined || element.name !== "";
	}
	return true;
}

/**
 * The screen as lines, the browser's snapshot's way: a line for each element shown, with its role, name, state and
 * reference, indented under the element it is in; groups that show nothing of their own are left out, and their
 * elements take their place. Elements of the apps left out, such as Android's status bar, are dropped.
 */
export function snapshotOf(
	roots: readonly ScreenElement[],
	references: References,
	options: { dropApps?: readonly string[] } = {},
): Snapshot {
	const lines: string[] = [];
	const elements = new Map<string, { element: ScreenElement; key: string }>();
	const seen = new Map<string, number>();
	const visit = (element: ScreenElement, depth: number, path: string) => {
		if (element.app && options.dropApps?.includes(element.app)) return;
		const shown = isShown(element);
		let childDepth = depth;
		let childPath = path;
		if (shown) {
			const base = `${path}/${element.role}:${element.id ?? element.name}`;
			const count = (seen.get(base) ?? 0) + 1;
			seen.set(base, count);
			const key = `${base}#${count}`;
			const ref = references.refFor(key);
			elements.set(ref, { element, key });
			lines.push(
				`${"  ".repeat(depth)}- ${describe(element)} [ref=${ref}]${element.value !== undefined ? `: ${element.value}` : ""}`,
			);
			childDepth = depth + 1;
			childPath = base;
		}
		for (const child of element.children) visit(child, childDepth, childPath);
	};
	for (const root of roots) visit(root, 0, "");
	return { text: lines.join("\n"), elements };
}

function describe(element: ScreenElement): string {
	const parts = [element.role];
	if (element.name) parts.push(JSON.stringify(element.name));
	if (element.id && element.id !== element.name) parts.push(`#${element.id}`);
	if (element.checked !== undefined) parts.push(element.checked ? "[checked]" : "[unchecked]");
	if (element.selected) parts.push("[selected]");
	if (element.focused) parts.push("[focused]");
	if (!element.enabled) parts.push("[disabled]");
	if (element.scrollable) parts.push("[scrollable]");
	return parts.join(" ");
}

/** The middle of an element, where a tap lands. */
export function centerOf(bounds: Bounds): { x: number; y: number } {
	return { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) };
}

/** The element of a fresh read with a key, as the reference the agent holds names it there. */
export function findByKey(snapshot: Snapshot, key: string): ScreenElement | undefined {
	for (const entry of snapshot.elements.values()) if (entry.key === key) return entry.element;
	return undefined;
}
