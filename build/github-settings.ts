// node build/github-settings.ts [--apply]: the GitHub settings Castro's public repository needs (ADR-0021), as code, so
// they are recorded here and applied the same way again. Without --apply it prints what it would set. Needs gh, signed
// in as the repository's owner.
//   - main: CI must pass on a branch up to date with it before a pull request merges, and it is never force-pushed or
//     deleted; you, the admin, push to it directly.
//   - release tags (v*): only you create, move or delete them, so no workflow or other account can cut a release.
//   - pull requests: auto-merge, which the upgrade job and Dependabot use, merge commits only, which keep each branch's
//     commits and take the pull request's title and description, merged branches deleted.
//   - Actions: workflows' tokens read unless a job asks for more, and open no pull requests, since Castro's GitHub App
//     opens the upgrade job's; only GitHub's own actions and the two others the workflows name may run, pinned to a full
//     commit; workflows of pull requests from anyone outside the repository wait for your approval.
//   - the `upgrade` environment, which holds the App's client ID and key and which only workflows on main can read;
//     the App and its key are yours to create and store (build/README.md, "Castro's GitHub App").
//   - security: private vulnerability reporting (SECURITY.md), Dependabot alerts and security updates, secret scanning
//     with push protection, CodeQL's default setup, and immutable releases, whose files cannot change once published.
import { spawnSync } from "node:child_process";

const REPOSITORY = "todor-jovanovski/castro";
/** GitHub's id of the GitHub Actions app, whose check runs the rules require. */
const GITHUB_ACTIONS_APP = 15368;
/** GitHub's id of the repository's admin role, which may bypass the rules. */
const ADMIN_ROLE = 5;
/** The jobs of .github/workflows/ci.yml, by their names; CI and the rule on main change together (ADR-0029). */
const REQUIRED_CHECKS = ["lint", "test package", "test pi"];
/** The languages CodeQL reads. GitHub adds new ones itself, but one whose last file is gone fails until it is left out. */
const CODEQL_LANGUAGES = ["actions", "javascript-typescript"];

const apply = process.argv.includes("--apply");

interface Call {
	method: "PATCH" | "PUT" | "POST";
	path: string;
	body?: unknown;
	what: string;
}

const calls: Call[] = [
	{
		method: "PATCH",
		path: `repos/${REPOSITORY}`,
		what: "pull requests, features and description",
		body: {
			description:
				"A coding agent for the terminal, built on pi, with tasks, handoffs, lessons, checkpoints and review around it",
			homepage: `https://github.com/${REPOSITORY}#readme`,
			has_wiki: false,
			has_projects: false,
			has_discussions: false,
			allow_auto_merge: true,
			allow_squash_merge: false,
			allow_merge_commit: true,
			allow_rebase_merge: false,
			merge_commit_title: "PR_TITLE",
			merge_commit_message: "PR_BODY",
			delete_branch_on_merge: true,
			allow_update_branch: true,
			security_and_analysis: {
				secret_scanning: { status: "enabled" },
				secret_scanning_push_protection: { status: "enabled" },
			},
		},
	},
	{
		method: "PUT",
		path: `repos/${REPOSITORY}/topics`,
		what: "topics",
		body: { names: ["terminal", "coding-agent", "pi", "macos"] },
	},
	{
		method: "PUT",
		path: `repos/${REPOSITORY}/private-vulnerability-reporting`,
		what: "private vulnerability reporting",
	},
	{ method: "PUT", path: `repos/${REPOSITORY}/vulnerability-alerts`, what: "Dependabot alerts" },
	{ method: "PUT", path: `repos/${REPOSITORY}/automated-security-fixes`, what: "Dependabot security updates" },
	{ method: "PUT", path: `repos/${REPOSITORY}/immutable-releases`, what: "immutable releases" },
	{
		method: "PUT",
		path: `repos/${REPOSITORY}/actions/permissions`,
		what: "which actions may run",
		body: { enabled: true, allowed_actions: "selected", sha_pinning_required: true },
	},
	{
		method: "PUT",
		path: `repos/${REPOSITORY}/actions/permissions/selected-actions`,
		what: "the actions besides GitHub's own",
		body: {
			github_owned_allowed: true,
			verified_allowed: false,
			patterns_allowed: ["dependabot/fetch-metadata@*", "zizmorcore/zizmor-action@*"],
		},
	},
	{
		method: "PUT",
		path: `repos/${REPOSITORY}/actions/permissions/workflow`,
		what: "workflows' tokens",
		body: { default_workflow_permissions: "read", can_approve_pull_request_reviews: false },
	},
	{
		method: "PUT",
		path: `repos/${REPOSITORY}/actions/permissions/fork-pr-contributor-approval`,
		what: "approving the workflows of pull requests from outside contributors",
		body: { approval_policy: "all_external_contributors" },
	},
	{
		method: "PUT",
		path: `repos/${REPOSITORY}/environments/upgrade`,
		what: "the upgrade environment, for workflows on chosen branches only",
		body: { deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } },
	},
	{
		method: "PATCH",
		path: `repos/${REPOSITORY}/code-scanning/default-setup`,
		what: "CodeQL",
		body: { state: "configured", query_suite: "default", languages: CODEQL_LANGUAGES },
	},
];

