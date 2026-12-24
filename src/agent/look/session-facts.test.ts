import { describe, expect, it } from "vitest";
import { tokensText } from "./session-facts.ts";

describe("a count of tokens", () => {
	it("is brief, as pi writes it", () => {
		expect([950, 1200, 34_000, 1_200_000, 12_000_000].map(tokensText)).toEqual(["950", "1.2k", "34k", "1.2M", "12M"]);
	});
});
