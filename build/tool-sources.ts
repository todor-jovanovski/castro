// Where npm run lock-tools finds each tool Castro configures, and what it provides (ADR-0018).
// Versions are not chosen here: lock-tools takes each tool's newest release and pins it, and for a Mac its newest
// release lacks a build for, the newest release that has one.
import type { ArchiveFile, ToolCommand } from "../src/editor/tools/lockfile.ts";
import type { Platform } from "../src/setup/runtimes.ts";

/**
 * A tool published as GitHub release assets, whose names and roots may hold the release's tag as {tag}; a Mac whose asset
 * the newest release lacks takes it from the newest release that has it.
 */
interface GitHubSource {
	kind: "github";
	repository: string;
	/** The release to lock, where Castro needs one other than the newest, by its tag. */
	release?: string;
	assets: Record<Platform, Omit<ArchiveFile, "url" | "sha256"> & { name: string }>;
	commands: Record<string, ToolCommand>;
	/** A folder of Castro's package whose files go over the tool's as it installs. */
	overlay?: string;
}

/** A .NET tool published on NuGet as one package per runtime, whose files sit in one folder of it. */
interface NuGetSource {
	kind: "nuget";
	id: string;
	/** The package for each platform, and the folder inside it holding the tool. */
	packages: Record<Platform, { id: string; root: string }>;
	commands: Record<string, ToolCommand>;
}

interface NpmSource {
	kind: "npm";
	package: string;
	commands: Record<string, ToolCommand>;
}

/**
 * A pure Python package published on PyPI, whose wheel, one for every Mac and every Python, unpacks into the folder Python
 * imports it from.
 */
interface PyPISource {
	kind: "pypi";
	package: string;
	commands: Record<string, ToolCommand>;
}

/** A Go program that publishes no builds, built with your go from its module, whose newest version Go's proxy names. */
interface GoSource {
	kind: "go";
	module: string;
	package: string;
	commands: Record<string, ToolCommand>;
}

/** Chrome for Testing, whose newest Stable release Google's JSON API names, with a zip archive for each Mac. */
interface ChromeForTestingSource {
	kind: "chrome-for-testing";
	/** The folder inside each Mac's archive holding the app. */
	roots: Record<Platform, string>;
	commands: Record<string, ToolCommand>;
}

export type ToolSource = GitHubSource | NuGetSource | NpmSource | PyPISource | GoSource | ChromeForTestingSource;

