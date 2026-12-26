# Voidless

**Markdown notes with the extras already inside.**

Tables that roll up into databases, diagrams, spreadsheets, automations, AI on your own key and reminders that ring on your phone — with no plugins to hunt down and nothing to subscribe to. Every note stays a plain `.md` file in a folder you own.

**[Download for macOS](https://github.com/tech-qa-e6r/voidless/releases/latest)** · **[Download for Windows](https://github.com/tech-qa-e6r/voidless/releases/latest)**

macOS + Windows · free · no account · works offline

The build isn't code-signed yet, so the first launch needs one extra click — [here's how](#first-launch).

Concept, product design, UI/UX and testing by Dmitrii M. Code written by [Claude Code](https://claude.com/claude-code).

[Guide](#guide) · [Automations](docs/node-blocks.md) · [Privacy](PRIVACY.md) · [Changes](https://github.com/tech-qa-e6r/voidless/releases) · [Help](#help--contact) · [Build from source](#build-from-source)

![Voidless editor](alt-text-editor/src/demo/guide/guide-00-window.webp)

## What's inside

### Live preview, just files

Markdown renders inline as you type — no preview pane. Underneath, plain `.md` files on your disk: works offline, nothing to lock you in.

### Tables & bases

Interactive tables in the editor. A folder of notes rolls up into a sortable table or a kanban board.

### Tools built in

Excalidraw diagrams and spreadsheets in your notes, a habit tracker, and a Descartes square: a decision weighed 2×2, answers rated 1–10, a verdict.

### Automations

Blocks on a canvas: notes come in on save or on a schedule, filters sort them, actions move them, set fields or create notes. [How it works →](docs/node-blocks.md)

### AI, your own key

One window, `⌘J` from anywhere: ask your notes, improve a text, or say what to make — a board, an automation, a reminder. It comes as a card, and nothing changes until you press Apply. Runs on your own API key, from Claude or OpenAI.

### Focus mode

Full screen with a timer; sounds can go quiet and the editor's alarms can wait until you're done. On a Mac it can turn on Do Not Disturb, iPhone included.

### Reminders on your phone

A reminder written in a note rings on your phone through your own Google calendar — even with the editor closed.

### Sync, your way

Your vault is plain files — sync it with iCloud, Dropbox, Google Drive for desktop or Syncthing. Dropbox or Syncthing conflict copies open side by side to compare.

### Free

Free for yourself and for your work, with the source open to read and change ([license](#license)). No subscription, no sign-up, no telemetry.

[See it in action →](#guide)

## Coming from Obsidian?

### The same files

A vault is a folder of `.md` files with wiki-links and frontmatter. Point Voidless at an existing vault and keep using Obsidian on your phone — nothing is converted, nothing is locked.

### Built in, not bolted on

Databases over folders, drawings, spreadsheets, automations and habits ship with the editor. No plugin hunting, and no sync subscription: use the cloud you already have.

### What you give up

No plugin ecosystem and no mobile app of our own — the vault is plain files, so any editor opens it. Voidless is younger and moves faster; the file format never does.

## Download

Every release is on the [Releases](https://github.com/tech-qa-e6r/voidless/releases/latest) page. Under **Assets**, take:

- **macOS** (Apple Silicon and Intel): `Voidless_…_universal.dmg`
- **Windows**: `Voidless_…_x64-setup.exe` (or the `.msi`)

The app updates itself: when a new release is out, it shows what's new and installs it when you agree.

## First launch

The build isn't code-signed yet — Apple/Windows signing is in progress. Until then, the OS may block the first launch. Here's how to allow it:

### macOS — first launch

1. Try to open Voidless — macOS blocks it the first time.
2. Go to **System Settings → Privacy & Security**.
3. Find the "Voidless was blocked" message and click **Open Anyway**.
4. Confirm **Open** — it won't ask again.

### Windows — first launch

1. SmartScreen may show **"Windows protected your PC"**.
2. Click **More info**.
3. Click **Run anyway**.
4. Voidless launches and won't prompt again.

## Guide

**Bold** is a button or menu item as it reads on screen. `/table` is something to type, and → shows what you get: `/table` → a table. Keys are for Mac; on Windows use **Ctrl** for ⌘ and **Alt** for ⌥. The same tour is in the app: `⌘P` → *What's inside right now*. The buttons at the foot of the sidebar are icons: hover one to see its name.

[01 tasks](#01-tasks--progress) · [02 tags](#02-coloured-tags--column-sort) · [03 block links](#03-link-to-a-spot--highlight) · [04 alarms](#04-alarm--phone) · [05 fields](#05-folder-fields--fields-panel) · [06 kanban](#06-kanban--drag-and-drop) · [07 cards](#07-card-beside-the-board--table-view) · [08 node](#08-node--automations) · [09 habits](#09-habits--a-year-at-a-glance) · [10 drawings](#10-drawing--spreadsheet) · [11 AI](#11-ai-ask--write--make) · [12 colours](#12-colour--icon-in-the-sidebar) · [13 focus](#13-focus--quiet) · [14 Descartes square](#14-descartes-square--verdict) · [15 conflicts](#15-conflict-copy--side-by-side-compare) · [16 PDF reader](#16-pdf-reader--side-by-side)

### 01 Tasks + progress

`/checkbox` → a task. Add a couple more under it and indent them with Tab → the top one gets a bar showing how much is done. Tick one → it sinks below the open ones. Tick every sub-task → the top one ticks itself; tick the top one → all of its sub-tasks get ticked too (unticking works the same way).

![Tasks with a progress bar](alt-text-editor/src/demo/guide/guide-05-tasks.webp)

### 02 Coloured tags + column sort

Right-click a column header → the column window. Add options in **Options** — say `Done`, `In progress`, `Planned` → **Save** → cells with those values become coloured tags. In the same window: **↑ Ascending** / **↓ Descending** (dates and numbers by value), **Fill the whole column** and the **Checkboxes** switch.

<img src="alt-text-editor/src/demo/guide/guide-06-col-window.webp" width="400" alt="The column window">

### 03 Link to a spot + highlight

Select a word → right-click → **Link to block…** → pick a paragraph or a heading (this note's first, type to search every note) → the word becomes a link with an arrow: ↑ / ↓ — a spot in this note, → — in another one. A click scrolls there and blinks it yellow twice; another note opens in a new tab. The other way round: select some words → right-click → **Copy link to these words** → paste it anywhere → a click lights up exactly those words. Hover a paragraph that links point to → a faint 🔗 shows where they come from.

### 04 Alarm + phone

`/alarm` → **Save** → an **ALARM** chip appears in the line; ⚙ on the chip opens it again. At the set time a banner pops up over the editor: **Open** — go to the line, **Snooze 10 min** — later. Settings → Editor → **Reminders on your phone** → **Connect** → alarms go to a Google calendar of their own and ring on your phone, even with Voidless closed.

<img src="alt-text-editor/src/demo/guide/guide-08-alarm-window.webp" width="400" alt="The alarm window">

![The alarm banner](alt-text-editor/src/demo/guide/guide-08-banner.webp)

![The reminder on a phone](alt-text-editor/src/demo/guide/guide-08-phone.webp)

### 05 Folder fields + fields panel

At the foot of the sidebar → **YAML** → **+ New template** → folder `Tasks`, field `status` with the value `[todo, doing, done]` → **Done**. A new note in `Tasks` gets these fields at once — a panel at the top of the note shows them; pick **doing** from the status list to change it. A click on a choice under its field in **YAML** gives it a colour. **Update Metadata** adds the fields to the folder's older notes too.

![The YAML templates window](alt-text-editor/src/demo/guide/guide-09-templates-window.webp)

![The fields panel](alt-text-editor/src/demo/guide/guide-09-fields-panel.webp)

### 06 Kanban + drag and drop

Right-click `Tasks` → **New kanban** → every status from the template becomes a column. Drag a card to another column → the status in the note changes. **+ New card** under a column makes a note with that status.

![A kanban board](alt-text-editor/src/demo/guide/guide-10-board.webp)

![Dragging a card](alt-text-editor/src/demo/guide/guide-10-card-drag-1.webp)

![The card in its new column](alt-text-editor/src/demo/guide/guide-10-card-drag-2.webp)

### 07 Card beside the board + table view

Click a card → it opens beside the board, ready to write in; Esc closes it. From the keyboard: arrows move between cards, Space shows or hides a card, ⌥← / ⌥→ moves it to the next column. Right-click a card → move, rename, delete. **Table** on the board's bar → notes as rows; ▾ in a column header fills that field for all of them, **Filter…** and **Folders** narrow the list.

![A card open beside the board](alt-text-editor/src/demo/guide/guide-10-card-open.webp)

<img src="alt-text-editor/src/demo/guide/guide-10-card-menu.webp" width="294" alt="The card menu">

![The table view](alt-text-editor/src/demo/guide/guide-10-table-view.webp)

### 08 Node + automations

At the foot of the sidebar → **Node** → a canvas. Drag blocks from the right and link them: where notes come from (**On save**, **On schedule**, **Made today**, **Ticked links**, **From ⌘P** — or a note's right-click menu), filters that split them into yes and no (**YAML field**, **Tag**, **Date**, **Tasks**…), then what happens to them (**Create note** + **Add text**, **Move**, **Set field**, **Rename**, **Log a line**, **Reminder**, **List**). The numbers on the ports show what **Run now** would touch; **Report** lists it note by note and keeps the past runs with **Undo**. The **AI** block puts its version below each note — **Compare…** on it shows both, and you take only what you tick. Not sure where to start? **Examples**. Every block, how they link and ready-made chains → [Node blocks](docs/node-blocks.md).

![The node canvas](alt-text-editor/src/demo/guide/guide-17-node.webp)

### 09 Habits + a year at a glance

At the foot of the sidebar → **Habits** → **+ new habit** → `Walk` → click the days you did it. The ring on the left shows the month at a glance; **Year** gives a percentage for every month.

![Habits](alt-text-editor/src/demo/guide/guide-11-habits.webp)

### 10 Drawing + spreadsheet

`/draw` → an Excalidraw board right in the note: shapes, arrows, text. `/sheet` → a spreadsheet with formulas such as `=SUM(B1:B3)`. Both are saved inside the note itself.

![An Excalidraw drawing in a note](alt-text-editor/src/demo/guide/guide-12-excalidraw.webp)

![A spreadsheet in a note](alt-text-editor/src/demo/guide/guide-12-univer.webp)

### 11 AI: ask + write + make

It needs your own key, from Claude or OpenAI: Settings → **Plugins** → **AI**. `⌘J` from anywhere → the AI opens beside your note. Say what to make: `Make a board for my trip to Lisbon: ideas, booked, done` → cards with everything it wants to add → **Apply all** → the board is there, and **Undo** takes it back. Automations, habit trackers, YAML fields and reminders (`Remind me tomorrow at 10 to call the bank`) work the same way: nothing changes until you press **Apply**. Ask: `What did I plan for October?` → an answer with links to your notes. Select text → `⌘J` → **Improve** and **Fix grammar** → **Replace…** → tick what you want → **Apply to note**. The AI never deletes anything, and an automation it makes stays off until you turn it on.

![A board the AI made, with its cards beside it](alt-text-editor/src/demo/guide/guide-13-ai-board.webp)

<img src="alt-text-editor/src/demo/guide/guide-13-ai-ask.webp" width="390" alt="Asking your notes"> <img src="alt-text-editor/src/demo/guide/guide-13-ai-text.webp" width="390" alt="A text the AI improved">

<img src="alt-text-editor/src/demo/guide/guide-13-ai-diff.webp" width="720" alt="Picking the AI's changes in a diff">

### 12 Colour + icon in the sidebar

Right-click a folder or a note → **Set color** and **Set icon** → a colour, and an emoji or an outline icon in a muted colour by its name. They're stored in the vault itself and move with it to another computer.

<img src="alt-text-editor/src/demo/guide/guide-02-color-icon.webp" width="298" alt="Colours and icons in the sidebar">

### 13 Focus + quiet

At the foot of the sidebar → **Focus** → a timer in 10-minute steps (or **No timer**), **Turn the sound off**, **Hold the editor's alarms**, on a Mac **Do Not Disturb on the Mac and iPhone** → **Start**. The editor fills the whole screen (on Windows over the taskbar), mail and chat sounds go quiet, `@⏰` alarms wait until you're done, and with Do Not Disturb the iPhone goes quiet too. `Esc` twice leaves early.

<img src="alt-text-editor/src/demo/guide/guide-19-focus.webp" width="400" alt="The Focus window">

### 14 Descartes square + verdict

`/` or `⌘P` → **Descartes square** → a square in the note, and its window opens: the decision on top, then four questions — what will and won't happen if you do it, and if you don't. Add answers and rate each 1–10 → the sums for and against and the verdict (**Do it**, **Leave it as it is** or **A draw**) change as you type. `Esc`, `⌘Enter`, **Done** or a click outside writes it into the note; a click on the square opens it again. In the file it's plain headings and a list, so Obsidian shows it too.

![A Descartes square in a note](alt-text-editor/src/demo/guide/guide-18-descartes.webp)

![The Descartes square window](alt-text-editor/src/demo/guide/guide-18-descartes-window.webp)

### 15 Conflict copy + side-by-side compare

The vault is plain files: sync it with iCloud, Dropbox, Google Drive for desktop or Syncthing. Edited a note on two computers and Dropbox or Syncthing left a conflict copy (or Voidless did, when the note changed on disk while you were typing)? The sidebar marks it **⚠ conflict** → click it → **Conflict detected**: both versions line by line, the differences coloured → **Keep original**, **Keep conflict copy** or **Decide later**.

![Comparing a conflict copy](alt-text-editor/src/demo/guide/guide-16-conflict.webp)

### 16 PDF reader + side by side

Click a PDF in the sidebar → it opens in the reader: page thumbnails and contents on the left, `⌘F` searches the book. Select a phrase → pick a colour → a highlight; `⌘D` bookmarks the page; the book reopens where you stopped, and the marks are kept in the vault, so they follow the file. Right-click the PDF → **Open to the side** → the book on the left, your notes on the right: read and write at once.

![A PDF beside the notes](alt-text-editor/src/demo/guide/guide-20-pdf-side.webp)

## Privacy

No accounts, no servers of ours, no analytics. Your notes stay on your computer unless you turn on one of the optional services — reminders through your own Google calendar, or AI on your own API key, from Claude or OpenAI. The full policy: [PRIVACY.md](PRIVACY.md).

## Changes

What's new in every release: [Releases](https://github.com/tech-qa-e6r/voidless/releases) — the app opens the same page from *What's new*. Releases from before the code moved here: [CHANGELOG.md](CHANGELOG.md).

## Help & contact

Questions, bugs or feedback — open an [issue](https://github.com/tech-qa-e6r/voidless/issues). For a bug, add your OS (macOS / Windows) and the Voidless version (Settings → About). Security issues go privately — see [SECURITY.md](SECURITY.md).

## Build from source

Voidless is a [Tauri 2](https://v2.tauri.app) app: Rust underneath, React and CodeMirror 6 in the window.

Requirements: [Rust](https://rustup.rs) (stable), Node.js 20.19+, [pnpm](https://pnpm.io), and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS.

```bash
cd alt-text-editor
pnpm install --frozen-lockfile
pnpm tauri dev
```

Calendar push needs your own Google OAuth client: copy `alt-text-editor/.env.example` to `.env` and fill it in (Google Cloud Console → APIs & Services → Credentials, application type "Desktop"). Everything else works without it.

Checks (from `alt-text-editor/`):

```bash
pnpm test && pnpm exec tsc --noEmit && pnpm lint
```

Unit tests live in `autotests/unit/`. Architecture notes and known pitfalls are in [`alt-text-editor/CLAUDE.md`](alt-text-editor/CLAUDE.md). Releases are built by [`.github/workflows/release.yml`](.github/workflows/release.yml), started by the maintainer.

## Contributing

Bug reports and ideas are welcome as [issues](https://github.com/tech-qa-e6r/voidless/issues). Pull requests are turned off: Voidless is a personal project, and its author decides what goes in. Details: [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md).

## License

Copyright (C) 2026 Dmitrii M.

Voidless is source-available under the [Sustainable Use License 1.0](LICENSE) (`SUL-1.0`): free to use, not for resale. That limit means it isn't "open source" in the OSI sense.

**You can, for free:**
- use it for yourself and for your own work — as a freelancer or inside a company of any size;
- read the code and change it for yourself or inside your company;
- pass on Voidless or your changed version free of charge for non-commercial purposes, with this license and the notices kept and your changes clearly marked.

**You can't:**
- sell Voidless or a changed version of it, or charge for access to it;
- build its code into a product or service you sell.

The lists above are a summary; the [LICENSE](LICENSE) text is what applies.

Third-party components stay under their own licenses: [`THIRD_PARTY_LICENSES.txt`](alt-text-editor/THIRD_PARTY_LICENSES.txt). The MPL-2.0 crates among them are used unmodified, and that file links the source of each one.

The name "Voidless" and its logo identify the official app; please give forks a different name.

## Author

**Dmitrii M.** — [LinkedIn](https://www.linkedin.com/in/tech-qa-e6r/) · [GitHub](https://github.com/tech-qa-e6r)
