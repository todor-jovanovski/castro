// What the look relies on in pi that pi's types keep to themselves. An upgrade of pi that changes any of it fails here,
// by name, rather than on your screen.
import {
	AssistantMessageComponent,
	BashExecutionComponent,
	BranchSummaryMessageComponent,
	CompactionSummaryMessageComponent,
	ExtensionInputComponent,
	ExtensionSelectorComponent,
	InteractiveMode,
	initTheme,
	SettingsManager,
	SkillInvocationMessageComponent,
	ToolExecutionComponent,
	UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import {
	Editor,
	Markdown,
	ScrollView,
	SelectList,
	type TUI,
	TuiAltScreen,
	TuiMainScreen,
} from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import { dataOf, type PiRenderer, type PiScreen, type Scrolling } from "./pi-screen.ts";

const THEME = Symbol.for("@earendil-works/pi-coding-agent:theme");

beforeAll(() => initTheme("dark"));

/** The names a class sets or calls on itself that are missing from its source. */
const missing = (source: string, names: readonly string[]) =>
	names.filter(
		(name) => !new RegExp(`\\bthis\\.${name}\\b|^\\s+(?:async |static |get |set )*${name}\\b`, "m").test(source),
	);

describe("pi's interactive mode", () => {
	it("has the parts of its screen the look takes over, and what it reads of the session", () => {
		// Each name of PiScreen, or this does not compile.
		const parts: Record<keyof PiScreen, true> = {
			ui: true,
			renderer: true,
			documentContainer: true,
			headerContainer: true,
			loadedResourcesContainer: true,
			chatContainer: true,
			pendingMessagesContainer: true,
			statusContainer: true,
			widgetContainerAbove: true,
			extensionWidgetsAbove: true,
			editorContainer: true,
			footerContainer: true,
			transcriptScrollView: true,
			editor: true,
			customHeader: true,
			customFooter: true,
			builtInHeader: true,
			activeStatusIndicator: true,
			workingMessage: true,
			pendingBashComponents: true,
			isBashMode: true,
			toolOutputExpanded: true,
			hideThinkingBlock: true,
			options: true,
			session: true,
			sessionManager: true,
			settingsManager: true,
			themeController: true,
			footerDataProvider: true,
			getMarkdownTransformers: true,
			getMarkdownThemeWithSettings: true,
			getAllQueuedMessages: true,
			showStatus: true,
			showError: true,
			showWarning: true,
			suggestBugReport: true,
		};
		const others = [
			"init",
			"showStartupNoticesIfNeeded",
			"showPackageUpdateNotification",
			"startupNoticesShown",
			"changelogMarkdown",
			"version",
			"extensionChangelogUpdates",
		];
		expect(missing(String(InteractiveMode), [...Object.keys(parts), ...others])).toEqual([]);
		expect(String(InteractiveMode)).toContain("✓ New session started");
		expect(String(InteractiveMode)).toMatch(/Retry failed after \$\{event\.attempt\} attempts: /);
	});

	it("keeps its theme where the look finds it, and asks its settings what the look answers", () => {
		expect((globalThis as Record<symbol, unknown>)[THEME]).toMatchObject({ colors: expect.anything() });
		for (const name of ["getHideThinkingBlock", "getTerminalCapabilityOverrides", "getQuietStartup"])
			expect(SettingsManager.prototype).toHaveProperty(name);
	});
});

describe("pi's terminal", () => {
	it("asks for the terminal's colors in one place, whichever mode it is in", () => {
		const terminal = Object.getPrototypeOf(TuiMainScreen.prototype);
		expect(terminal).toBe(Object.getPrototypeOf(TuiAltScreen.prototype));
		expect(Object.hasOwn(terminal, "queryTerminalColors")).toBe(true);
	});

	it("selects, scrolls and opens links the way the look changes", () => {
		for (const name of ["getSelectionBounds", "getSelectionColumns", "handleViewportInput"])
			expect(TuiAltScreen.prototype).toHaveProperty(name);
		const renderer: Record<keyof PiRenderer, true> = {
			mode: true,
			terminal: true,
			openUrl: true,
			scrollToEndIndicator: true,
			currentLayout: true,
			getFocusedComponent: true,
		};
		const all = String(TuiAltScreen) + String(Object.getPrototypeOf(TuiMainScreen));
		expect(missing(all, Object.keys(renderer))).toEqual([]);
		const scrolling: Record<keyof Scrolling, true> = {
			scrollTop: true,
			viewportHeight: true,
			isFollowingEnd: true,
			scrollTo: true,
			scrollToEnd: true,
		};
		expect(missing(String(ScrollView), Object.keys(scrolling))).toEqual([]);
	});

	it("asks how large the terminal's letters are by itself, while it has the terminal", () => {
		const terminal = String(Object.getPrototypeOf(TuiMainScreen));
		expect(missing(terminal, ["queryCellSize", "consumeCellSizeResponse", "stopped", "invalidate"])).toEqual([]);
		// Its own listeners come first, so one can keep an answer from it.
		expect(terminal.indexOf("this.inputListeners.size")).toBeLessThan(
			terminal.indexOf("this.consumeCellSizeResponse(data)"),
		);
	});

	it("draws lists, the message box and Markdown in the steps the look takes over", () => {
		expect(SelectList.prototype).toHaveProperty("renderItem");
		for (const name of ["renderToken", "renderInlineTokens", "setText"])
			expect(Markdown.prototype).toHaveProperty(name);
		expect(missing(String(Markdown), ["blockHighlightedCode", "text"])).toEqual([]);
		const box = ["renderedVisibleLineCount", "renderedAutocompleteHeight", "scrollOffset"];
		expect(missing(String(Editor), box)).toEqual([]);
	});
});

describe("pi's components", () => {
	it("hold what the look draws of them", () => {
		const ui = { requestRender: () => {} } as unknown as TUI;
		const said = dataOf.user(new UserMessageComponent("Hello"));
		expect(said.text).toBe("Hello");

		const message = {
			role: "assistant",
			content: [{ type: "thinking", thinking: "Hm" }],
			timestamp: 1,
			stopReason: "stop",
		} as unknown as NonNullable<ConstructorParameters<typeof AssistantMessageComponent>[0]>;
		const answer = dataOf.assistant(new AssistantMessageComponent(message, true));
		expect(answer).toMatchObject({ lastMessage: message, hideThinkingBlock: true });
		expect(answer.thinkingVisibilityOverrides).toBeInstanceOf(Map);
		expect("isStreaming" in answer).toBe(true);

		const tool = new ToolExecutionComponent("read", "call-1", { path: "a.ts" }, {}, undefined, ui, "/p");
		expect(dataOf.tool(tool)).toMatchObject({
			toolName: "read",
			toolCallId: "call-1",
			args: { path: "a.ts" },
			expanded: false,
			isPartial: true,
			executionStarted: false,
			imageComponents: [],
			cwd: "/p",
		});
		tool.updateResult({ content: [{ type: "text", text: "a" }], isError: false }, false);
		expect(dataOf.tool(tool)).toMatchObject({ isPartial: false, result: { content: [{ type: "text", text: "a" }] } });
		expect(
			missing(String(ToolExecutionComponent), ["callRendererComponent", "resultRendererComponent", "argsPending"]),
		).toEqual([]);

		const shell = new BashExecutionComponent("ls", ui, true);
		shell.appendOutput("one\ntwo");
		shell.setComplete(1, false);
		expect(dataOf.shell(shell)).toMatchObject({
			command: "ls",
			outputLines: ["one", "two"],
			status: "error",
			exitCode: 1,
			expanded: false,
			colorKey: "dim",
		});

		const block = { name: "tdd", location: "/s", content: "Test first", userMessage: undefined };
		const skill = dataOf.skill(new SkillInvocationMessageComponent(block));
		expect(skill).toMatchObject({ expanded: false, skillBlock: { name: "tdd", content: "Test first" } });
		const compacted = { role: "compactionSummary", summary: "So far", tokensBefore: 9, timestamp: 1 } as const;
		expect(dataOf.summary(new CompactionSummaryMessageComponent(compacted))).toMatchObject({ message: compacted });
		const left = { role: "branchSummary", summary: "Left", fromId: "1", timestamp: 1 } as const;
		expect(dataOf.summary(new BranchSummaryMessageComponent(left))).toMatchObject({ message: left });
	});

	it("ask in dialogs whose question, answers and field the look reads", () => {
		const picked: string[] = [];
		const selector = new ExtensionSelectorComponent(
			"Which?",
			["One", "Two"],
			(option) => picked.push(option),
			() => {},
		);
		expect(selector).toMatchObject({
			options: ["One", "Two"],
			selectedIndex: 0,
			titleText: { text: expect.stringContaining("Which?") },
		});
		(selector as unknown as { onSelectCallback(option: string): void }).onSelectCallback("Two");
		expect(picked).toEqual(["Two"]);
		const input = new ExtensionInputComponent(
			"Name?",
			undefined,
			() => {},
			() => {},
		);
		expect(input).toMatchObject({ titleText: { text: expect.stringContaining("Name?") }, input: { prompt: "> " } });
	});
});
