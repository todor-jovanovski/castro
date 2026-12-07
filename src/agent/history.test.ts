import { describe, expect, it } from "vitest";
import { historyArgs } from "./history.ts";

describe("/history's arguments", () => {
	it("are the words to search for, after --all for every project's sessions", () => {
		expect(historyArgs("  connection reset ")).toEqual({ all: false, words: "connection reset" });
		expect(historyArgs("--all connection reset")).toEqual({ all: true, words: "connection reset" });
		expect(historyArgs("--all")).toEqual({ all: true, words: "" });
		expect(historyArgs("--allowed")).toEqual({ all: false, words: "--allowed" });
	});
});
