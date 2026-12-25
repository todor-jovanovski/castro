// The parts of pi's interactive mode that Castro draws in place of (ADR-0028). pi stays as it is and goes on doing
// everything but the drawing: Castro takes its interactive mode as it starts, gives the containers of its screen a
// render and a mouse handler of Castro's, and reads pi's own components as what they hold. What it relies on is named
// here, in one place, and pi-screen.test.ts checks that pi still has it, so an upgrade of pi that changes any of it fails
// there rather than on your screen.
import {
	type AssistantMessageComponent,
	type BashExecutionComponent,
	type BranchSummaryMessageComponent,
	type CompactionSummaryMessageComponent,
	type CustomMessageComponent,
	InteractiveMode,
	type SettingsManager,
	type SkillInvocationMessageComponent,
	type ToolExecutionComponent,
	type UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import {
	type Component,
	type Container,
	type Markdown,
	type MarkdownTheme,
	type ScrollView,
	type TerminalColors,
	TuiMainScreen,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@earendil-works/pi-tui";

/** What a component answers to a mouse event, or nothing where it leaves it alone. */
export type MouseAnswer = TuiMouseEventResult | undefined;

/** A container of pi's screen, whose drawing Castro takes over on the instance. */
export interface ScreenPart extends Component {
	children: Component[];
	addChild(component: Component): void;
	render(width: number): string[];
	invalidate(): void;
	handleMouse(event: TuiMouseEvent): MouseAnswer;
}

/** What scrolls in fullscreen, and where it is scrolled to. */
export type Scrolling = Pick<
	ScrollView,
	"scrollTop" | "viewportHeight" | "isFollowingEnd" | "scrollTo" | "scrollToEnd"
>;

type MarkdownTransformer = (
	markdown: string,
	context: {
		messageType: string;
		isStreaming: boolean;
		availableWidth: number;
		messageId?: string;
		timestamp?: string;
	},
) => string;

/** pi's terminal, in the mode it runs in; the fullscreen one lays the screen out and selects text itself. */
export interface PiRenderer {
	mode: "fullscreen" | "regular";
	terminal: { rows: number; columns: number };
	openUrl?: (url: string) => void;
	/** What stands over the page's last line while it is scrolled away from its end. */
	scrollToEndIndicator?: () => string;
	currentLayout?: { root: LayoutBox };
	getFocusedComponent(): Component | null;
}

export interface LayoutBox {
	component: Component;
	rect: { x: number; y: number; width: number; height: number };
	children: LayoutBox[];
}

/** What pi shows while it works, waits to try again or compacts. */
export interface StatusIndicator {
	kind: "working" | "retry" | "compaction" | "branchSummary";
	message: string;
}

export interface PiScreen {
	ui: {
		requestRender(force?: boolean): void;
		invalidate(): void;
		hasOverlay(): boolean;
		/** Whether another program has the terminal, as an editor you write a message in. */
		stopped: boolean;
		/** Asks the terminal how large its letters are, unless it shows no pictures. */
		queryCellSize(): void;
		terminal: { rows: number; columns: number; write(data: string): void };
	};
	renderer: PiRenderer;
	/** The whole of what scrolls: the header, what was loaded, and the conversation. */
	documentContainer: Container;
	headerContainer: ScreenPart;
	loadedResourcesContainer: ScreenPart;
	chatContainer: ScreenPart;
	/** What stays below it. */
	pendingMessagesContainer: ScreenPart;
	statusContainer: ScreenPart;
	widgetContainerAbove: ScreenPart;
	extensionWidgetsAbove: Map<string, Component>;
	editorContainer: ScreenPart;
	footerContainer: ScreenPart;
	transcriptScrollView?: Scrolling;
	editor: Component;
	/** An extension's own header or footer, which is drawn as it is. */
	customHeader?: Component;
	customFooter?: Component;
	builtInHeader?: Component;
	activeStatusIndicator?: StatusIndicator;
	/** What an extension has it say while the agent works, in place of what it does. */
	workingMessage?: string;
	pendingBashComponents: Component[];
	isBashMode: boolean;
	toolOutputExpanded: boolean;
	hideThinkingBlock: boolean;
	options: { initialMessage?: string; initialMessages?: string[] };
	session: { isStreaming: boolean; isIdle: boolean; state: { messages: unknown[] } };
	sessionManager: { getCwd(): string; getSessionId(): string };
	settingsManager: Pick<SettingsManager, "getQuietStartup" | "getTerminalCapabilityOverrides"> & {
		settings: { hideThinkingBlock?: boolean };
	};
	themeController: { terminalColors?: TerminalColors };
	footerDataProvider: {
		getGitBranch(): string | null;
		getExtensionStatuses(): ReadonlyMap<string, string>;
		getAvailableProviderCount(): number;
	};
	getMarkdownTransformers(): MarkdownTransformer[];
	getMarkdownThemeWithSettings(): MarkdownTheme;
	getAllQueuedMessages(): { steering: string[]; followUp: string[] };
	showStatus(message: string): void;
	showError(message: string): void;
	showWarning(message: string): void;
	suggestBugReport(): void;
}

/** The fields of pi's components that Castro reads, which their types keep to themselves. */
export type UserData = { text: string; messageId?: string; timestamp?: string };
export interface AssistantMessage {
	content: (
		| { type: "text"; text: string }
		| { type: "thinking"; thinking: string }
		| { type: "toolCall"; id: string }
	)[];
	timestamp: number;
	stopReason?: string;
	errorMessage?: string;
}
export type AssistantData = {
	lastMessage?: AssistantMessage;
	isStreaming: boolean;
	hideThinkingBlock: boolean;
	/** The thoughts you opened or closed on their own: whether each is hidden. */
	thinkingVisibilityOverrides: Map<number, boolean>;
	messageId?: string;
	timestamp?: string;
};
export interface ToolResult {
	content: { type: string; text?: string; data?: string; mimeType?: string }[];
	details?: unknown;
	isError?: boolean;
	durationMs?: number;
}
export type ToolData = {
	toolName: string;
	toolCallId: string;
	args: Record<string, unknown> | undefined;
	argsPending: boolean;
	expanded: boolean;
	/** Whether it has no final result yet. */
	isPartial: boolean;
	executionStarted: boolean;
	result?: ToolResult;
	toolDefinition?: { label?: string; renderCall?: unknown; renderResult?: unknown };
	callRendererComponent?: Component;
	resultRendererComponent?: Component;
	imageComponents: Component[];
	cwd: string;
	updateDisplay(): void;
	setExpanded(expanded: boolean): void;
};
export type ShellData = {
	command: string;
	outputLines: string[];
	status: "running" | "complete" | "cancelled" | "error";
	exitCode?: number | null;
	expanded: boolean;
	/** `dim` where its output is kept from the agent. */
	colorKey: string;
	fullOutputPath?: string;
	setExpanded(expanded: boolean): void;
};
export type SkillData = {
	expanded: boolean;
	skillBlock: { name: string; content: string };
	setExpanded(expanded: boolean): void;
};
export type SummaryData = {
	expanded: boolean;
	message: { summary: string; tokensBefore?: number };
	setExpanded(expanded: boolean): void;
};
export type CustomData = { message: { customType: string }; customComponent?: Component };
/** A custom entry of the session, whose component pi does not export. */
export type EntryData = { entry: { customType: string; data?: unknown }; customComponent?: Component };

/** A component's fields, past its types. */
export const dataOf = {
	user: (component: UserMessageComponent) => component as unknown as UserData,
	assistant: (component: AssistantMessageComponent) => component as unknown as AssistantData,
	tool: (component: ToolExecutionComponent) => component as unknown as ToolData,
	shell: (component: BashExecutionComponent) => component as unknown as ShellData,
	skill: (component: SkillInvocationMessageComponent) => component as unknown as SkillData,
	summary: (component: CompactionSummaryMessageComponent | BranchSummaryMessageComponent) =>
		component as unknown as SummaryData,
	custom: (component: CustomMessageComponent) => component as unknown as CustomData,
	markdown: (component: Markdown) => component as unknown as { text: string },
	picture: (component: Component) => component as unknown as { dimensions: { widthPx: number; heightPx: number } },
	entry: (component: Component): EntryData | undefined => {
		const { entry } = component as unknown as Partial<EntryData>;
		return typeof entry === "object" && typeof entry?.customType === "string"
			? (component as unknown as EntryData)
			: undefined;
	},
};

/** Calls back with pi's interactive mode as it starts, before it draws anything. */
export function onPiScreen(take: (screen: PiScreen) => void): void {
	const mode = InteractiveMode.prototype;
	const { init } = mode;
	mode.init = function (this: InteractiveMode) {
		if (!taken.has(this)) {
			taken.add(this);
			take(this as unknown as PiScreen);
		}
		return init.call(this);
	};
}
const taken = new WeakSet<InteractiveMode>();

type AskColors = (options: {
	timeoutMs: number;
	onLateReply?: (colors: TerminalColors) => void;
}) => Promise<TerminalColors>;

let reported: TerminalColors | undefined;

/** The colors the terminal reported last, to whichever of pi's screens asked. */
export const reportedColors = (): TerminalColors | undefined => reported;

/** Takes note of the colors the terminal reports as pi asks for them, also before the agent's screen is up. */
export function noteTerminalColors(): void {
	const terminal = Object.getPrototypeOf(TuiMainScreen.prototype) as { queryTerminalColors: AskColors };
	const { queryTerminalColors } = terminal;
	const note = (colors: TerminalColors) => {
		reported = colors;
		return colors;
	};
	terminal.queryTerminalColors = function (options) {
		const { onLateReply } = options;
		const late = onLateReply && ((colors: TerminalColors) => onLateReply(note(colors)));
		return queryTerminalColors.call(this, { ...options, ...(late ? { onLateReply: late } : {}) }).then(note);
	};
}

/** The screen's box of a component, by where pi laid it out last. */
export function boxOf(root: LayoutBox | undefined, component: Component): LayoutBox | undefined {
	if (!root || root.component === component) return root;
	for (const child of root.children) {
		const found = boxOf(child, component);
		if (found) return found;
	}
	return undefined;
}
