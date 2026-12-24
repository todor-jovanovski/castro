import { describe, expect, it } from "vitest";
import { type Answer, Form, type Question } from "./form.ts";

const [ENTER, ESC, TAB, UP, DOWN, LEFT] = ["\r", "\x1b", "\t", "\x1b[A", "\x1b[B", "\x1b[D"];

const storage: Question = {
	name: "Storage",
	asks: "Where?",
	options: [{ label: "Memory" }, { label: "Redis", recommended: true }],
};
const answer: Question = {
	name: "Answer",
	asks: "What?",
	several: true,
	options: [{ label: "429" }, { label: "Retry-After" }],
};

function form(...questions: Question[]) {
	const sent: (Answer[] | undefined)[] = [];
	const each = new Form(questions, (answers) => sent.push(answers));
	const press = (...keys: string[]) => {
		for (const key of keys) each.key(key);
	};
	const type = (text: string) => press(...text);
	return { form: each, sent, press, type };
}

describe("the agent's questions", () => {
	it("begins on the answer it recommends, which Enter sends, and a digit sends any", () => {
		const one = form(storage);
		one.press(ENTER);
		expect(one.sent).toEqual([[{ name: "Storage", asks: "Where?", picked: ["Redis"], notes: [] }]]);
		const other = form(storage);
		other.press("1");
		expect(other.sent[0]?.[0]?.picked).toEqual(["Memory"]);
	});

	it("takes your own words from the first letter on, or pasted, in place of what you picked", () => {
		const { type, press, sent } = form(storage);
		type("In a file");
		press(ENTER);
		expect(sent[0]?.[0]).toMatchObject({ picked: [], own: "In a file" });
		const pasted = form(storage);
		pasted.press("\x1b[200~s3://bucket\x1b[201~", ENTER);
		expect(pasted.sent[0]?.[0]?.own).toBe("s3://bucket");
	});

	it("adds a note to the answer you are on, which goes with it only if you pick that", () => {
		const { type, press, sent, form: each } = form(storage);
		press(TAB);
		type("one is fine");
		press(ENTER);
		expect(each.note(1)).toBe("one is fine");
		press(UP, ENTER);
		expect(sent[0]?.[0]).toMatchObject({ picked: ["Memory"], notes: [] });
		const noted = form(storage);
		noted.press(TAB);
		noted.type("yes");
		noted.press(ENTER, ENTER);
		expect(noted.sent[0]?.[0]?.notes).toEqual([{ on: "Redis", says: "yes" }]);
	});

	it("ticks several with space or their digits, beside your own words", () => {
		const { press, type, sent } = form(answer);
		press(" ", "2");
		type("a body too");
		press(ENTER);
		expect(sent[0]?.[0]).toMatchObject({ picked: ["429", "Retry-After"], own: "a body too" });
	});

	it("shows several questions' answers before they are sent, and lets you change one", () => {
		const { form: each, press, sent } = form(storage, answer);
		press("1");
		expect(each.at).toBe(1);
		press(DOWN, " ", ENTER);
		expect(each.reviewing).toBe(true);
		expect(sent).toEqual([]);
		press("2");
		expect(each.at).toBe(0);
		press("2");
		press(LEFT);
		expect(each.at).toBe(0);
		press(ENTER, ENTER, ENTER);
		expect(sent[0]?.map((each) => each.picked)).toEqual([["Redis"], ["Retry-After"]]);
	});

	it("goes back on Esc, first out of what you write, and leaves the form from its first question", () => {
		const { form: each, press, type, sent } = form(storage, answer);
		press("1");
		type("x");
		press(ESC);
		expect(each.writing).toBeUndefined();
		expect(each.at).toBe(1);
		press(ESC);
		expect(each.at).toBe(0);
		press(ESC);
		expect(sent).toEqual([undefined]);
	});
});
