// Logging in to an account in the agent's interface, with pi's own login dialog in place of the message editor, as pi's
// /login shows it: the sign-in link it opens, the code to paste, the key to enter, and the choices a provider asks for.
import type { AuthEvent, AuthPrompt, Credential, ProviderAuthInteraction } from "@earendil-works/pi-ai";
import {
	type ExtensionContext,
	ExtensionSelectorComponent,
	LoginDialogComponent,
} from "@earendil-works/pi-coding-agent";
import { type Component, Container, type Focusable, type TUI } from "@earendil-works/pi-tui";

const CANCELLED = "Login cancelled";

/** The dialog, or a choice the provider asks for in its place, whichever your keys go to. */
class LoginHost extends Container implements Focusable {
	readonly #tui: TUI;
	#shown: Component & Partial<Focusable>;
	#focused = false;

	constructor(tui: TUI, first: Component & Partial<Focusable>) {
		super();
		this.#tui = tui;
		this.#shown = first;
		this.addChild(first);
	}

	get focused(): boolean {
		return this.#focused;
	}

	set focused(value: boolean) {
		this.#focused = value;
		if ("focused" in this.#shown) this.#shown.focused = value;
	}

	show(component: Component & Partial<Focusable>): void {
		if ("focused" in this.#shown) this.#shown.focused = false;
		this.clear();
		this.addChild(component);
		this.#shown = component;
		if ("focused" in component) component.focused = this.#focused;
		this.#tui.requestRender();
	}

	handleInput(data: string): void {
		this.#shown.handleInput?.(data);
	}
}

function choose(
	host: LoginHost,
	dialog: LoginDialogComponent,
	prompt: AuthPrompt & { type: "select" },
): Promise<string> {
	return new Promise((resolve, reject) => {
		const back = () => host.show(dialog);
		const selector = new ExtensionSelectorComponent(
			prompt.message,
			prompt.options.map((option) => option.label),
			(label) => {
				back();
				const id = prompt.options.find((option) => option.label === label)?.id;
				if (id) resolve(id);
				else reject(new Error(CANCELLED));
			},
			() => {
				back();
				reject(new Error(CANCELLED));
			},
		);
		host.show(selector);
	});
}

async function answer(host: LoginHost, dialog: LoginDialogComponent, prompt: AuthPrompt): Promise<string> {
	const response =
		prompt.type === "select"
			? choose(host, dialog, prompt)
			: prompt.type === "manual_code"
				? dialog.showManualInput(prompt.message)
				: dialog.showPrompt(prompt.message, prompt.placeholder);
	const signal = prompt.signal;
	if (!signal) return response;
	if (signal.aborted) throw new Error(CANCELLED);
	let onAbort: (() => void) | undefined;
	const aborted = new Promise<never>((_resolve, reject) => {
		onAbort = () => reject(new Error(CANCELLED));
		signal.addEventListener("abort", onAbort, { once: true });
	});
	try {
		return await Promise.race([response, aborted]);
	} finally {
		if (onAbort) signal.removeEventListener("abort", onAbort);
	}
}

function tell(dialog: LoginDialogComponent, event: AuthEvent): void {
	if (event.type === "auth_url") dialog.showAuth(event.url, event.instructions);
	else if (event.type === "device_code") {
		dialog.showDeviceCode(event);
		dialog.showWaiting("Waiting for authentication...");
	} else if (event.type === "info") dialog.showInfo(event.message, event.links);
	else dialog.showProgress(event.message);
}

export type LoginOutcome = { credential: Credential } | { cancelled: true } | { error: string };

/** Runs a provider's login in pi's login dialog; the credential is the caller's to store. */
export function loginInDialog(
	ctx: ExtensionContext,
	providerName: string,
	title: string,
	login: (interaction: ProviderAuthInteraction) => Promise<Credential>,
): Promise<LoginOutcome> {
	return ctx.ui.custom<LoginOutcome>(
		(tui, _theme, _keybindings, done) => {
			const dialog = new LoginDialogComponent(tui, providerName, () => {}, providerName, title);
			const host = new LoginHost(tui, dialog);
			const interaction: ProviderAuthInteraction = {
				signal: dialog.signal,
				prompt: (prompt) => answer(host, dialog, prompt),
				notify: (event) => tell(dialog, event),
			};
			login(interaction).then(
				(credential) => done({ credential }),
				(error: Error) =>
					done(dialog.signal.aborted || error.message === CANCELLED ? { cancelled: true } : { error: error.message }),
			);
			return host;
		},
		{ blocked: { kind: "auth", message: `Log in to ${providerName}` } },
	);
}
