// The agent's language tools in Casterm: answered by the language servers of its daemon, which its editor shares, so no
// editor server starts for them.
import type { RequestOptions } from "../agent/editor-link.ts";
import type { FoundDiagnostic, FoundLocation, LanguageServers, SymbolOnLine } from "../agent/editor-tools.ts";
import type { CastermApi } from "./api.ts";

/** How long Casterm waits for a server that loads the project before it says what the server does, for you to see. */
const LOADING_S = 2;
/** Longer than Casterm lets a language server think about one question. */
const ANSWER_MS = 90_000;

interface Places {
	places: FoundLocation[];
	/** What is in no file, by its address. */
	elsewhere: string[];
}

interface Checked {
	files: { path: string; problems: FoundDiagnostic[]; note?: string; error?: string }[];
}

export function castermLanguages(api: CastermApi): LanguageServers {
	/** Asks again while the language server loads, which only you end. */
	async function ask<T extends object>(
		method: string,
		params: Record<string, unknown>,
		{ signal, onProgress }: RequestOptions,
	): Promise<T> {
		const limits = { signal, timeoutMs: ANSWER_MS };
		for (;;) {
			const answer = await api.request<T | { loading: string }>(method, { ...params, wait: LOADING_S }, limits);
			if (!("loading" in answer)) return answer;
			onProgress?.(answer.loading);
		}
	}
	const find =
		(method: string) =>
		async ({ symbol, ...at }: SymbolOnLine, options: RequestOptions) => {
			const { places, elsewhere } = await ask<Places>(method, { ...at, name: symbol }, options);
			return { files: places, others: elsewhere };
		};
	return {
		definition: find("definition"),
		usages: find("usages"),
		async diagnostics(paths, options) {
			const { files } = await ask<Checked>("diagnostics", { paths }, options);
			return files.map(({ problems, ...file }) => ({ ...file, diagnostics: problems }));
		},
	};
}
