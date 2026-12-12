import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { sourceMapping } from "./web-root.ts";

let checkout: string | undefined;

/** A checkout outside git with these files. */
function checkoutWith(files: Record<string, unknown>): string {
	checkout = realpathSync(mkdtempSync(join(tmpdir(), "castro-web-root-")));
	for (const [path, content] of Object.entries(files)) {
		mkdirSync(dirname(join(checkout, path)), { recursive: true });
		writeFileSync(join(checkout, path), typeof content === "string" ? content : JSON.stringify(content));
	}
	return checkout;
}

afterEach(() => {
	if (checkout) rmSync(checkout, { recursive: true, force: true });
	checkout = undefined;
});

describe("where the browser's scripts map to", () => {
	test("is the folder of the package that uses a front end's dev server", async () => {
		const root = checkoutWith({
			"package.json": { devDependencies: { typescript: "5" } },
			"api/package.json": { dependencies: { express: "5" } },
			"web/package.json": { devDependencies: { vite: "7" } },
			"web/node_modules/other/package.json": { dependencies: { next: "15" } },
		});
		const mapping = await sourceMapping(root);
		expect(mapping.webRoot).toBe(join(root, "web"));
		expect(mapping.others).toEqual([]);
		expect(mapping.sourceMapPathOverrides["webpack://?:*/*"]).toBe(`${join(root, "web")}/*`);
	});

	test("is the checkout where it has no front end, and the folder the agent names", async () => {
		const root = checkoutWith({ "package.json": { dependencies: { express: "5" } }, "client/index.html": "" });
		expect((await sourceMapping(root)).webRoot).toBe(root);
		expect((await sourceMapping(root, "client")).webRoot).toBe(join(root, "client"));
		await expect(sourceMapping(root, "missing")).rejects.toThrow("There is no folder missing");
	});

	test("names the other front ends, and maps Turbopack's project to the folder of the nearest lockfile", async () => {
		const root = checkoutWith({
			"package-lock.json": "{}",
			"admin/package.json": { dependencies: { next: "16" } },
			"shop/package.json": { dependencies: { "@angular/build": "21" } },
			"shop/package-lock.json": "{}",
		});
		const mapping = await sourceMapping(root);
		expect(mapping.webRoot).toBe(join(root, "admin"));
		expect(mapping.others).toEqual([join(root, "shop")]);
		expect(mapping.sourceMapPathOverrides["turbopack://[project]/*"]).toBe(`${root}/*`);
		const shop = await sourceMapping(root, "shop");
		expect(shop.sourceMapPathOverrides["turbopack://[project]/*"]).toBe(`${join(root, "shop")}/*`);
		expect(shop.others).toEqual([join(root, "admin")]);
	});
});
