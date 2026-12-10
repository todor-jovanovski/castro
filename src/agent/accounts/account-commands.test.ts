import { describe, expect, it } from "vitest";
import { placeLogin } from "./account-commands.ts";

const personal = { id: "anthropic", provider: "anthropic", name: "personal", identity: "me/personal-org" };
const work = { id: "anthropic-2", provider: "anthropic", name: "work", identity: "me-at-work/team-org" };
const known = new Map([
	["anthropic", "me/personal-org"],
	["anthropic-2", "me-at-work/team-org"],
]);
const oauth = (identity: string | undefined) => ({ kind: "oauth" as const, identity });

describe("placeLogin", () => {
	it("renews an account you have rather than adding it again, whichever you chose", () => {
		expect(placeLogin([personal, work], known, oauth("me/personal-org"), undefined)).toEqual({ renew: personal });
		expect(placeLogin([personal, work], known, oauth("me-at-work/team-org"), personal)).toEqual({ renew: work });
	});

	it("adds an account no login of yours is, or one that says nothing of which it is", () => {
		expect(placeLogin([personal], known, oauth("someone/else"), undefined)).toEqual({ add: true });
		expect(placeLogin([personal], known, oauth(undefined), undefined)).toEqual({ add: true });
	});

	it("logs in again to the account you chose when it is that one, or either is unknown", () => {
		expect(placeLogin([personal], known, oauth("me/personal-org"), personal)).toEqual({ again: true });
		expect(placeLogin([personal], known, oauth(undefined), personal)).toEqual({ again: true });
		expect(placeLogin([personal], new Map(), oauth("someone/else"), personal)).toEqual({ again: true });
	});

	it("asks when a subscription login is another account than the one you logged in to again", () => {
		expect(placeLogin([personal], known, oauth("someone/else"), personal)).toEqual({ ask: true });
	});

	it("takes another key for a key account as its new key", () => {
		const keyed = { id: "openai", provider: "openai", name: "openai" };
		const keys = new Map([["openai", "key:old"]]);
		expect(placeLogin([keyed], keys, { kind: "api_key", identity: "key:new" }, keyed)).toEqual({ again: true });
		expect(placeLogin([keyed], keys, { kind: "api_key", identity: "key:old" }, undefined)).toEqual({ renew: keyed });
	});
});
