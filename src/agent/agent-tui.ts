// The agent's terminal UI, which pi hands extensions only in the factories of the components they show. Castro takes it
// from its footer's factory, which pi calls at once as a session starts in its interactive mode, for what needs to know
// which component your keys go to.
import { type Component, Editor, type TUI } from "@earendil-works/pi-tui";

let current: TUI | undefined;

export function rememberTui(tui: TUI): void {
	current = tui;
}

export function agentTui(): TUI | undefined {
	return current;
}

/** The component your keys go to; pi's terminal UIs all tell, though the interface they share leaves it out. */
function focused(tui: TUI): Component | null {
	const withFocus = tui as TUI & { getFocusedComponent?: () => Component | null };
	return withFocus.getFocusedComponent?.() ?? null;
}

/** Whether your keys go to the agent's message editor, with nothing over it, rather than to a dialog or an overlay. */
export function editorHasFocus(): Editor | undefined {
	const tui = current;
	if (!tui || tui.hasOverlay()) return undefined;
	const component = focused(tui);
	return component instanceof Editor ? component : undefined;
}

/**
 * Presses Esc in the dialog your keys go to, as you would in the agent's pane, which answers it as dismissed. Says
 * whether there was one: the message editor and overlays are left alone, as Esc there would stop a run or close them.
 */
export function dismissDialog(): boolean {
	const tui = current;
	if (!tui || tui.hasOverlay()) return false;
	const component = focused(tui);
	if (!component?.handleInput || component instanceof Editor) return false;
	component.handleInput("\x1b");
	tui.requestRender();
	return true;
}
