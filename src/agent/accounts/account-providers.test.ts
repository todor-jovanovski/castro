import {
	type ApiKeyCredential,
	type AssistantMessage,
	defaultProviderAuthContext,
	fauxAssistantMessage,
	fauxProvider,
	normalizeContext,
	type Provider,
} from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { accountProvider, lockedProvider } from "./account-providers.ts";

function service() {
	const faux = fauxProvider({ provider: "svc", models: [{ id: "m" }] });
	const base: Provider = {
		...faux.provider,
		auth: {
			apiKey: {
				name: "Service key",
				resolve: async ({ credential }) =>
					credential?.key
						? { auth: { apiKey: credential.key }, source: "stored credential" }
						: { auth: { apiKey: "from-environment" }, source: "SVC_KEY" },
			},
		},
	};
	return { faux, base };
}

function answered(provider: string, text: string): AssistantMessage {
	return { ...fauxAssistantMessage(text), provider, model: "m" };
}

const input = (credential?: ApiKeyCredential) => ({
	ctx: defaultProviderAuthContext(),
	credential,
	signal: new AbortController().signal,
});

describe("an account's provider", () => {
	it("offers the service's models as its own, and answers as itself, the service seeing its own provider", async () => {
		const { faux, base } = service();
		let seen: { provider: string; answers: string[] } | undefined;
		faux.setResponses([
			(context, _options, _state, model) => {
				seen = {
					provider: model.provider,
					answers: context.messages.flatMap((message) => (message.role === "assistant" ? [message.provider] : [])),
				};
				return fauxAssistantMessage("Hello.");
			},
		]);
		const account = accountProvider({
			id: "svc-2",
			service: "svc",
			name: "Svc (work)",
			kind: "login",
			usable: true,
			base,
		});
		const [model] = account.getModels();
		if (!model) throw new Error("The account offers no model");
		expect(model.provider).toBe("svc-2");
		// The same object while the service's model lasts, so pi does not take it for a new model.
		expect(account.getModels()[0]).toBe(model);
		const api = faux.provider.getModels()[0]?.api ?? "";
		const context = normalizeContext({
			messages: [
				{ role: "user", content: "One", timestamp: 1 },
				{ ...answered("svc-2", "Mine."), api },
				{ role: "user", content: "Two", timestamp: 2 },
				{ ...answered("svc", "The other account's."), api },
				{ role: "user", content: "Three", timestamp: 3 },
				{ ...answered("elsewhere", "Another provider's."), api },
				{ role: "user", content: "Four", timestamp: 4 },
			],
		});
		const result = await account.streamSimple(model, context).result();
		expect(result.provider).toBe("svc-2");
		expect(result.content).toEqual([{ type: "text", text: "Hello." }]);
		// Its own answers are the service's own; those of pi's own account there are another's, so their thinking and
		// signatures never cross accounts.
		expect(seen).toEqual({ provider: "svc", answers: ["svc", "svc (another account)", "elsewhere"] });
	});

	it("resolves a login only as stored for it, and a key only as found without one", async () => {
		const { base } = service();
		const login = accountProvider({
			id: "svc-2",
			service: "svc",
			name: "Svc (work)",
			kind: "login",
			usable: true,
			base,
		});
		expect(await login.auth.apiKey?.resolve(input())).toBeUndefined();
		expect((await login.auth.apiKey?.resolve(input({ type: "api_key", key: "work" })))?.auth.apiKey).toBe("work");
		const key = accountProvider({
			id: "svc-env",
			service: "svc",
			name: "Svc (SVC_KEY)",
			kind: "key",
			usable: true,
			base,
		});
		expect((await key.auth.apiKey?.resolve(input({ type: "api_key", key: "work" })))?.auth.apiKey).toBe(
			"from-environment",
		);
		expect(await key.auth.apiKey?.check?.(input())).toEqual({ type: "api_key", source: "SVC_KEY" });
	});

	it("offers nothing and resolves nothing where the folder's list does not name it", async () => {
		const { base } = service();
		const account = accountProvider({
			id: "svc-2",
			service: "svc",
			name: "Svc (work)",
			kind: "login",
			usable: false,
			base,
		});
		expect(account.getModels()).toEqual([]);
		expect(await account.auth.apiKey?.resolve(input({ type: "api_key", key: "work" }))).toBeUndefined();
		expect(account.auth.oauth).toBeUndefined();
		const locked = lockedProvider(base);
		expect(locked.id).toBe("svc");
		expect(locked.getModels()).toEqual([]);
		expect(await locked.auth.apiKey?.check?.(input({ type: "api_key", key: "personal" }))).toBeUndefined();
	});
});
