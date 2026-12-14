import { describe, expect, it } from "vitest";
import { findDevice } from "./devices.ts";
import { centerOf, findByKey, parseAndroidDump, parseAxeTree, References, snapshotOf } from "./screen.ts";

const node = (attributes: Record<string, string>, children = "") => {
	const all = {
		text: "",
		"resource-id": "",
		class: "android.view.View",
		package: "com.example.app",
		"content-desc": "",
		checkable: "false",
		checked: "false",
		clickable: "false",
		enabled: "true",
		focused: "false",
		scrollable: "false",
		"long-clickable": "false",
		password: "false",
		selected: "false",
		bounds: "[0,0][1080,2340]",
		...attributes,
	};
	const text = Object.entries(all)
		.map(([name, value]) => `${name}="${value}"`)
		.join(" ");
	return children ? `<node ${text}>${children}</node>` : `<node ${text} />`;
};

const androidScreen = (button: string) =>
	`<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${node(
		{ class: "android.widget.FrameLayout" },
		[
			node({ class: "android.widget.FrameLayout", package: "com.android.systemui", bounds: "[0,0][1080,80]" }),
			node({ class: "android.widget.TextView", text: "Hello &amp; welcome", bounds: "[40,200][1040,260]" }),
			node({
				class: "android.widget.EditText",
				text: "Ada",
				hint: "Your name",
				"resource-id": "com.example.app:id/name",
				clickable: "true",
				focused: "true",
				bounds: "[40,300][1040,400]",
			}),
			node({ class: "android.widget.Button", text: button, clickable: "true", bounds: "[40,500][1040,600]" }),
			node({
				class: "android.widget.CheckBox",
				text: "Remember",
				checkable: "true",
				checked: "true",
				bounds: "[40,700][540,760]",
			}),
			node({ class: "android.view.View", bounds: "[0,0][0,0]" }),
		].join(""),
	)}</hierarchy>`;

describe("a phone's screen", () => {
	it("reads Android's dump into elements with roles, names, values and state, without the system's windows", () => {
		const references = new References();
		const snapshot = snapshotOf(parseAndroidDump(androidScreen("Click me")), references, {
			dropApps: ["com.android.systemui"],
		});
		expect(snapshot.text).toBe(
			[
				'- text "Hello & welcome" [ref=e1]',
				'- textbox "Your name" #name [focused] [ref=e2]: Ada',
				'- button "Click me" [ref=e3]',
				'- checkbox "Remember" [checked] [ref=e4]',
			].join("\n"),
		);
		expect(centerOf(snapshot.elements.get("e3")?.element.bounds ?? { x: 0, y: 0, width: 0, height: 0 })).toEqual({
			x: 540,
			y: 550,
		});
	});

	it("keeps an element's reference across reads, and finds it again by its key", () => {
		const references = new References();
		const before = snapshotOf(parseAndroidDump(androidScreen("Click me")), references);
		const key = before.elements.get("e2")?.key as string;
		const after = snapshotOf(parseAndroidDump(androidScreen("Clicked 1")), references);
		expect(after.elements.get("e2")?.element.value).toBe("Ada");
		// The button's name changed, so it is another element to the agent.
		expect(after.text).toContain('- button "Clicked 1" [ref=e5]');
		expect(findByKey(after, key)?.id).toBe("name");
	});

	it("reads AXe's accessibility tree of an iOS screen", () => {
		const tree = JSON.stringify([
			{
				type: "Application",
				AXLabel: "PhoneApp",
				frame: { x: 0, y: 0, width: 402, height: 874 },
				enabled: true,
				children: [
					{
						type: "Group",
						frame: { x: 0, y: 0, width: 402, height: 874 },
						enabled: true,
						children: [
							{
								type: "StaticText",
								AXLabel: "Hello, phone",
								frame: { x: 30, y: 100, width: 200, height: 20 },
								enabled: true,
							},
							{
								type: "TextField",
								AXLabel: "Your name",
								AXValue: "Ada",
								AXUniqueId: "NameEntry",
								frame: { x: 30, y: 140, width: 340, height: 40 },
								enabled: true,
							},
							{
								type: "Button",
								AXLabel: "Click me",
								AXUniqueId: "CounterBtn",
								frame: { x: 30, y: 200, width: 340, height: 44 },
								enabled: false,
							},
							{
								type: "Switch",
								AXLabel: "Remember",
								AXValue: "1",
								frame: { x: 30, y: 260, width: 60, height: 30 },
								enabled: true,
							},
						],
					},
				],
			},
		]);
		const snapshot = snapshotOf(parseAxeTree(tree), new References());
		expect(snapshot.text).toBe(
			[
				'- application "PhoneApp" [ref=e1]',
				'  - text "Hello, phone" [ref=e2]',
				'  - textbox "Your name" #NameEntry [ref=e3]: Ada',
				'  - button "Click me" #CounterBtn [disabled] [ref=e4]',
				'  - switch "Remember" [checked] [ref=e5]: 1',
			].join("\n"),
		);
	});
});

describe("findDevice", () => {
	const devices = [
		{ id: "emulator-5554", name: "Pixel_9", platform: "android", kind: "emulator", state: "running" },
		{ id: "Pixel_8", name: "Pixel_8", platform: "android", kind: "emulator", state: "off" },
		{ id: "A-1", name: "iPhone 17", platform: "ios", kind: "simulator", state: "off" },
		{ id: "B-2", name: "iPhone 17", platform: "ios", kind: "simulator", state: "off" },
		{ id: "C-3", name: "iPhone 17 Pro", platform: "ios", kind: "simulator", state: "running" },
	] as const;

	it("takes an id or a name, in any case", () => {
		expect(findDevice(devices, "emulator-5554").name).toBe("Pixel_9");
		expect(findDevice(devices, "pixel_9").id).toBe("emulator-5554");
		expect(findDevice(devices, "iPhone 17 Pro").id).toBe("C-3");
	});

	it("says when a name is several devices', or none's", () => {
		expect(() => findDevice(devices, "iPhone 17")).toThrow(
			"Several devices are named iPhone 17; name one by its id: A-1, B-2",
		);
		expect(() => findDevice(devices, "Galaxy")).toThrow("No device is named Galaxy; ui devices lists them");
	});
});
