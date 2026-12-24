import { describe, expect, it } from "vitest";
import type { AssistantMessage } from "./pi-screen.ts";
import { blocksOf, lasted, notesOf, ThoughtClock } from "./thoughts.ts";

const message = (...content: AssistantMessage["content"]): AssistantMessage => ({ content, timestamp: 7 });
const thinking = (text: string) => ({ type: "thinking" as const, thinking: text });

describe("the notes of a thought", () => {
	it("are its paragraphs, named by the model's titles or by their first sentence", () => {
		const text =
			"The user wants `it` to slide. Then more.\n\n**Checking who calls**\n\nOnly handle does.\n\nI should read first";
		expect(notesOf(text)).toEqual([
			{
				title: "The user wants it to slide",
				named: false,
				text: "The user wants `it` to slide. Then more.",
				from: 0,
			},
			{ title: "Checking who calls", named: true, text: "Only handle does.", from: 42 },
			{ title: "I should read first", named: false, text: "I should read first", from: 85 },
		]);
	});

	it("keep lists and code with the words before them, over empty lines too", () => {
		const text = "Two ways:\n\n- one\n\n- two\n\n```ts\na();\n\nb();\n```\n\nThe first.";
		expect(notesOf(text).map((note) => note.title)).toEqual(["Two ways", "The first"]);
	});

	it("name one whose title stands in its first line", () => {
		expect(notesOf("**Plan**\nDo it.")).toEqual([{ title: "Plan", named: true, text: "Do it.", from: 0 }]);
		expect(notesOf("**Still being writ")[0]?.named).toBe(false);
	});
});

describe("what a message is made of", () => {
	it("joins thoughts beside each other, and leaves out those the provider keeps to itself", () => {
		const blocks = blocksOf(
			message(
				thinking("one"),
				thinking("two"),
				{ type: "text", text: "So." },
				thinking(""),
				{
					type: "toolCall",
					id: "1",
				},
				thinking("three"),
			),
		);
		expect(blocks).toEqual([
			{ kind: "thought", text: "one\n\ntwo", run: 0 },
			{ kind: "say", text: "So." },
			{ kind: "call" },
			{ kind: "thought", text: "three", run: 1 },
		]);
	});
});

describe("how long thoughts took", () => {
	it("is known for each note, from when its first words came, and stops as something else follows", () => {
		let now = 1000;
		const clock = new ThoughtClock(() => now);
		clock.written(message(thinking("")));
		now = 3000;
		clock.written(message(thinking("First note.")));
		now = 5000;
		clock.written(message(thinking("First note.\n\nSecond")));
		now = 6000;
		const whole = "First note.\n\nSecond note.";
		clock.written(message(thinking(whole)));
		expect(clock.timeOf(7, 0, whole)).toEqual({ total: 5000, notes: [4000, 1000] });
		clock.written(message(thinking(whole), { type: "text", text: "Done" }));
		now = 60_000;
		clock.written(message(thinking(whole), { type: "text", text: "Done." }), true);
		expect(clock.timeOf(7, 0, whole)).toEqual({ total: 5000, notes: [4000, 1000] });

		const kept = clock.take();
		expect(kept).toEqual({ 7: [[4000, 1000]] });
		expect(clock.take()).toEqual({});
		const again = new ThoughtClock();
		again.keep(kept);
		expect(again.timeOf(7, 0, whole)).toEqual({ total: 5000, notes: [4000, 1000] });
		expect(again.timeOf(8, 0, whole)).toBeUndefined();
	});

	it("reads as people write it", () => {
		expect([240, 9949, 9951, 59_499, 59_500, 754_000, 3_900_000].map(lasted)).toEqual([
			"0.2s",
			"9.9s",
			"10s",
			"59s",
			"1m 00s",
			"12m 34s",
			"1h 05m",
		]);
	});
});
