import { describe, expect, test } from "vitest";
import { snapshotChange } from "./snapshot.ts";

const page = `- generic [active] [ref=e1]:
  - heading "Orders" [level=1] [ref=e2]
  - generic [ref=e3]:
    - text: Customer
    - textbox "Customer" [ref=e4]
  - combobox [ref=e5]:
    - option "Small" [selected]
    - option "Large"
  - button "Add order" [ref=e6]
  - list [ref=e9]:
    - listitem [ref=e10]: First order
  - contentinfo [ref=e20]:
    - text: 1 order`;

describe("what changed on a page", () => {
	test("is nothing when only the focus moved", () => {
		expect(snapshotChange(page, page.replace(" [active]", "").replace(`[ref=e6]`, `[active] [ref=e6]`))).toBe(
			undefined,
		);
	});

	test("shows a new element with the elements holding it, and leaves out the rest", () => {
		const after = page
			.replace(
				"    - listitem [ref=e10]: First order",
				"    - listitem [ref=e10]: First order\n    - listitem [ref=e11]: Second order",
			)
			.replace("- text: 1 order", "- text: 2 orders");
		const change = snapshotChange(page, after);
		expect(change).toEqual({
			text: [
				"  - generic [active] [ref=e1]:",
				"  …",
				"    - list [ref=e9]:",
				"  …",
				"+     - listitem [ref=e11]: Second order",
				"+   - contentinfo [ref=e20]:",
				"+     - text: 2 orders",
			].join("\n"),
			changed: 3,
			gone: [],
		});
	});

	test("marks an element whose own text or options changed, rather than calling them gone", () => {
		const after = page
			.replace('- option "Small" [selected]', '- option "Small"')
			.replace('- option "Large"', '- option "Large" [selected]');
		const change = snapshotChange(page, after);
		expect(change).toMatchObject({ gone: [] });
		expect(change !== undefined && change !== "most" && change.text).toBe(
			[
				"  - generic [active] [ref=e1]:",
				"  …",
				"+   - combobox [ref=e5]:",
				'+     - option "Small"',
				'+     - option "Large" [selected]',
				"  …",
			].join("\n"),
		);
	});

	test("names the outermost element of what went", () => {
		const after = page.replace("  - list [ref=e9]:\n    - listitem [ref=e10]: First order\n", "");
		expect(snapshotChange(page, after)).toEqual({ text: "", changed: 0, gone: ["  - list [ref=e9]:"] });
	});

	test("is most of the page when most of it is new", () => {
		expect(snapshotChange(page, '- generic [ref=e30]:\n  - heading "Sign in" [level=1] [ref=e31]')).toBe("most");
	});
});
