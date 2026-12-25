// Lamplight, the look of the agent's terminal UI (ADR-0028): there is one light, and it is where you should look. This
// takes pi's screen over as it starts and has Castro's parts draw it: the landing in place of pi's header, the page in
// place of its conversation, the dock and the foot in place of its editor's frame and its footer. pi goes on doing
// everything else, so what it holds is only read here, and what an extension draws itself is drawn as it is.
import { basename, dirname, relative } from "node:path";
import {
	type ExtensionAPI,
	type ExtensionContext,
	highlightCode,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
	getKeybindings,
	getTerminalColorMode,
	type TerminalColors,
	TuiAltScreen,
	type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { workspaceRoot } from "../../editor/workspace.ts";
import { log } from "../../log.ts";
import { fromText, type Line, type Row, run, textLines, toText } from "../../tui/ink.ts";
import { keySign } from "../../tui/key-signs.ts";
import { Motion } from "../../tui/motion.ts";
import { mixed, Paint } from "../../tui/tones.ts";
import { rememberTui } from "../agent-tui.ts";
import { linkerFor, PathResolver } from "../links.ts";
import { AskPart } from "./ask-part.ts";
import { dressDialogs } from "./dialogs.ts";
import { Dock } from "./dock.ts";
import { type FootFacts, footRows } from "./foot.ts";
import { type About, Landing, type LandingView } from "./landing.ts";
import { Page, Told } from "./page.ts";
import type { View } from "./part.ts";
import { AssistantPart, StepPart, troubleRows } from "./parts.ts";
import { boxOf, noteTerminalColors, onPiScreen, type PiScreen, reportedColors, type ScreenPart } from "./pi-screen.ts";
import { dressPiTheme, isSystemTheme, lookTheme, piTheme, tonesFor } from "./pi-theme.ts";
import { selectionBegins, selectWords } from "./selection.ts";
import { Facts, type SessionFacts } from "./session-facts.ts";
import { blocksOf, ThoughtClock } from "./thoughts.ts";

/** The screen's lines that are not the page's while the box has one: the empty one above it, the box and the foot. */
const AROUND = 5;
/** The most lines the landing has where the page is the terminal's own scrollback. */
const REGULAR_LANDING = 22;
/** pi's notices of what you just did, which shows by itself. */
const SHOWS_ITSELF = /^(?:Thinking blocks|Tool output): /;

/** What the extension part of the look tells it of the session. */
export interface LookSession {
	pi: ExtensionAPI;
	ctx: ExtensionContext;
}

/** The task whose plan stands at the box's edge, or else what the session is called. */
export interface Plan {
	name: string;
	done: number;
	total: number;
	/** Whether it is only how the session began, rather than a task or a name you gave it. */
	isTitle?: boolean;
}

export class Look {
	readonly screen: PiScreen;
	readonly motion: Motion;
	/** Where the page is the terminal's own scrollback, a change above the screen would redraw everything, so it is still. */
	readonly #stillMotion: Motion;
	readonly clock = new ThoughtClock();
	readonly landing = new Landing();
	readonly facts = new Facts();
	readonly page: Page;
	readonly dock: Dock;
	/** What pi gives extensions for the session, which goes stale as pi leaves it. */
	session: LookSession | undefined;
	/** How many turns have ended, and whether the last one failed. */
	turnsEnded = 0;
	hasFailed = false;
	/** How long the turn that goes on has worked, without the time it waited for you. */
	turnTime: (() => number) | undefined;
	plan: Plan | undefined;
	/** The key that moves the command the agent waits on to the background, once there is one. */
	moveKey: string | undefined;
	footFacts: () => Omit<FootFacts, "place"> = () => ({ waiting: 0, background: 0, lessons: 0 });
	about: (() => About) | undefined;
	readonly #paths = new PathResolver();
	readonly #link = linkerFor(this.#paths, () => [this.screen.sessionManager.getCwd()]);
	readonly #linkFrom = (path: string) =>
		linkerFor(this.#paths, () => [this.screen.sessionManager.getCwd(), path, dirname(path)]);
	#generation = 0;
	#paint: { paint: Paint; colors: unknown; theme: unknown } | undefined;
	#pressed: { column: number; row: number } | undefined;
	/** The landing as it was drawn last, which the page's first lines find under them. */
	#room: LandingView | undefined;
	/** How wide what scrolls was drawn last, which a scrollbar may take a column of. */
	#wide = 0;
	#landingLines: string[] = [];
	#footLines: string[] = [];
	readonly #dressed = new WeakSet<object>();
	readonly #failures = new Set<string>();

	constructor(screen: PiScreen) {
		this.screen = screen;
		const render = () => screen.ui.requestRender();
		this.motion = new Motion(render);
		this.motion.rests = false;
		this.#stillMotion = new Motion(render);
		this.#stillMotion.still = true;
		this.page = new Page(screen.chatContainer, this.clock);
		this.dock = new Dock(this);
		this.#take();
	}

	get isRegular(): boolean {
		return this.screen.renderer.mode !== "fullscreen";
	}

	/** Whether the terminal has said what its colors are, before which nothing is drawn, so nothing flashes. */
	get #isKnown(): boolean {
		return this.screen.themeController.terminalColors !== undefined;
	}

	get paint(): Paint {
		const { terminalColors: colors } = this.screen.themeController;
		const theme = piTheme();
		if (this.#paint?.colors !== colors || this.#paint?.theme !== theme || !this.#paint)
			this.#paint = { paint: new Paint(tonesFor(theme, colors ?? {}), getTerminalColorMode()), colors, theme };
		return this.#paint.paint;
	}

	/** The key of one of pi's actions, as the signs on it. */
	readonly key = (action: string): string => {
		const [first] = getKeybindings().getKeys(action as Parameters<ReturnType<typeof getKeybindings>["getKeys"]>[0]);
		return first ? keySign(first) : "";
	};

	view(width: number): View {
		const { screen } = this;
		const { resolveLink, showLinkUrls } = screen.getMarkdownThemeWithSettings();
		return {
			width,
			paint: this.paint,
			motion: this.isRegular ? this.#stillMotion : this.motion,
			link: this.#link,
			linkFrom: this.#linkFrom,
			key: this.key,
			transform: (messageType, isStreaming, source) => (markdown, availableWidth) =>
				screen.getMarkdownTransformers().reduce((text, transform) => {
					try {
						const changed = transform(text, { messageType, isStreaming: isStreaming(), availableWidth, ...source });
						return typeof changed === "string" ? changed : text;
					} catch {
						return text;
					}
				}, markdown),
			resolveLink: (href) => resolveLink?.(href),
			showLinkUrls: showLinkUrls === true,
			generation: this.#generation,
		};
	}

	get footHeight(): number {
		return Math.max(1, this.#footLines.length);
	}

	/** Whether the landing shows: before anything is said in a session you began yourself. */
	get isLanding(): boolean {
		const { screen } = this;
		const { initialMessage, initialMessages } = screen.options;
		if (screen.customHeader || screen.settingsManager.getQuietStartup() === true) return false;
		if (initialMessage || (initialMessages?.length ?? 0) > 0) return false;
		return screen.session.state.messages.length === 0 && !this.page.isBegun;
	}

	get isWriting(): boolean {
		const { editor } = this.screen;
		const [shown] = this.screen.editorContainer.children;
		return shown !== editor || ((editor as { getText?: () => string }).getText?.() ?? "") !== "";
	}

	/** What the empty message box offers to send: to carry on with the task you went to. */
	get landingHint(): string | undefined {
		if (!this.isLanding || this.isWriting || this.landing.task === undefined) return undefined;
		const task = this.landing.home.tasks[this.landing.task];
		return task && `Carry on with ${task.name}`;
	}

	/** What the agent does right now, in a word or a few. */
	get doing(): string {
		const live = this.page.live;
		if (live instanceof StepPart || live instanceof AskPart) return live.doing;
		if (live instanceof AssistantPart && live.message) {
			const last = blocksOf(live.message).at(-1);
			if (last?.kind === "thought") return "Thinking";
			if (last?.kind === "say") return "Writing";
		}
		return "Working";
	}

	get turnMs(): number | undefined {
		return this.turnTime?.();
	}

	/** What is known of the session, or between two of them, of the one before. */
	get known(): SessionFacts | undefined {
		const { session, screen, facts } = this;
		if (!session) return facts.last;
		return facts.of(session.pi, session.ctx, screen.footerDataProvider.getAvailableProviderCount());
	}

	/** How much of the lamp is in the message box: on the landing as much as has come there, and all of it after. */
	get lampInBox(): number {
		if (!this.isLanding) return 1;
		return this.isRegular ? 1 : this.landing.lampInBox(this.#landingView(this.#wide));
	}

	#landingView(width: number): LandingView {
		const { screen, paint } = this;
		const { rows } = screen.renderer.terminal;
		const chat = screen.chatContainer.render(width).length;
		const told = chat + screen.loadedResourcesContainer.render(width).length;
		const lines = Math.max(6, rows - (AROUND - 1) - this.footHeight - told);
		const viewport = screen.transcriptScrollView?.viewportHeight ?? 0;
		return {
			width,
			lines: this.isRegular ? Math.min(lines, REGULAR_LANDING) : lines,
			shown: this.isRegular || viewport === 0 ? lines : viewport - told,
			paint,
			motion: this.isRegular ? this.#stillMotion : this.motion,
			isWriting: this.isWriting,
			about: screen.toolOutputExpanded ? this.about?.() : undefined,
		};
	}

	/** Forgets what belonged to the session before. */
	newSession(session: LookSession): void {
		this.session = session;
		this.clock.forget();
		this.facts.forget();
		this.landing.reset();
		this.#room = undefined;
		this.turnTime = undefined;
		this.plan = undefined;
		this.isWaiting = false;
	}

	/** Whether the agent waits for you: what goes on in it rests then, once you have been away for a while. */
	set isWaiting(value: boolean) {
		this.motion.rests = value;
		this.motion.touch();
	}

	/** Tells you something on the page. */
	told(kind: "said" | "warning" | "error", text: string): void {
		const { chatContainer, ui } = this.screen;
		const last = chatContainer.children.at(-1);
		// What is said right after another takes its place, as pi's own notices do.
		if (kind === "said" && last instanceof Told && last.part.kind === "said") last.part.text = text;
		else chatContainer.addChild(new Told(kind, text));
		ui.requestRender();
	}

	/** The project's name, with the folder in it where the session runs in one. */
	get #place(): string {
		const cwd = this.screen.sessionManager.getCwd();
		if (this.#placeOf?.cwd !== cwd) {
			let place = basename(cwd) || cwd;
			try {
				const root = workspaceRoot(cwd);
				const inside = relative(root, cwd);
				place = inside && !inside.startsWith("..") ? `${basename(root)}/${inside}` : basename(root);
			} catch {}
			this.#placeOf = { cwd, place };
		}
		return this.#placeOf.place;
	}
	#placeOf: { cwd: string; place: string } | undefined;

	/** The same lines as before where nothing in them changed, which pi then need not put together again. */
	static #kept(before: string[], lines: string[]): string[] {
		return before.length === lines.length && lines.every((line, at) => line === before[at]) ? before : lines;
	}

	#lines(rows: readonly Row[], width: number): string[] {
		return textLines(rows, width, this.paint.mode);
	}

	#failed(error: Error): void {
		const said = error.stack ?? error.message;
		if (this.#failures.has(said)) return;
		this.#failures.add(said);
		log("look", `could not draw a part of the screen: ${said}`);
	}

	/** Takes the drawing of pi's containers. */
	#take(): void {
		const { screen } = this;
		const draw = (part: ScreenPart, render: (width: number, own: (width: number) => string[]) => string[]) => {
			const own = part.render.bind(part) as (width: number) => string[];
			part.render = (width) => {
				if (!this.#isKnown) return [];
				try {
					return render(width, own);
				} catch (error) {
					// What cannot be drawn in the look shows as pi draws it, rather than ending the agent.
					this.#failed(error as Error);
					return own(width);
				}
			};
		};
		draw(screen.headerContainer, (width, own) => {
			this.#wide = width;
			if (screen.customHeader) return own(width);
			const isShown = this.isLanding;
			// In the scrollback the first page stays where it was, as whatever scrolled away does.
			if (!isShown && !(this.isRegular && this.#landingLines.length > 0)) {
				this.#landingLines = [];
				return this.#landingLines;
			}
			if (isShown) {
				this.#room = this.#landingView(width);
				const rows = this.landing.page(this.#room);
				this.#landingLines = Look.#kept(this.#landingLines, this.#lines(rows, width));
			}
			return this.#landingLines;
		});
		screen.headerContainer.handleMouse = (event) =>
			this.isLanding ? this.landing.handleMouse(event, this.motion.now) : undefined;

		// What was loaded shows on the landing when you ask for more; what is wrong with any of it, always.
		draw(screen.loadedResourcesContainer, (width) => {
			const view = this.view(width);
			return screen.loadedResourcesContainer.children
				.filter((child) => !("setExpanded" in child) && "build" in child)
				.flatMap((child) => ["", ...this.#lines(troubleRows(view, child.render(width - 2)), width)]);
		});

		draw(screen.chatContainer, (width) => {
			this.#dressRenderer();
			const { isLanding } = this;
			return this.page.render(this.view(width), {
				isLanding,
				tail: (from) => {
					const room = this.#room;
					if (!room || room.width !== width || isLanding || this.isRegular || screen.customHeader) return [];
					return this.landing.leaving({ ...room, paint: this.paint }, from);
				},
				toLines: (rows) => this.#lines(rows, width),
			});
		});
		screen.chatContainer.handleMouse = (event) => this.#onPage(event);
		const { invalidate } = screen.chatContainer;
		screen.chatContainer.invalidate = () => {
			this.#generation++;
			invalidate.call(screen.chatContainer);
		};

		draw(screen.pendingMessagesContainer, (width) => {
			const view = this.view(width);
			const shells = screen.pendingBashComponents.flatMap((child) => [
				"",
				...(this.page.partOf(child)?.draw(view).lines ?? []),
			]);
			return [...shells, ...this.#lines(this.dock.queue(width), width)];
		});
		// What pi shows here while it works stands at the edge of the message box.
		draw(screen.statusContainer, () => []);
		draw(screen.widgetContainerAbove, (width) => {
			const widgets = [...screen.extensionWidgetsAbove.values()].flatMap((widget) => [...widget.render(width)]);
			return [...widgets, ...this.#lines([this.dock.above(width)], width)];
		});
		screen.widgetContainerAbove.handleMouse = (event) => {
			const act = this.dock.above(event.width).act;
			if (!act || event.type !== "click" || event.y !== event.height - 1) return undefined;
			act(event.x);
			return { handled: true };
		};
		draw(screen.editorContainer, (width) => this.dock.render(width));
		screen.editorContainer.handleMouse = (event) => {
			if (event.type === "press") selectionBegins(this.dock.rowAt(event.y)?.line, event.x);
			return this.dock.handleMouse(event);
		};
		draw(screen.footerContainer, (width, own) => {
			if (screen.customFooter) return own(width);
			if (!this.known) return [];
			const rows = footRows(this, { place: this.#place, ...this.footFacts() }, width);
			this.#footLines = Look.#kept(this.#footLines, this.#lines(rows, width));
			return this.#footLines;
		});

		screen.showStatus = (message) => {
			if (!SHOWS_ITSELF.test(message)) this.told("said", message);
		};
		screen.showWarning = (message) => this.told("warning", message);
		// What a last try failed with is on the page already.
		screen.showError = (message) =>
			this.told("error", message.replace(/^(Retry failed after \d+ attempts?): .*$/s, "$1"));
		// What it suggests sends the bug to pi's developers, who know nothing of Castro.
		screen.suggestBugReport = () => {};
		const notices = screen as unknown as {
			startupNoticesShown: boolean;
			changelogMarkdown?: string;
			version: string;
			extensionChangelogUpdates: { name: string; version: string }[];
			showStartupNoticesIfNeeded(): void;
			showPackageUpdateNotification(packages: string[]): void;
		};
		notices.showStartupNoticesIfNeeded = () => {
			if (notices.startupNoticesShown) return;
			notices.startupNoticesShown = true;
			const news = [
				...(notices.changelogMarkdown ? [`pi is at ${notices.version} now; /changelog says what is new in it`] : []),
				...notices.extensionChangelogUpdates.map(({ name, version }) => `${name} is at ${version} now`),
			];
			if (news.length > 0) this.told("said", news.join("\n"));
		};
		notices.showPackageUpdateNotification = (packages) =>
			this.told("said", `Newer versions of ${packages.join(", ")} are out; castro update --extensions installs them`);
	}

	#onPage(event: TuiMouseEvent) {
		if (event.type === "press") {
			this.#pressed = { column: event.x, row: event.y };
			selectionBegins(this.page.rowAt(event.y)?.line, event.x);
		}
		const answer = this.page.handleMouse(event);
		if (answer && event.type === "click") this.#keepPlace();
		return answer;
	}

	/** Keeps what you clicked where it is, as what opens below it grows. */
	#keepPlace(): void {
		const scroll = this.screen.transcriptScrollView;
		if (this.isRegular || !scroll?.isFollowingEnd) return;
		const at = scroll.scrollTop;
		scroll.scrollTo(at, { disableFollow: true });
		// Where nothing grew, or it closed again, the page goes on following its end.
		setTimeout(() => {
			const lines = this.screen.documentContainer.render(this.#wide).length;
			if (scroll.scrollTop + scroll.viewportHeight >= lines) scroll.scrollToEnd();
		}, 60).unref();
	}

	/**
	 * Has the terminal's own part of fullscreen do as the look does. A plain click on a link to a file opens or closes
	 * what it is on, as Castro's links open with the terminal's click.
	 */
	#dressRenderer(): void {
		const { renderer } = this.screen;
		if (this.#dressed.has(renderer) || !renderer.openUrl) return;
		this.#dressed.add(renderer);
		renderer.scrollToEndIndicator = () => {
			const { tones, mode } = this.paint;
			const bg = mixed(tones.ground, tones.text, tones.dark ? 0.12 : 0.07);
			const says = [
				run(" ↓ to the latest", tones.text, { bg }),
				run(`  ${this.key("tui.altScreen.bottom")} `, tones.muted, { bg }),
			];
			return toText(says, mode);
		};
		const open = renderer.openUrl;
		renderer.openUrl = (url) => {
			const at = this.#pressed;
			if (!url.startsWith("castro:")) open(url);
			else if (at) {
				this.page.rowAt(at.row)?.act?.(at.column);
				this.#keepPlace();
			}
		};
	}

	/** The line at a row of what scrolls or of the screen, by which a selection takes words alone. */
	lineAt(row: number, isScrolled: boolean): Line | undefined {
		const { screen } = this;
		if (screen.customHeader || screen.ui.hasOverlay()) return undefined;
		if (isScrolled) {
			const above = [screen.headerContainer, screen.loadedResourcesContainer].reduce(
				(sum, part) => sum + part.render(this.#wide).length,
				0,
			);
			return this.page.rowAt(row - above)?.line;
		}
		const box = boxOf(screen.renderer.currentLayout?.root, screen.editorContainer);
		return box && row >= box.rect.y && row < box.rect.y + box.rect.height
			? this.dock.rowAt(row - box.rect.y)?.line
			: undefined;
	}

	/** Draws at a slower pace while another pane has the keyboard, as many agents may work side by side. */
	set isUnfocused(value: boolean) {
		this.motion.isSlow = value;
		if (!value) this.screen.ui.requestRender();
	}
}

let current: Look | undefined;

/** The look of the agent's terminal UI, where it has one. */
export const currentLook = (): Look | undefined => current;

export function look(): Look {
	if (!current) throw new Error("The agent has no terminal UI here");
	return current;
}

/** Offers the key that moves the command the agent waits on to the background, or takes the offer back. */
export function offerBackground(key: string | undefined): void {
	if (!current) return;
	current.moveKey = key && keySign(key);
	current.screen.ui.requestRender();
}

/** The lines of some code in the look's colors. */
export const highlighted = (code: string, lang: string | undefined): Line[] => highlightCode(code, lang).map(fromText);

/** What a terminal tells a program as its window or pane gets the keyboard, and as it loses it. */
const FOCUS = { "\x1b[I": false, "\x1b[O": true } as const;

/** Has pi draw in the look from its first frame on; called before pi starts. */
export function installLook(): void {
	const settings = SettingsManager.prototype as unknown as {
		settings: { hideThinkingBlock?: boolean };
		getHideThinkingBlock(): boolean;
		getTerminalCapabilityOverrides(): Record<string, unknown>;
	};
	// Thoughts are folded to a line once they are over, unless you had them stay open.
	settings.getHideThinkingBlock = function () {
		return this.settings.hideThinkingBlock ?? true;
	};
	if (process.env.TERM_PROGRAM === "casterm" && !process.env.TMUX) {
		// pi does not know Casterm, which shows links and pictures.
		const own = settings.getTerminalCapabilityOverrides;
		settings.getTerminalCapabilityOverrides = function () {
			return { images: "kitty", trueColor: true, hyperlinks: true, ...own.call(this) };
		};
	}
	dressPiTheme((theme) => {
		const paint = isSystemTheme(theme) ? knownPaint() : undefined;
		if (!paint) return theme;
		let dressed = themes.get(paint);
		if (!dressed) {
			dressed = lookTheme(paint.tones, paint.mode);
			themes.set(paint, dressed);
		}
		return dressed;
	});
	noteTerminalColors();
	dressDialogs(knownPaint);
	selectWords((row, isScrolled) => current?.lineAt(row, isScrolled));
	const viewport = TuiAltScreen.prototype as unknown as { handleViewportInput(data: string): unknown };
	const { handleViewportInput } = viewport;
	viewport.handleViewportInput = function (data) {
		if (data in FOCUS && current) current.isUnfocused = FOCUS[data as keyof typeof FOCUS];
		return handleViewportInput.call(this, data);
	};
	onPiScreen((screen) => {
		current = new Look(screen);
		rememberTui(screen.ui as unknown as Parameters<typeof rememberTui>[0]);
	});
}
const themes = new WeakMap<Paint, ReturnType<typeof lookTheme>>();

/** The colors to draw in where the agent's screen is not up yet, as pi asks something before it. */
let before: { paint: Paint; colors: TerminalColors; theme: unknown } | undefined;

/** The look's colors, once the terminal has said its own. */
function knownPaint(): Paint | undefined {
	if (current) return current.screen.themeController.terminalColors && current.paint;
	const colors = reportedColors();
	if (!colors) return undefined;
	const theme = piTheme();
	if (before?.colors !== colors || before.theme !== theme)
		before = { paint: new Paint(tonesFor(theme, colors), getTerminalColorMode()), colors, theme };
	return before.paint;
}
