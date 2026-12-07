// Each account beyond a provider's first login is a provider of its own in pi (ADR-0024): a wrapper around pi's provider
// for the service, under the account's id, with copies of its models, so pi resolves, refreshes and stores the account's
// login under that id. A key from the environment or models.json gets a wrapper too, which resolves only that key, so
// pi's own provider never falls back to it. An account a folder does not list offers no models there and resolves
// nothing, and pi's own provider is replaced by such a locked one where its login is not listed.
import {
	type ApiKeyAuth,
	type AssistantMessageEvent,
	type AssistantMessageEventStream,
	createAssistantMessageEventStream,
	lazyStream,
	type Message,
	type Model,
	type Provider,
	type ProviderAuth,
	type TranscriptContext,
} from "@earendil-works/pi-ai";

// biome-ignore lint/suspicious/noExplicitAny: pi-ai's provider is generic over the API, which a wrapper passes through.
type AnyModel = Model<any>;

/** An assistant message of another account at the same service, which must not look like this account's own. */
const ANOTHER_ACCOUNT = "(another account)";

/** The response of the service relabelled as the account's, so the session records which account answered. */
function relabeled(inner: AssistantMessageEventStream, id: string): AssistantMessageEventStream {
	const outer = createAssistantMessageEventStream();
	const label = (event: AssistantMessageEvent) => {
		if ("partial" in event) event.partial.provider = id;
		if (event.type === "done") event.message.provider = id;
		if (event.type === "error") event.error.provider = id;
	};
	void (async () => {
		let result: Parameters<typeof outer.end>[0];
		for await (const event of inner) {
			label(event);
			outer.push(event);
			if (event.type === "done") result = event.message;
			else if (event.type === "error") result = event.error;
		}
		result = await inner.result();
		result.provider = id;
		outer.end(result);
	})();
	return outer;
}

/**
 * The transcript as the service sees it: this account's earlier answers as the service's own, and those of the account
 * pi's own provider is, at the same service, as another's, so thinking and its signatures never cross accounts.
 */
function asService(context: TranscriptContext, id: string, service: string): TranscriptContext {
	const relabel = (message: Message): Message => {
		if (message.role !== "assistant") return message;
		if (message.provider === id) return { ...message, provider: service };
		if (message.provider === service) return { ...message, provider: `${service} ${ANOTHER_ACCOUNT}` };
		return message;
	};
	return { ...context, messages: context.messages.map(relabel) };
}

/** The account's copies of the service's models, kept per model so a model stays the same object while it lasts. */
function modelCopies(id: string): (models: readonly AnyModel[]) => AnyModel[] {
	const copies = new WeakMap<AnyModel, AnyModel>();
	return (models) =>
		models.map((model) => {
			let copy = copies.get(model);
			if (!copy) {
				copy = { ...model, provider: id };
				copies.set(model, copy);
			}
			return copy;
		});
}

/** Auth that resolves nothing: an account this folder does not list, or pi's own provider where it is not an account. */
export const LOCKED_AUTH: ProviderAuth = {
	apiKey: { name: "Not listed for this folder", check: async () => undefined, resolve: async () => undefined },
};

/** A login's auth: the service's, but an API key only as stored for the account, never the environment's. */
function loginAuth(auth: ProviderAuth): ProviderAuth {
	const apiKey: ApiKeyAuth | undefined = auth.apiKey && {
		name: auth.apiKey.name,
		login: auth.apiKey.login,
		check: async (input) => {
			if (!input.credential) return undefined;
			if (auth.apiKey?.check) return auth.apiKey.check(input);
			const resolved = await auth.apiKey?.resolve(input);
			return resolved ? { type: "api_key", source: resolved.source } : undefined;
		},
		resolve: async (input) => (input.credential ? auth.apiKey?.resolve(input) : undefined),
	};
	return { ...(apiKey ? { apiKey } : {}), ...(auth.oauth ? { oauth: auth.oauth } : {}) };
}

/** A key's auth: what the service finds without a stored login, as an environment variable or a models.json key. */
function keyAuth(auth: ProviderAuth): ProviderAuth {
	const apiKey = auth.apiKey;
	if (!apiKey) return LOCKED_AUTH;
	return {
		apiKey: {
			name: apiKey.name,
			check: async (input) => {
				const ambient = { ...input, credential: undefined };
				if (apiKey.check) return apiKey.check(ambient);
				const resolved = await apiKey.resolve(ambient);
				return resolved ? { type: "api_key", source: resolved.source } : undefined;
			},
			resolve: (input) => apiKey.resolve({ ...input, credential: undefined }),
		},
	};
}

export interface AccountProviderOptions {
	/** pi's id of the account's provider, as anthropic-2 or anthropic-env. */
	id: string;
	/** The service it is at, as anthropic. */
	service: string;
	/** Its name in pi's own lists, as Anthropic (work-claude). */
	name: string;
	kind: "login" | "key";
	/** Whether this folder's list names it. */
	usable: boolean;
	/** pi's provider for the service, whose models, auth and streams the account's are. */
	base: Provider;
}

/** An account's provider: the service's models, auth and streams, under the account's id. */
export function accountProvider(options: AccountProviderOptions): Provider {
	const { id, service, kind, usable, base } = options;
	const copies = modelCopies(id);
	const toService = (model: AnyModel): AnyModel => ({ ...model, provider: service });
	const models = () => (usable ? copies(base.getModels()) : []);
	const provider: Provider = {
		id,
		name: options.name,
		baseUrl: base.baseUrl,
		headers: base.headers,
		auth: usable ? (kind === "login" ? loginAuth(base.auth) : keyAuth(base.auth)) : LOCKED_AUTH,
		getModels: models,
		getAllModels: models,
		stream: (model, context, streamOptions) =>
			lazyStream(
				model,
				async () => relabeled(base.stream(toService(model), asService(context, id, service), streamOptions), id),
				undefined,
				streamOptions?.signal,
			),
		streamSimple: (model, context, streamOptions) =>
			lazyStream(
				model,
				async () => relabeled(base.streamSimple(toService(model), asService(context, id, service), streamOptions), id),
				undefined,
				streamOptions?.signal,
			),
	};
	if (base.filterModels) {
		provider.filterModels = (list, credential) =>
			copies((base.filterModels?.(list.map(toService), credential) ?? list) as AnyModel[]);
	}
	if (base.fetchDeferred) {
		provider.fetchDeferred = (model, handle, deferredOptions) =>
			lazyStream(
				model,
				async () => {
					if (!base.fetchDeferred) throw new Error(`${service} does not support deferred responses`);
					return relabeled(base.fetchDeferred(toService(model), handle, deferredOptions), id);
				},
				undefined,
				deferredOptions?.signal,
			);
	}
	if (base.cancelDeferred) {
		provider.cancelDeferred = async (model, handle, deferredOptions) =>
			base.cancelDeferred?.(toService(model), handle, deferredOptions);
	}
	return provider;
}

/** pi's own provider for a service, locked: no models, and nothing it resolves, where its login is not listed. */
export function lockedProvider(base: Provider): Provider {
	return {
		id: base.id,
		name: base.name,
		baseUrl: base.baseUrl,
		headers: base.headers,
		auth: LOCKED_AUTH,
		getModels: () => [],
		getAllModels: () => [],
		stream: (model, context, options) => base.stream(model, context, options),
		streamSimple: (model, context, options) => base.streamSimple(model, context, options),
	};
}
