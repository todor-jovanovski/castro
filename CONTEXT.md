# Castro

Castro is an agent harness and its workflow for all coding work, at home in the terminal.
It runs pi unforked, and adds what pi leaves out: memory, tasks, handoffs, review, accounts and an overview of every open session.

## Language

### Core

**Castro**:
The agent harness and its workflow: pi, with everything Castro adds to it.
_Avoid_: the IDE, the app

**Casterm**:
The terminal app made for Castro, in a repository of its own, which also runs any other agent.
Castro runs in any terminal, and has in Casterm what takes an editor or panes.
_Avoid_: the terminal (on its own), the IDE

**ACP mode**:
Castro run by an ACP client with `castro acp`, which draws the conversation itself; Castro's views that ACP cannot carry stay in its terminal interface.
_Avoid_: headless mode, server mode

**Project**:
One codebase, identified by its repository, which may be checked out as several workspaces.
_Avoid_: repo, codebase

**Workspace**:
One checkout of a project, either its main checkout or one of its worktrees, shown as one session in Casterm.
A folder outside git is a workspace, and a project, of its own.
_Avoid_: project (when meaning the checkout), folder

**Agent harness**:
The program that runs an agent: it calls the model, runs the agent's tools and records its session.
Castro has exactly one agent harness, pi.
_Avoid_: agent CLI, coding agent (when meaning the program)

**Installed version**:
One version of Castro kept on your Mac beside the others, with the pi, Node, ripgrep and fd it was tested with; one is current, and `castro rollback` returns to the one before it.
_Avoid_: installation, build (on its own)

**Release**:
A version of Castro that CI built from a tag of its repository, tested on a clean Mac and published, which `castro update` installs.
_Avoid_: build (on its own), local build

**Local build**:
A version of Castro built on your Mac from a checkout of its repository, installed with `castro update --from`, as when trying a change during development.
_Avoid_: dev build, release

**Update**:
Moving your Mac to a newer release of Castro, with `castro update`.
_Avoid_: upgrade

