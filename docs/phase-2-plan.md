# Phase 2 plan

Status: every decision below is made, and all four steps are built; step 4 came right after step 3, at your request, rather than after a stretch of daily use.
Phase 2 is done once a full day of work runs through automatic handoffs without pointing an agent at anything.

Phase 2 is "continuity" in [SPEC.md](SPEC.md#phase-2-continuity), done when a full day of work runs through automatic handoffs without pointing an agent at anything.
Terms are those of [CONTEXT.md](../CONTEXT.md).

## Steps

Each step is implemented whole, released, and used daily before the next, as [AGENTS.md](../AGENTS.md) describes.
The idle handoff, a step of its own until frozen sessions moved to Phase 5, is part of step 2.
Tasks come first, since handoffs and compaction are written from the task state, and a session started on a task's branch already starts where its work stands.

1. Tasks: each project's folder, tasks and the rules that bind a session to one, the task state the agent keeps current, `/task`, the current task in the footer, on the agent's row in herdr and in the orchestrator, ideas, which a task can take up, and the warning when a second agent starts changing files in a checkout another is changing.
2. Starting and continuing sessions: handoffs at the threshold and on `/handoff`, and just before an idle session's prompt cache expires, continued sessions, compaction built from the task state as the safety net, and briefings for new sessions, from the session index.
3. Lessons: the agent's proposals, your approval, the index loaded with every session, and each project's private store.
4. Searching session history.

## 1. Tasks

- The agent creates a task on its own as soon as a session's work has a goal and an end, and says so in one line; you rename, finish or delete it with `/task`, and create one yourself with `/task new` or `castro --task <name>`.
  Asking first was the alternative, but a question holds the agent's run until you answer, and with several agents in herdr you are often in another pane by then.
- Each task has a short name you can type, used by `castro --task` and its folder, and a one-line goal.
- A task records its branches, the one it was created on unless that is the default branch and any other a session on it switches to, and a new session on one of them, in any worktree, takes it.
  A session's task changes only through `/task` or the agent attaching one, never by a branch switch alone.
  Only a branch switch the session made itself is recorded, since pi reports every switch in the checkout, whoever made it, and another agent's switch would otherwise draw the session's task onto another task's branch; such a switch is told to you and the agent instead.
  Matching task names to branch names was the alternative, but branches such as `fix/restart-keeps-flags` rarely match a task's name.
  Tasks need no worktree: a task's branch is checked out in the main checkout or a worktree alike, and a worktree for every task, which would keep the main checkout on `main`, is left to Phase 6 as a choice per project, since each worktree costs its own install and editor server.
- The task state holds the goal, the plan as a checklist, decisions with why, open questions and key files, which the agent writes one whole section at a time through a tool of its own, beside its other tool calls, under a cap of about 2,000 tokens; the footer shows the plan's progress.
  Decisions are added to the spec's list, since they are what sessions lose most, and what has later agents reopen settled questions.
  The agent editing the Markdown file itself was the alternative, but the file would drift out of shape, Castro could not show progress, and only the model's discipline would keep it small.
  It must neither slow the agent nor bloat its context: its tool's definition and the task state sit in the cached system prompt, at most a few percent of the handoff threshold, and its updates ride with other tool calls; the step's tests check the system prompt's growth against that budget.
- The agent finishes a task when its goal is met and says so, and finishing asks in one dialog what becomes of its idea and whether to delete its local branches and worktree, then archives it; you finish one with `/task finish`, and `/task` reopens one.
  Only you finishing tasks was the alternative, but forgotten ones would linger in every briefing; finishing when a branch merges was another, but in a project that squash-merges, git cannot tell a branch merged without asking GitHub.
  Deleting branches and worktrees, added at your request to keep the local state clean, is only offered, and ticked only when nothing would be lost; remote branches are left alone, since deleting one means pushing.
  Open tasks untouched for two weeks show as stale in the briefing.
- A session's task, with the plan's progress, shows in place of its title in the footer, as its herdr pane's title and in the orchestrator, and `/task` is an overlay of the project's open tasks with keys to switch, create, rename, finish, edit, delete and reopen.
- The orchestrator also lists the open tasks no open session works on, dimmed below each project's sessions, at your request, so it shows everything in flight while keeping its sessions as they are; leaving this for later was the alternative, as `/task` and the briefings already show each project's tasks.
- Starting an agent on a task from the orchestrator, or creating one there, asks for the path it starts in: an existing checkout of its project, or a path that does not exist, which becomes a worktree on the task's branch for a git project's task, through herdr's `worktree create`, and otherwise a new folder, created with its parents, as a new project.
  This brings Phase 6's worktrees forward only for when you choose one, and the agent installs what a new worktree needs.
  A project identified by its path carries its folder over once it gains an origin, a gap in the spec that new folders made this way would make common.
- Two agents changing files in one checkout get in each other's way, with or without tasks: one's branch switch moves the other's commits, and one's `git add -A` takes the other's changes.
  So Phase 6's warning comes forward into this step, telling you and both agents when a second agent starts changing files in a checkout another open session is changing, while the offer of a worktree stays in Phase 6; a second worktree is the way to run a second task beside the first, and tasks work there unchanged.
- Ideas, added at your request: what you might do in a project, such as a brainstorm's, written down as it came to you, kept apart from tasks, and taken up by one, as the spec's "Ideas" section describes.
  Making them tasks that have not started was the alternative, but an idea may become one task, several or none, and as tasks they would crowd every briefing and draw sessions to them by mistake.
  Sessions see only how many are open, which keeps the context small and the prompt cache valid, and the full text of one when it is used.
- An idea is editable at any time, and taking one up drafts its text into the message editor rather than sending it.
  It is open, taken up, then done, kept as a record that is never loaded, and only you mark one done or delete it; the agent may suggest either.
  Exporting ideas, and importing notes kept elsewhere, are left out until there is a need for them.
- `--general` keeps an idea in `~/.castro/ideas`, apart from any project, for a project that does not exist yet; taking it up in a session makes it that session's project's task, since you start a new project by opening its folder.
  More was weighed and left out to keep it simple: ideas added in the home folder being general by default, moving ideas between projects, and offering a brainstorm's other ideas along with the one taken up.

## 2. Starting and continuing sessions

- A handoff runs as the spec's "Context renewal" section describes: as a run ends past the threshold, the agent writes the handoff in one turn you see, Castro adds the facts it collected, and the continued session starts in the same pane and process, from the task state, the handoff and your last exchange.
  pi lets only a command start a session, so the automatic handoff runs Castro's `/handoff`, which pi runs when an extension sends it as a message.
  Asking before each automatic handoff was the alternative, but a question holds the run while you are in another pane; Esc during the handoff's turn cancels it instead.
- The agent writes the handoff as its answer in the handoff's turn, under the headings Castro's message for that turn asks for, after updating the task state.
  A tool of its own was the alternative, which the spec first had, but its definition would sit in every session's cached system prompt for a call made once a session, and adding it for that turn alone would break the prompt cache.
- The threshold defaults to 300k tokens, at your request, rather than the 100k first planned, since your work is mostly heavy tasks that 100k would hand off every few runs, each costing a turn and the new session's reading in; handoffs come only between runs, so a heavy run is never cut short, and daily use tunes the setting.
- A handoff should leave the continued session working better, from a lean context, and losing little: the task state carries the plan and the decisions, your last exchange comes over word for word, and Castro adds what it collected without a model.
  What no one wrote down, such as an exact error message or a dead end, is the risk, so the continued session can look into the session it carries on from, which step 4's search settles.
- Each session's line in later briefings is the agent's, kept current as it works beside its other tool calls, so it is there however the session ends, with a line Castro builds from the session's title and collected facts for one that never wrote its own.
  A cheap model summarizing each session after it ends was the alternative, but it costs a call per session against your limit windows and knows less than the agent did; Castro's facts alone say little, especially under a title like "Look into session X".
- The briefing holds the open tasks, at most about 8, the last 5 to 8 sessions that did something, with ids the agent can look into, and the count of open ideas; it sits in the system prompt, and shows folded atop the transcript.
- The session index is SQLite through Node's built-in `node:sqlite`, so it adds no dependency.
- It is built from pi's session files, scanning what they gained since the last scan as a new session starts, so past sessions are in the first briefings too, and step 4's search adds the words to the same scan.
  A session's facts are read from its entries by one parser, which a handoff's facts use too, so nothing lives only in a process that may crash; the agent's line goes into the index as it keeps it.
  Indexing only the sessions that run from now on was the alternative, but briefings would start empty, facts gathered in memory die with a crash, and step 4 would need the scan anyway.
- Neither the context nor memory may bloat, at your request.
  The briefing stays under about 600 tokens, with each session's line cut to one short line; the handoff the agent writes is asked to stay under about 1,500 tokens, Castro's facts are capped to the last and largest few, and each message of your last exchange comes over word for word up to about 3,000 tokens, past which its middle is cut; the prompt budget test covers the tool definitions, the task state and the briefing together.
  The scan streams each file line by line from where it last stopped, off the agent's main thread so the terminal never stalls, and the index keeps no text but each session's line and its capped facts.
- An idle session past 100k tokens, a setting, hands off just before its prompt cache expires, once pi stops keeping it warm, about 30 to 35 minutes after its last run, as the spec's "Context renewal" section describes.
  Coming back to an expired cache re-bills the whole context, a noticeable share of a 5-hour window or real money on an API key, while below about 100k the saving is small and the whole context worth more.
  No idle handoff was the alternative, but coming back to a big context would then cost the most, and leave it as big as it was.
- Frozen sessions move to Phase 5, at your request, beside what keeping them warm costs, since handoffs already keep contexts lean and coming back cheap.
  Their plan is in the spec's "Frozen sessions" section: on an Anthropic subscription, Anthropic's keepalive beta keeps the cache without patching pi, as oh-my-pi and Claude Code do, after an experiment confirms it works from Castro; elsewhere, about 90 minutes of warmth until pi lets an extension lift its 30-minute limit.

## 3. Lessons

- A lesson proposal never interrupts the run: it waits in the project's queue, the agent says so in one line, the footer counts what waits, and `/lessons` reviews each with one key to accept, e to edit and r to reject, as the spec's "Who writes memory" section describes.
  A dialog per proposal was the alternative, but it would hold the run while you are in another pane, as a question about a task would.
- `/lessons` is one overlay, built like `/idea`: its header names the project, how many proposals wait, and how many lessons the index holds in about how many of its 1,500 tokens, in gold with "merge or retire some" past the cap.
  The proposals waiting come first, the newest first, each with its title, whether it is a preference, the task that proposed it and when, then the accepted lessons, the newest first, and a pane below shows the selected one's text and why, the lessons a merge replaces, and a preference's file and diff.
  Enter accepts a proposal, e edits one in the workspace's editor, and r rejects one without asking again, so a queue is gone through quickly; e edits a lesson, x retires one, and space marks some that m merges; a shows the retired ones, from which o restores one, and q or Esc closes.
  Outside the interactive mode it prints how many proposals wait and the index, as `/task` prints the open tasks.
  y to accept was the alternative, but Enter is every other overlay's main action.
- Besides the spec's moments, the agent proposes a lesson when you correct it on something it should have known, where most gotchas show.
- The agent proposes through one `lesson` tool, beside `task` and `idea`: `propose` a lesson with its one index line as its title, its text and why, and the accepted lessons it merges or updates, which accepting retires; `read` one's full text; and `list` the accepted lessons the index leaves out past its cap and the proposals waiting, so two sessions do not propose the same; preferences go through it too.
  Its guidelines say when to propose, that only what was learned the hard way and is not documentation is a lesson, and to say so in one line; at most 20 proposals wait in a project, past which it points to `/lessons`.
  A tool of its own for preferences was the alternative, but its definition would sit in every session's cached system prompt for nothing a second action cannot do.
- Each lesson is one Markdown file in the project's `lessons` folder, as ideas are: its status, proposed, accepted or retired, whether it is a lesson or a preference, when it was added and accepted, the session and task that proposed it, and the lessons a merge replaces, then its one index line as its title, its full text, and why it was proposed.
  A proposal and the lesson it becomes are one file, so accepting changes its status and e edits it alike before and after; rejecting deletes it, and retiring keeps it as a record that never loads, restored from `/lessons`.
  Preference proposals wait in the same queue, and leave it once applied to their file or rejected.
  A separate folder for proposals was the alternative, and keeping rejected ones as a record another, but a record helps only if every session loads it.
- Only accepted lessons load, one line each, under about 1,500 tokens, past which `/lessons` asks you to merge or retire some; the full text is read through a tool when relevant.
  The index sits in the memory section, after the briefing and before the task, fixed as each session starts, continued ones too, each line its id and title, cut at about 160 characters; the prompt budget test covers it at its cap, with the lesson tool's definition, beside the rest.
  Past the cap the newest that fit load, with a line saying how many older ones do not and that the tool lists them, so the budget holds whatever you accept, nothing is lost unseen, and the agent can propose merges.
  The index grows only as you accept in `/lessons`, so it asks there, in its header, with no notice elsewhere: x retires a lesson, and space marks some that m merges into one new lesson, their texts joined and opened in the editor, retiring them.
  Refusing to accept past the cap was the alternative, but it would hold a good lesson back until you tidied up; loading those read most recently was another, but it needs tracking every read for little gain.
- The agent looks back for a lesson at each handoff and as a task finishes, and proposes one only when there is one, as its handoff prompt and lesson tool say: nothing requires a proposal, so the queue never fills with filler.
  Finishing's dialog lists the task's proposals still waiting, found by the task's id so a rename keeps them, each with its text below it while selected, to accept, reject or leave for later, which it is until you choose, so Enter never accepts what you did not; the dialog now opens after the agent finishes a task that has only proposals to ask about.
  The footer counts the project's proposals waiting, whichever session proposed them, as "✎ 2 to review /lessons" beside the sessions waiting and the commands in the background, a new one fading in as theirs do.
  Accepting by default was the alternative, but Enter would then approve lessons unread.
- What holds in every project is a preference, proposed as a diff to the `CLAUDE.md` or `AGENTS.md` it belongs in, through the same review.
  The diff is an exact edit, as the `edit` tool makes one: the file, text that occurs in it once, or none to append at its end, and what replaces it, with a one-line title and why.
  The file is one the session loaded from outside the repository, the global one in `~/.castro/agent` or one in a folder above the repository, or else the global one, created as the first is accepted; a file inside the repository is project knowledge, which the agent edits itself.
  Review shows the change as a diff with some lines around it, e edits the new text, and accepting reads the file again and writes the change at once, or, when the old text no longer occurs once, writes nothing and says the file changed, leaving the proposal for e or r.
  Appending only was the alternative, but it can neither reword a rule nor place one beside those it belongs with, and a stored diff breaks on any change to the file.
- Project knowledge is edited by the agent in the repository as part of its work, and reviewed in the pull request, where the spec had the agent only propose it.
  Your own rules have agents fix stale documentation as they find it, and the review queue is for what lives outside the repository, where no pull request reviews it.

## 4. Searching session history

- The agent's `history` tool and your `/history` and `castro history` search the project's sessions, or every project's with `--all`, as the spec's "Session history" section describes; the continued session's look into the session it carries on from, which a handoff needs for what no one wrote down, is this tool.
  `grep` over the session files was the alternative, but it is slow across months of sessions, has no ranking or snippets, and cannot tell your messages from tool output.
- It must not grow without bound: the index stores only words, skips `read`'s output and thinking, trims other output to its start and end, and keeps 12 months, about 50 to 60 MB a year at your pace, and the agent's context sees at most about 1,500 tokens a search.
  pi's session files are what grows most, 291 MB in two months, about 1.7 GB a year, so `castro doctor` reports their size, and a retention setting, off by default, deletes older ones, since deleting your history is your call.
- The words are indexed by the scan that already builds the session index, in one pass: each line read adds to its session's digest and, for a session active in the index's months, its words.
  Your 363 MB of sessions, as step 4 began, parse and index in about 1.5 seconds into a 10 MB index, so the first scan after an update still fits within the briefing's wait, and a later one reads only what the files gained.
  A second pass for the words was the alternative, to keep the first briefing quick, but measured it would save a second once.
- The index is SQLite's FTS5 in the session index's file: a contentless table, so it keeps only the words, with Porter stemming, so restart finds restarted, and a table of where each entry is in its file, from which a match's snippet is read.
  Each session file records whether its words are indexed; one whose last activity leaves the months has its words dropped, and one that comes back into them, as when you raise the setting or resume it, is read again from its start.
- What is searched, by one reader that also gives the snippets and the messages read back: your messages, without the location line; the agent's text but not its thinking; each tool call's name and short string arguments, which are its commands, paths and queries but not a file's content; the first and last 1,000 characters of each tool's output, but none of `read`'s or `history`'s own; your shell commands; and the handoff a session starts from and the end of each command in the background.
- Each word you type is quoted, so punctuation is never read as the index's syntax, a "quoted phrase" matches its words in a row, and every word must match; `/history` also matches the start of the last word as you type it.
- `history search` gives at most 10 matches, at most 3 of a session, the sessions by their latest match, with the session carried on from first and this session left out, as its own messages are in its context; each match names its entry, its kind and a snippet around the longest word searched for.
  `history read` gives a session's line, facts and handoff, or its last exchange when it did not hand off, or, with an entry, the messages around it, a third before and the rest after, naming the entries before and after from which to read on; each answer stays under about 1,500 tokens.
  The briefing's sessions and a continued session's message name the tool, so the agent knows where to look.
- `/history` searches as you type, lists the matches the latest first under their session's when, task and line, at most 5 of a session and 50 sessions, and shows the messages around the selected match in a pane below; tab switches between this project and every project, Enter resumes the session as `/resume` does, or goes to its pane when another agent has it open, rather than opening it twice, and Esc closes it.
  A list of sessions alone was the alternative, but a session is found by what was said in it, which the snippet and the pane show before you resume it.
- `castro history <words>` prints the same, at most 20 sessions and 3 matches of each, with the command that resumes each session, and says it is indexing when the first search takes a moment.

## Settings

- The settings these steps add, the handoff threshold, whether handoffs are automatic, the idle handoff's size, the history index's months and how long session files are kept, live in `~/.castro/config.toml`, Castro's first settings file, holding only what you change from the defaults, as the spec's "Storage" section describes.
  Settings per project wait until there is a need for them.
- Step 2's are `automatic`, `threshold` and `idle-threshold` in a `[handoff]` table, in kebab-case like the keymap file's `over-vim`, and step 4's are `index-months`, 12 by default, and `delete-sessions-after-months`, unset by default, in a `[history]` table beside it.
  A session file is deleted by the scan once it has been inactive for that long, with its handoff and its index rows, but never while an agent has it open; `castro doctor` says how much space the session files and the index take, and whether older files are deleted.
  Castro writes the file with only comments, naming each setting and its default, when it is missing, as `castro keys` writes the keymap file, and each session reads it as it starts.
  A key it does not know, or a value of the wrong kind, shows a warning naming it and keeps that setting's default, so a mistake never stops an agent.