const rulesets = [
	{
		name: "main",
		target: "branch",
		enforcement: "active",
		conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
		bypass_actors: [{ actor_id: ADMIN_ROLE, actor_type: "RepositoryRole", bypass_mode: "always" }],
		rules: [
			{ type: "deletion" },
			{ type: "non_fast_forward" },
			{
				type: "required_status_checks",
				parameters: {
					strict_required_status_checks_policy: true,
					do_not_enforce_on_create: false,
					required_status_checks: REQUIRED_CHECKS.map((context) => ({
						context,
						integration_id: GITHUB_ACTIONS_APP,
					})),
				},
			},
		],
	},
	{
		name: "release tags",
		target: "tag",
		enforcement: "active",
		conditions: { ref_name: { include: ["refs/tags/v*"], exclude: [] } },
		bypass_actors: [{ actor_id: ADMIN_ROLE, actor_type: "RepositoryRole", bypass_mode: "always" }],
		rules: [{ type: "creation" }, { type: "update" }, { type: "deletion" }],
	},
];

const existing = apply ? (JSON.parse(gh("GET", `repos/${REPOSITORY}/rulesets`)) as { id: number; name: string }[]) : [];
for (const ruleset of rulesets) {
	const id = existing.find((candidate) => candidate.name === ruleset.name)?.id;
	calls.push({
		method: id === undefined ? "POST" : "PUT",
		path: id === undefined ? `repos/${REPOSITORY}/rulesets` : `repos/${REPOSITORY}/rulesets/${id}`,
		what: `the ruleset for ${ruleset.name}`,
		body: ruleset,
	});
}

// main as the one branch whose workflows may read the upgrade environment, unless it is already.
const branchPolicies = apply
	? (
			JSON.parse(
				ghOrEmpty(
					"GET",
					`repos/${REPOSITORY}/environments/upgrade/deployment-branch-policies`,
					'{"branch_policies":[]}',
				),
			) as { branch_policies: { name: string; type?: string }[] }
		).branch_policies
	: [];
if (!branchPolicies.some((policy) => policy.name === "main" && policy.type !== "tag")) {
	calls.push({
		method: "POST",
		path: `repos/${REPOSITORY}/environments/upgrade/deployment-branch-policies`,
		what: "main as the one branch whose workflows read the upgrade environment",
		body: { name: "main", type: "branch" },
	});
}

let failed = false;
for (const call of calls) {
	if (!apply) {
		console.log(
			`${call.method} ${call.path}: ${call.what}${call.body ? `\n${JSON.stringify(call.body, null, 2)}` : ""}`,
		);
		continue;
	}
	try {
		gh(call.method, call.path, call.body);
		console.log(`set ${call.what}`);
	} catch (error) {
		console.error(`could not set ${call.what}: ${(error as Error).message}`);
		failed = true;
	}
}
if (!apply) console.log("\nnode build/github-settings.ts --apply sets these.");
if (failed) process.exitCode = 1;

/** gh's answer, or what stands for none when there is nothing yet, as before the environment exists. */
function ghOrEmpty(method: string, path: string, empty: string): string {
	try {
		return gh(method, path);
	} catch {
		return empty;
	}
}

function gh(method: string, path: string, body?: unknown): string {
	const result = spawnSync(
		"gh",
		["api", "--method", method, "-H", "Accept: application/vnd.github+json", path, ...(body ? ["--input", "-"] : [])],
		{ input: body ? JSON.stringify(body) : undefined, encoding: "utf8" },
	);
	if (result.status !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || String(result.error));
	return result.stdout;
}
