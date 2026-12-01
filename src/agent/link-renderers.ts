// Links in tool rows (the spec's "Agent and editor"): Castro keeps pi's own renderers and changes only the lines they
// draw. The paths pi links in the headers of read, edit, write and ls become castro: links, at the line a read starts
// at or the first line an edit changed; the folder grep and find search becomes one; and the references in grep's
// lines and bash's output, such as compiler errors, are linked where they name a file that exists.
import { homedir } from "node:os";
import { resolve } from "node:path";
import type {
	AgentToolResult,
	EditToolDetails,
	ExtensionAPI,
	ToolRenderers,
	ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import {
	castroUrl,
	linkerFor,
	linkShownText,
	linkTerminalLine,
	type PathResolver,
	retargetFileLinks,
} from "./links.ts";

/** What pi gives a tool's renderers about the row they draw, which pi does not export by name. */
type ToolRenderContext = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];

/** A component of pi's, with its lines changed as they are drawn. */
class LinkedComponent implements Component {
	readonly inner: Component;
	readonly #change: (line: string) => string;
	#drawn: readonly string[] | undefined;
	#changed: string[] = [];
	readonly #cache: boolean;

	/** With cache, lines pi draws again unchanged are not changed again; without, as when the change depends on more. */
	constructor(inner: Component, change: (line: string) => string, cache: boolean) {
		this.inner = inner;
		this.#change = change;
		this.#cache = cache;
		if (inner.handleInput) this.handleInput = (data) => inner.handleInput?.(data);
	}

	handleInput?: (data: string) => void;

	render(width: number): readonly string[] {
		const drawn = this.inner.render(width);
		if (this.#cache && drawn === this.#drawn) return this.#changed;
		this.#drawn = drawn;
		this.#changed = drawn.map(this.#change);
		return this.#changed;
	}

	invalidate(): void {
		this.inner.invalidate();
	}
}

/** The context pi gave, with the component pi's renderer returned last, rather than Castro's around it. */
function unwrapped<T extends ToolRenderContext>(context: T): T {
	const last = context.lastComponent;
	if (!(last instanceof LinkedComponent)) return context;
	return Object.create(context, { lastComponent: { value: last.inner } }) as T;
}

/** Where an edit's first change landed, which its header's link goes to once the edit is done. */
const EDITED_LINE = Symbol("castro.editedLine");

type Args = Record<string, unknown>;

function pathArgument(args: Args): string | undefined {
	const path = args.path ?? args.file_path;
	return typeof path === "string" && path !== "" ? path : undefined;
}

/** A path as pi's grep and find headers show it, with the home folder as ~. */
function shownPath(path: string, home: string): string {
	if (path === home) return "~";
	return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

type HeaderChange = (args: Args, context: ToolRenderContext) => ((line: string) => string) | undefined;

const retarget: HeaderChange = () => (line) => retargetFileLinks(line);

/** How each tool's header changes. */
const HEADERS: Record<string, HeaderChange> = {
	read: (args) => {
		const offset = Number(args.offset);
		return (line) => retargetFileLinks(line, Number.isSafeInteger(offset) && offset > 0 ? { line: offset } : undefined);
	},
	edit: (_args, context) => (line) => {
		const edited = (context.state as Record<symbol, unknown> | undefined)?.[EDITED_LINE];
		return retargetFileLinks(line, typeof edited === "number" ? { line: edited } : undefined);
	},
	write: retarget,
	ls: retarget,
};

/** grep's and find's headers, which show the folder they search without linking it. */
function searchedFolder(home: string): HeaderChange {
	return (args, context) => {
		const raw = pathArgument(args) ?? ".";
		const url = castroUrl(resolve(context.cwd, raw.startsWith("~/") ? `${home}${raw.slice(1)}` : raw));
		return (line) => linkShownText(line, shownPath(raw, home), url);
	};
}

export function registerLinkRenderers(pi: ExtensionAPI, resolver: PathResolver, home: string = homedir()): void {
	const headers: Record<string, HeaderChange> = { ...HEADERS, grep: searchedFolder(home), find: searchedFolder(home) };
	const outputs = new Set(["grep", "bash"]);

	pi.registerToolRenderer((toolName, next) => {
		const base = next();
		const header = headers[toolName];
		const linksOutput = outputs.has(toolName);
		if (!base || (!header && !linksOutput && toolName !== "edit")) return base;
		const renderers: ToolRenderers = { ...base };
		const { renderCall, renderResult } = base;
		if (header && renderCall) {
			renderers.renderCall = (args, theme, context) => {
				const inner = renderCall(args, theme, unwrapped(context));
				const change = header((args ?? {}) as Args, context);
				return change ? new LinkedComponent(inner, change, false) : inner;
			};
		}
		if (renderResult) {
			renderers.renderResult = (
				result: AgentToolResult<unknown>,
				options: ToolRenderResultOptions,
				theme,
				context: ToolRenderContext,
			) => {
				if (toolName === "edit") {
					const edited = (result.details as EditToolDetails | undefined)?.firstChangedLine;
					if (edited !== undefined && context.state) (context.state as Record<symbol, unknown>)[EDITED_LINE] = edited;
				}
				const inner = renderResult(result, options, theme, unwrapped(context));
				if (!linksOutput) return inner;
				// grep names files relative to the folder it searched; bash's commands run in the session's folder.
				const searched = resolve(context.cwd, pathArgument(context.args as Args) ?? ".");
				const link = linkerFor(resolver, () => [context.cwd, searched]);
				return new LinkedComponent(inner, (line) => linkTerminalLine(line, link), true);
			};
		}
		return renderers;
	});
}
