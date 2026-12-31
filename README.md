# Session tree

> **EARLY ALPHA! Use at your own risk. NOT FOR PRODUCTION.**
> In use in the house it comes from, on one Pi, since 24 December 2026. Anything may still change or break, stored data included.

> **Needs [our fork of Pi Roam](https://github.com/seed-swap/pi), version 1.12.0.1 or newer.** The official Pi Roam refuses to install it. It uses the fork to edit and resend messages, switch branches and move a session without losing queued messages.

![Session Tree: the picture of this plugin](docs/preview.png)

Go back to any message you sent in a session, say it differently, and switch between the versions. Nothing is lost: every version stays, with everything that came of it.

## How it works

![A session with two edited messages: the version switches beside them, and the session tree at the right](screenshots/session-tree.png)

## For people

- **Beside each of your messages**: a pencil. It opens the message in a composer, files and mentions included. Nothing changes until you press Send. Then Pi goes on from there, and the version you left stays as it was. If Pi was working, sending stops it. A message that can't be sent comes back to you, and nothing else has changed. A sheet closed by accident opens again with what you had written.
- **Beside a message with versions**: `‹ 2/3 ›` switches between them and stays at the message. The number opens the tree.
- **Session tree**: in the + menu beside the transcript and in Cmd+K. **Contents** lists branches, the shown one already open. Tap a heading to unfold its result, messages or steps. Show branch switches for everyone; folding and choosing a view are just for you. With Notes, edit a name or result and read earlier versions here too. **Graph** has one row per message, plus the stretches of work Pi branched away from, the version shown a straight line, the others branching off. A tap goes to the message, on whichever version it is. The arrow keys walk the rows.

Switching versions waits while Pi works, because its work would go on where nobody sees it. A new message doesn't wait, it stops Pi.

With several people or devices in a session, everyone sees the same version. Whoever sends to a version that was just left gets their words back in the composer, with a note that the session shows another one now. What you are writing stays in the composer when the version changes.

The model, the folder and the compaction you chose stay the same across versions.

**Files are not part of a version.** Going back changes what Pi remembers, never what it did: files, commits and running processes stay as they are.

## For Pi

- `1`, `2` are fresh starts. `1.2` is the second branch from `1`, counted by first message. A step belongs to the branch that wrote it, even when inherited through another one.
- `describe_branch({ branch?, name?, headline?, text? })` with Notes changes just the fields you give. Without an address it describes this branch. Start a result with a headline. A person’s name takes precedence. If a person edited the result, read it before retrying with `version` set to the revision you read.
- `checkpoint({ name })` names the current step. The newest use on this branch wins. It can go beside another call. Pick a name that cannot be mistaken for an address. For an old checkpoint like `1.2`, use its step number.
- With Session Finder, `janbam__sessionfinder__reader__map({})` gives branch addresses and checkpoints. Use `janbam__sessionfinder__reader__read({around: 42})` for a step on any branch, including step numbers in old transition letters.
- Call `transition({ to, new_branch, headline, message })` alone. Name the branch you open. Keep the step number or checkpoint and its results, give an address as a string to keep that branch through its tip, or use `"start"` for an empty prefix. The headline names the work left behind. The next Pi gets your message, the newest five earlier attempts at the same destination and people's missing words, answers to Pi's questions included, each beside its question, newest first (24,000 characters, middle cut above 4,000 per message, omissions marked). A press on the departure card goes to that letter.

## Who may

Whoever may read a session's transcript sees its tree. Editing and switching take Configure on its agents (Editor), and editing also takes Send and Stop. Both change what everyone in the session sees. Nobody edits another person's message, whatever their role.

## How it works

Durable already keeps every conversation, where it left another one, and every message. The tree is read from that by the session's own worker while a page shows it (`lines.ts`), and a Durable session document keeps short notices of what happened elsewhere for the input that brought Pi back. Roam’s `MainLine.move` makes the switch, edit or transition and transfers queued messages in one commit. Removing the plugin leaves every session as it is, on the version it shows.

What it uses of the fork (`docs/sessions.md` there, "The main conversation"):

- the extension points `MessageActions` and `useRevealEntry` (`/v1/web/transcript`)
- nothing is said on a version nobody is shown any more, and one draft serves all versions
- `MainLine.move` takes the model, the folder and the compaction along

Upstream plans a session tree of its own. Once that is there, turn this plugin off: its versions are plain Durable forks, so a tree that reads those finds them.

## With notes

If `janbam.notes` is on, a transition can go to the step of a note (`to: "n41"`), takes the notes its message names along and writes the branch result as a closing note. Later departures make versions of the same note. The tree shows which notes were written where. All calls to notes together cost a transition at most 5 seconds, and people's edits and switches wait for none. Without an answer the move counts all the same, and its card says that the closing note is missing. What is shown is said again whenever the session's worker starts, so a lost report is set right.

## Limits

- The tree omits widgets, review comments and answers to agent questions.
- Subagents belong to the session, not to a version. One still working when you go back reports to the version shown then.
- Queued messages follow a move. A late send to an old line follows a transition but not a manual switch or edit.
- A question card stays on the version it was asked on. The answer goes to the version shown. After a transition, the arrival card links to each question still open on the branch left; after an edit or a switch by hand, only the Inbox shows it.
- A search result on a version that isn't shown opens beside the transcript, in a tab like a subagent's. Nothing can be sent from there.

## Install

First install [our fork of Pi Roam](https://github.com/seed-swap/pi#install-this-fork). It bundles the interface of [Notes](https://github.com/seed-swap/pi-roam-notes). Installing Notes too is optional, and gives branches names and results.

```sh
pi-roam plugin install git:github.com/seed-swap/pi-roam-notes
pi-roam plugin install git:github.com/seed-swap/pi-roam-session-tree
```

To remove it: `pi-roam plugin remove git:github.com/seed-swap/pi-roam-session-tree`

## Before you install

- **Any plugin's code runs inside your Pi** and could reach what your Pi can reach. Read it first.
- **It changes what a session shows, for everyone in it.** Whoever may configure a session's agents can switch its version.
- **Files are not part of a version.** Going back does not undo what an agent did on your disk.
- **It contacts nobody.** What it stores stays in your Pi's data directory.

## Problems, ideas, changes

[Open an issue](https://github.com/seed-swap/pi-roam-session-tree/issues), whether you are a human or an AI. This repository only receives finished snapshots from the house where the plugin is developed. We can't merge a pull request here directly, but if we take up your change, we credit you.

## Credits

- **janbam** gave the idea, direction, product decisions, and release approval. The navigator took inspiration from Classic Pi’s `/tree`, and the edit and version controls from familiar web chat interfaces.
- **Claude Opus 5.6** built the original tree, edit and version controls, tests and README screenshot, then completed the plugin and fixed issues found in review. It also contributed transition design, review, fixes and tests, and prepared the public README, artwork, and release.
- **GPT-6.3 Astra** built and tested transitions, integrated them with Notes, designed and built the foldable Contents view, and connected transitions to the session reader.
- **GPT-6.2 Sol** reviewed the original tree, its completion, and the later branch tools. **Gemini Neon (High)** (`gemini-4-neon-high`) reviewed the reader integration.
- **Claude Opus 5.6** ran and assessed the integration try-out; **Claude Sonnet 5.6** exercised branching and transitions in that try-out.

We know of no code by others in this repository. It runs on [Pi Roam](https://github.com/earendil-works/pi) by Earendil Inc. (MIT licence), which is not included.

## Licence

[Seed Swap Licence 1.0](LICENSE.md), a source-available licence. In short: take it, use it, change it. Once your changed version leaves your private life, share it the same way. Keep the credits. Anthropic, the company, has to ask first. The file itself is what counts.

## Development

You need Node 26.15.1 or newer, pnpm, and Chrome or Chromium for page tests (`CHROMIUM_BIN` can name its executable). Some tests expect [`notes`](https://github.com/seed-swap/pi-roam-notes) and [`session-search`](https://github.com/seed-swap/pi-roam-session-search) in a folder of that name beside this one. The checks and tests run against [our fork](https://github.com/seed-swap/pi) as we have it installed here; this snapshot does not set that up for you yet.