**Self-install**:
The last step of an update: the installed version, once it has found the release and checked its provenance, runs the release's own installer on the release's own Node, so a release's files are only ever read by the code that came with them.
A local build installed with `castro update --from` installs itself the same way.
_Avoid_: handoff (a session's), handover

**Upgrade**:
Moving something Castro pins, such as pi or Node, to a newer version in Castro's repository, which reaches you with the next release.
_Avoid_: update, bump

**Setup**:
The configuration you already have in another agent harness, such as pi or Claude Code, for yourself or for one project: settings, packages, skills, prompt templates, MCP servers, logins and sessions.
Castro starts without it and brings over only what you choose to import.
_Avoid_: config, profile, environment

**Session**:
One continuous conversation with the agent harness, recorded as it happens.
_Avoid_: conversation, chat, thread, Casterm session (a checkout's tabs and panes there, a different thing)

**Turn**:
The agent working, from when it starts until it stops and waits, whether one of your messages started it or something else, such as a background command's end.
Castro takes a checkpoint at each end of it.
_Avoid_: pi's turn (one request to the model)

**Task**:
One piece of work with a goal and an end, such as a ticket, a feature, a bugfix or an investigation.
A task belongs to a project and carries its task state across any number of sessions.
Tasks are optional: research, planning and grilling sessions often have none.
_Avoid_: feature (as the unit of work), ticket, job

**Idea**:
Something you might do in a project, written down as it came to you and not yet shaped into a task; taking one up starts a task from it.
Ideas are private, shared by all of a project's workspaces, and only you delete them; a general idea belongs to no project, until a task in one takes it up.
_Avoid_: note, idle task, backlog item

**New session**:
A session that does not continue another one.
It starts with a briefing.
_Avoid_: fresh session (used loosely for continued sessions too)

**Continued session**:
A session that carries on from another through a handoff.
It keeps that session's task and starts from the handoff instead of a briefing.

**Briefing**:
The short context a new session starts with: the project's open tasks and what its last few sessions did, one line each.
_Avoid_: digest, recap, summary

**Session line**:
One line on what a session did, which the agent keeps current as it works and later briefings show; Castro builds one from the session's title and what it did when the agent wrote none.
_Avoid_: summary, session description

**Handoff**:
The note a session leaves for the continued session that carries on its work.
A session hands off on its own when its context grows past the handoff threshold, when its prompt cache is about to expire while you are away, or when an account switch happens with a large context, and on request.
_Avoid_: compaction, summary, task state (a handoff is written from the task state, not the same thing)

**Frozen session**:
A session kept whole and ready while you are away: it never hands off on its own, and the provider's prompt cache is kept warm.
_Avoid_: paused session, pinned session

**Compaction**:
pi's in-place summarizing of older messages within one session.
In Castro it is only a safety net for a run that overflows before its turn ends.
_Avoid_: handoff

**Open session**:
A session an agent has open right now, in any terminal, which publishes its state for the orchestrator: working, waiting for you, idle or failed.
_Avoid_: live session, running session, active session

**Orchestrator**:
Castro's overview of every open session, in every workspace, with each one's state, and of the open tasks no session works on, from which you go to a session, stop it or send it a message, or start an agent on a task: `castro sessions`, and `/sessions` in the agent.
_Avoid_: dashboard (the usage dashboard is another thing), session list

### Providers

**Provider**:
A service that serves models, such as Anthropic, OpenAI or GitHub Copilot.
_Avoid_: vendor, API

**Account**:
One login or API key at one provider, such as your personal Claude subscription or a work API key.
_Avoid_: profile, credential, subscription (a subscription is one kind of account)

**Account list**:
The accounts a project, or a folder of projects, may use, in order of preference.
_Avoid_: allowlist, pool

**Default account list**:
The account list of every folder that has none of its own, which starts with the accounts you had before lists existed.

**Limit window**:
A provider's allowance for an account over a period, such as Claude's 5-hour and weekly limits, which resets at a known time.
_Avoid_: quota, rate limit

**Limit prompt**:
The `/model` picker Castro opens when the session's account hits a limit, headed by what ran out and when it resets, whose pick carries the work on with another model or account.
_Avoid_: fallback, auto-switch

### Agents

**Subagent**:
An agent started by another agent; always either a scout or a helper.

**Scout**:
A hidden, read-only subagent that answers one question for another agent with a short answer.
_Avoid_: explorer, subagent (on its own)

**Helper**:
A full Castro agent that another agent starts to do a piece of work, in a pane of its own.
_Avoid_: worker, child agent, subagent (on its own)

**Result note**:
What a helper leaves for the agent that started it when it finishes.
_Avoid_: handoff, report

### Memory

**Short-term memory**:
What the agent is working with right now: the session's context plus the active task state.

**Long-term memory**:
Everything that outlives the work at hand: preferences, project knowledge, lessons and session history.

**Preferences**:
How you like agents to work, whatever the project.
_Avoid_: rules, global memory, user memory

**Project knowledge**:
What is true about a project for anyone working on it: conventions, architecture, vocabulary and decisions.
_Avoid_: docs (on its own), project memory

**Lesson**:
A short tip that keeps agents from repeating a mistake or getting stuck, which no fix or doc removes.
A lesson is general, for every project, or a project's own, for what its docs cannot hold; lessons are private, and kept only once you approve them.
_Avoid_: note, learning, memory (on its own)

**Proposal**:
A lesson or preference the agent proposed, waiting for your review, which you accept, edit or reject; it never interrupts the agent's work.
_Avoid_: suggestion, draft

**Task state**:
The working record of one task: its goal, plan, what is done and what is left, open questions and key files.
_Avoid_: handoff, scratchpad, progress notes

**Session history**:
The recorded sessions of the past, searched only when asked.
_Avoid_: transcripts, logs, chat history

### Editing

**Editor**:
Casterm's editor, whose language servers and unsaved text live in Casterm, beside the agent.
_Avoid_: IDE

**Checkpoint**:
A snapshot of a workspace's files that Castro takes at the start and end of every turn, so any turn, session or task can be reviewed and undone.
_Avoid_: commit, stash, backup

**Ask before editing**:
A switch of each session that makes every edit of the agent a proposed edit.
_Avoid_: plan mode, approval mode

**Proposed edit**:
An edit or write of the agent's while ask before editing is on, waiting for you to accept, adjust or reject it; the agent waits for your answer.
_Avoid_: proposal (a lesson or preference waiting for review), suggestion

**Location line**:
The one line added to a message you send, saying where you are in the editor: the file and line, the selection and the error count.
It is left out while the session is unfocused.
_Avoid_: editor context, cursor info

**Unfocused**:
A session's state in which the messages you send carry no location line, for prompts unrelated to the editor; one key in the agent toggles it, and each session keeps its own.
_Avoid_: detached, editor off

### Running

**Background command**:
A command the agent runs on while its session goes on, started in the background or moved there from the foreground by you; a child of the agent, which stops as it quits, whose end reaches the agent as a message.
_Avoid_: background task, job, run

### Terminal UI

**Look**:
How Castro's terminal UI is drawn, named Lamplight: one light, which is where you should look, in the terminal's own colors.
_Avoid_: theme (pi's themes are another), skin

**Landing**:
A session's first page, before anything is said in it, with the word Castro, the project's open tasks and its latest sessions.
_Avoid_: header, splash, welcome screen

**Page**:
The conversation as the terminal UI shows it, which scrolls above the message box.
_Avoid_: transcript (what pi keeps in the session file), chat

**Step**:
One call of a tool as the page shows it: what the agent did, to what and what came of it, in a line or two.
_Avoid_: tool row, tool block

**Note**:
A paragraph of a thought, with the title the model gave it, whose time the page shows once the thought is opened.
_Avoid_: thinking block, summary

**Message box**:
The frame you write into, with what the agent does, the task, the keys and the model at its edges.
_Avoid_: editor (that is Casterm's), prompt, input

**Foot**:
The line below the message box that says where you are and what needs you elsewhere.
_Avoid_: footer, status line

**Form**:
What takes the message box's place to ask you something: the agent's questions, or a proposed edit.
_Avoid_: dialog (pi's own), popup

**Sheet**:
A list of Castro's, such as `/task` or `/sessions`, which opens over the message box and asks nothing of you.
_Avoid_: overlay, popup, panel

**Mark**:
A sign drawn beside words, such as a step's dot or a change's line number, which a selection leaves out.
_Avoid_: icon, bullet
