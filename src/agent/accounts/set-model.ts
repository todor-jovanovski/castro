// Moving a session to a model once pi knows its account has a login. pi refuses a model whose provider its last check
// of logins found none for, and it checks in the background as accounts are registered, where a check that starts
// later drops one under way, so right after /login pi may not know of the new account's login yet, and a move to it
// would fail for no reason you could see.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Model } from "../routed-model.ts";

/** How many times pi checks the account's login on its own: each is dropped only when another check starts meanwhile. */
const CHECKS = 5;

/** Moves the session to a model, as pi.setModel does, once pi knows its account's login; says whether it moved. */
export async function setModelOnceKnown(
	pi: Pick<ExtensionAPI, "setModel">,
	registry: Pick<ExtensionContext["modelRegistry"], "hasConfiguredAuth" | "refresh">,
	model: Model,
): Promise<boolean> {
	for (let checked = 0; checked < CHECKS && !registry.hasConfiguredAuth(model); checked++) {
		await registry.refresh({ allowNetwork: false, providers: [model.provider] });
	}
	return pi.setModel(model).catch(() => false);
}