export const TOOL_SOURCES: Record<string, ToolSource> = {
	"roslyn-language-server": {
		kind: "nuget",
		id: "roslyn-language-server",
		packages: {
			"darwin-arm64": { id: "roslyn-language-server.osx-arm64", root: "tools/net10.0/osx-arm64" },
			"darwin-x64": { id: "roslyn-language-server.osx-x64", root: "tools/net10.0/osx-x64" },
		},
		commands: { "roslyn-language-server": { path: "roslyn-language-server" } },
	},
	vtsls: {
		kind: "npm",
		package: "@vtsls/language-server",
		commands: { vtsls: { path: "node_modules/@vtsls/language-server/bin/vtsls.js", runtime: "node" } },
	},
	basedpyright: {
		kind: "npm",
		package: "basedpyright",
		commands: {
			basedpyright: { path: "node_modules/basedpyright/index.js", runtime: "node" },
			"basedpyright-langserver": { path: "node_modules/basedpyright/langserver.index.js", runtime: "node" },
		},
	},
	ruff: {
		kind: "github",
		repository: "astral-sh/ruff",
		assets: {
			"darwin-arm64": { name: "ruff-aarch64-apple-darwin.tar.gz", format: "tar.gz", root: "ruff-aarch64-apple-darwin" },
			"darwin-x64": { name: "ruff-x86_64-apple-darwin.tar.gz", format: "tar.gz", root: "ruff-x86_64-apple-darwin" },
		},
		commands: { ruff: { path: "ruff" } },
	},
	// The editor's file and text searches, snacks.nvim's files and grep (nvim/lua/castro/search.lua).
	ripgrep: {
		kind: "github",
		repository: "BurntSushi/ripgrep",
		assets: {
			"darwin-arm64": {
				name: "ripgrep-{tag}-aarch64-apple-darwin.tar.gz",
				format: "tar.gz",
				root: "ripgrep-{tag}-aarch64-apple-darwin",
			},
			"darwin-x64": {
				name: "ripgrep-{tag}-x86_64-apple-darwin.tar.gz",
				format: "tar.gz",
				root: "ripgrep-{tag}-x86_64-apple-darwin",
			},
		},
		commands: { rg: { path: "rg" } },
	},
	fd: {
		kind: "github",
		repository: "sharkdp/fd",
		assets: {
			"darwin-arm64": {
				name: "fd-{tag}-aarch64-apple-darwin.tar.gz",
				format: "tar.gz",
				root: "fd-{tag}-aarch64-apple-darwin",
			},
			"darwin-x64": {
				name: "fd-{tag}-x86_64-apple-darwin.tar.gz",
				format: "tar.gz",
				root: "fd-{tag}-x86_64-apple-darwin",
			},
		},
		commands: { fd: { path: "fd" } },
	},
	// The debug adapters of nvim/lua/castro/debug.lua: netcoredbg for .NET, and js-debug for Node and browsers.
	// netcoredbg's own Apple silicon build came with 3.2, which dropped the Intel one, so Intel Macs take 3.1's.
	netcoredbg: {
		kind: "github",
		repository: "Samsung/netcoredbg",
		assets: {
			"darwin-arm64": { name: "netcoredbg-osx-arm64.zip", format: "zip", root: "netcoredbg" },
			"darwin-x64": { name: "netcoredbg-osx-amd64.tar.gz", format: "tar.gz", root: "netcoredbg" },
		},
		commands: { netcoredbg: { path: "netcoredbg" } },
	},
	"js-debug": {
		kind: "github",
		repository: "microsoft/vscode-js-debug",
		assets: {
			"darwin-arm64": { name: "js-debug-dap-{tag}.tar.gz", format: "tar.gz", root: "js-debug" },
			"darwin-x64": { name: "js-debug-dap-{tag}.tar.gz", format: "tar.gz", root: "js-debug" },
		},
		commands: { "js-debug": { path: "src/dapDebugServer.js", runtime: "node" } },
	},
	// The debugger of MAUI apps on Mono (nvim/lua/castro/debug.lua): .NET Meteor's, from 6.2.8, its last release for Mono,
	// which apps on .NET 10 run on, with Castro's build of two of its assemblies over it (build/meteor-debugger.ts).
	meteor: {
		kind: "github",
		repository: "JaneySprings/DotNet.Meteor",
		release: "6.2.8",
		assets: {
			"darwin-arm64": {
				name: "DotNet.Meteor.v{tag}_darwin-arm64.vsix",
				format: "zip",
				root: "extension/extension/bin/Debugger",
			},
			"darwin-x64": {
				name: "DotNet.Meteor.v{tag}_darwin-x64.vsix",
				format: "zip",
				root: "extension/extension/bin/Debugger",
			},
		},
		commands: { "meteor-debugger": { path: "DotNet.Meteor.Debugger.dll", runtime: "dotnet" } },
		overlay: "debugger/meteor",
	},
	// The debugger of Python (nvim/lua/castro/debug.lua), which the Python processes it debugs import from its folder, as
	// Castro's hook in them asks (debugger/python/sitecustomize.py), and which runs its adapter on the project's Python.
	debugpy: { kind: "pypi", package: "debugpy", commands: {} },
	// The debugger of Go, which publishes no builds, so your go builds it.
	delve: {
		kind: "go",
		module: "github.com/go-delve/delve",
		package: "github.com/go-delve/delve/cmd/dlv",
		commands: { dlv: { path: "dlv" } },
	},
	// The debugger of Rust, C, C++ and the other languages LLDB knows, on the LLDB it brings and macOS's debugserver.
	codelldb: {
		kind: "github",
		repository: "vadimcn/codelldb",
		assets: {
			"darwin-arm64": { name: "codelldb-darwin-arm64.vsix", format: "zip", root: "extension" },
			"darwin-x64": { name: "codelldb-darwin-x64.vsix", format: "zip", root: "extension" },
		},
		commands: { codelldb: { path: "adapter/codelldb" } },
	},
	// The phone part of the ui tool on iOS simulators and iPhones (src/phone/ios.ts). It is GPL-3.0, so Castro runs it as
	// a program of its own and carries none of its code.
	axe: {
		kind: "github",
		repository: "cameroncooke/AXe",
		assets: {
			"darwin-arm64": { name: "AXe-macOS-{tag}-universal.tar.gz", format: "tar.gz", root: "." },
			"darwin-x64": { name: "AXe-macOS-{tag}-universal.tar.gz", format: "tar.gz", root: "." },
		},
		commands: { axe: { path: "axe" } },
	},
	// The project's browser, where no Chrome is installed (src/browser/chrome.ts).
	"chrome-for-testing": {
		kind: "chrome-for-testing",
		roots: { "darwin-arm64": "chrome-mac-arm64", "darwin-x64": "chrome-mac-x64" },
		commands: { chrome: { path: "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" } },
	},
	"tree-sitter-cli": {
		kind: "github",
		repository: "tree-sitter/tree-sitter",
		assets: {
			"darwin-arm64": { name: "tree-sitter-macos-arm64.gz", format: "gz", root: "tree-sitter" },
			"darwin-x64": { name: "tree-sitter-macos-x64.gz", format: "gz", root: "tree-sitter" },
		},
		commands: { "tree-sitter": { path: "tree-sitter" } },
	},
};

/** Files plugins would download for themselves, which Castro pins and places instead. */
export const PLUGIN_FILE_SOURCES = {
	"blink.cmp": {
		repository: "saghen/blink.cmp",
		path: "target/release/libblink_cmp_fuzzy.dylib",
		assets: { "darwin-arm64": "aarch64-apple-darwin.dylib", "darwin-x64": "x86_64-apple-darwin.dylib" },
	},
} satisfies Record<string, { repository: string; path: string; assets: Record<Platform, string> }>;
