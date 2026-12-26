# Changelog

Releases from June to December 2026, before the code moved to this repository. Newer releases and their notes: [GitHub Releases](https://github.com/tech-qa-e6r/voidless/releases).

## v26.12.15.1 — 15 December 2026

### Improvements

- Board: resizable open card, its column stays centred on the board

## v26.12.12.1 — 12 December 2026

### Fixes

- Sidebar: clearing the search folds folders back as they were
- Lists: Backspace in an empty numbered item takes one space at a time
- Formatting: ⌘B unbolds bold text and exits bold after typing, italic too

### Improvements

- Board: cards and table show a note's colour and icon from the sidebar

### Features

- Files: drag from Finder or Explorer copies them into the vault

## v26.11.28.2 — 28 November 2026

### Improvements

- Boards: arrow beside Sort by flips card order, blockers on top

## v26.11.28.1 — 28 November 2026

### Fixes

- Sidebar: folders count their PDFs and images too
- Automations: old Untouched block becomes Date in one click, palette names fit, copied bars stay folded

## v26.11.27.1 — 28 November 2026

### Fixes

- Links: a note open in the other pane gets the focus, not a second copy
- Checklists: Backspace before a task's words keeps the box, extra spaces go one by one, in callouts too
- Fields panel: a note with unusual YAML keys no longer breaks the window

### Features

- Red highlight: ===text=== next to the yellow ==text==
- YAML: coloured choices, picked from a dropdown in the fields panel, coloured on the board too
- Automations: fold a block into a bar that shows its settings in one line

## v26.11.11.1 — 11 November 2026

### Fixes

- Saving, files, tables and lists: no lost typing, safer Trash, Undo and renames, many small editing fixes
- Automations, Windows typing and security fixes

### Improvements

- UI/UX polish: find, text selection, the "/" menu, automation hints

### Features

- PDF reader with highlights and bookmarks, opens beside your notes

## v26.11.2.2 — 2 November 2026

### Fixes

- Windows: Create note and Template fields find your templates again

## v26.11.2.1 — 2 November 2026

### Fixes

- Security

### Improvements

- Sync: built-in Google Drive sync removed, keep your vault in any cloud folder
- UX
- AI: sidebar button asks your notes, "/" improves text

## v26.10.28.1 — 28 October 2026

### Fixes

- Find: count and highlights follow edits made while it's open
- Nodes: ⌘X and ⌘± on the canvas no longer touch files or note font
- Nodes: "a, b" in Edit tags is two tags, template lists copied as written
- YAML: quoted values, unindented lists, links in lists read and written intact
- Templates: Update metadata and folder moves keep list fields
- Inserts: "/" and ⌘P go to the note you type in, never a hidden one
- Kanban: opening notes and Back/Forward after a card click leave the board
- Shortcuts: AZERTY, Dvorak, Hebrew, AltGr layouts no longer misfire
- Replace all: works next to code-block labels, spares table settings

### Improvements

- Nodes: native canvas — menus, copy/paste, block search, zoom, shared {{variables}}, clearer runs

### Features

- Descartes square: a decision weighed 2×2, from "/" and ⌘P

## v26.10.24.1 — 24 October 2026

### Fixes

- Lines: moving list items up/down no longer skips lines
- Sync: a note deleted on one computer no longer comes back from the other
- Text editing

### Improvements

- About: full third-party licenses with texts, in a window, GPL-3.0 license, author link
- Nodes: polished — smoother canvas, clearer blocks, fewer rough edges
- Templates: Insert Template in ⌘P

### Features

- Nodes: create a note and fill it, e.g. a daily note
- New: Focus full screen, sound and alarms quiet, timer, Esc twice to leave

## v26.10.22.1 — 22 October 2026

### Node Improvements

## v26.10.21.1 — 21 October 2026

### Fixes and Improvements

- Nodes: runs no longer lose data — lists keep their items and ticks, links survive renames, Undo works in full
- Set field writes a line at the end of the note; the fields panel shows a note's own fields; the canvas stays sharp when zoomed

## v26.10.20.1 — 20 October 2026

### Fixes

- YAML panel

### Features

- Nodes: schedule, new note, ⌘P command, ticks anywhere
- Nodes: tag, text, folder, date, tasks, words, orphan, first-N filters
- Nodes: set field, tag, rename, add line, reminder, trash, table list
- Nodes: report with dry run, run history with undo
- Nodes: AI block suggests below note, apply via ⌘P

## v26.10.9.1 — 9 October 2026

### Fixes

- Settings: smoother zoom slider, typed values accepted
- Links: callout links read its title, block marks clean up
- Kanban, folder fields, empty code blocks behave as expected
- Windows: vault name instead of full path

### Improvements

- Line length up to 400, table column tags reorder by drag

## v26.10.7.1 — 7 October 2026

### Fixes

- UX

### Improvements

- Links: text in [brackets] stays plain, no auto-link
- Links: [[ no longer breaks words — page links only via / or ⌘P
- Tasks: ticking sub-tasks ticks parent and vice versa (same for unticking)
- What's new: guide fills window, scrollbar at edge, entries styled like site, now only 12 unique entries
- Code: third Enter exits code block, like in callouts

### Features

- Callouts: coloured titled block, added via / or ⌘P, colour picked in corner

## v26.10.6.1 — 6 October 2026

### UX improvements and polish

## v26.10.5.1 — 5 October 2026

### Fixes & Improvements

- UX

### Features

- Tasks: ⌘L ticks the task on the caret's line or makes the line a task
- Editor: text pasted from a web page, Google Docs or a chat keeps its links, bold, lists, headings and tables (⌘Z right after — plain); spelling is checked (Settings → Editor → Check spelling), not in code or links; readable line length — text centred, ~78 characters (Settings → Editor); readable line length is adjustable (40–160 characters)
- Links: ⌘K links the selected words or changes the link's address; a note dragged from the sidebar into the text becomes a [[link]]

## v26.10.4.2 — 4 October 2026

Many minor improvements and fixes 💪

## v26.10.4.1 — 4 October 2026

### Fixes

- UI/UX minor changes

### Improvements

- UI/UX minor changes

### Features

- Editor: links to a spot in a note — *Link to block* (/ menu, ⌘P, right-click) finds any heading or paragraph in the vault and puts a link word with an arrow; a click scrolls there and flashes it yellow (another note opens in a new tab); *Copy link to this block / these words* to paste anywhere, lighting up just those words; a faint 🔗 on a linked paragraph lists the links to it, or removes a mark nothing links to any more

🚀

## v26.9.30.1 — 30 September 2026

### Fixes

- UX minor changes

### Improvements

- UI/UX minor changes
- Tables: pictures and page links in cells, paste to and from Excel / Google Sheets
- AI: one window from "/", ⌘P and right-click — tick several edits at once; questions about notes in their own tab
- No more tools panel — vault tools at the foot of the sidebar, inserts in "/" and ⌘P
- Kanban: + New card under every column

### Features

- Russian interface: Settings → Editor → Language

## v26.9.28.1 — 28 September 2026

### Fixes

- Tables: steady widths, new columns ready to type, Esc keeps your text, tags open at the click.
- Safety: crash-safe saves and renames, vault-only writes, safer Drive sync and plugins.

## v26.9.25.2 — 25 September 2026

### Fixed

- Fixed a flickering line when clicking files in the sidebar

## v26.9.25.1 — 25 September 2026

### Fixes

- UI/UX

### Improvements

- UI/UX
- Kanban: all status columns are visible at once, even empty ones; cards can be dragged with the mouse between columns and within a column
- Kanban: cards within columns can be sorted by any field (Sort by) or manually
- Kanban remembers grouping, view, sorting, and card order
- "New kanban" added to the right-click menu on a folder and on empty space in the sidebar (vault root)
- A kanban created inside a folder now shows notes from that folder (previously — the whole vault) and immediately groups cards by status from the folder's template
- Page links as buttons: "Link to page" in the Tools panel (right sidebar) opens a note search and inserts a button; clicking opens the page, ✎ changes it
- Right-click inside a note now has its own menu: Cut/Copy/Paste and "Link to page" at the click location
- Middle mouse button closes a tab and opens a file from the sidebar in a new tab
- Tabs can be pinned (right-click on a tab): a pinned tab can't be closed until unpinned
- Tabs can be dragged along the tab bar to reorder them (and dropped into the tab bar of an adjacent split)
- base/habits tags in the sidebar are brighter

### Features

- Website links on words: select a word and paste an address (or right-click → Add link…) — the word becomes a full link with ↗
- A file moved to another folder gets that folder's YAML: shared fields keep their values, missing ones are added, fields from the old folder are removed; the file's own fields are untouched
- Folder template settings move together with the folder when it's relocated or renamed
- Multiple file templates: each has its own folders and fields (different statuses for different folders); the new, larger template window has a list on the left

## v26.9.24.1 — 24 September 2026

### Fixes

- Dropdown list of tags in the table closes with Esc
- Old tables can be deleted again with an X (previously only newly created ones could be deleted)

### Improvements

- In the alarm window — calendar for date and list for time
- Tabs can be pinned (right-click on tab): a pinned tab cannot be closed until unpinned
- Middle mouse button closes the tab and opens a file from the sidebar in a new tab

## v26.9.22.1 — 22 September 2026

### Improvements

- The interface is warmer and calmer: the page, the panels and the frames around them lost their cold grey, and the text, the line numbers and the marks around folded lines stepped back, so the page you read stands out from everything else.
- Selecting a word makes it stand out, and every other copy of that word in the file gets a soft fill inside a bright outline, so the matches catch the eye instead of having to be hunted for.

### Features

- Checklists count themselves: a task with boxes nested under it carries a bar with the share already ticked. Nothing to insert any more, so the Progress button has left the Tools panel.

## v26.9.21.1 — 21 September 2026

### Improvements

- Cmd+F now selects what is already in the search box, so typing replaces it — no more deleting the old query first.
- Renaming a file now happens right on its row in the sidebar, with the old name selected — type to replace it.
- Flashcards (Anki) are cut out of the editor: no button in the sidebar, no right-click «Add to Anki», no Anki section in Settings. Your decks stay in the vault, untouched.
- The buttons have moved: a panel slides in on the right from the pane button at the end of the breadcrumb line (where B used to be) — under Insert the buttons for tables, reminders, drawings and the rest, with the old «%» now called «Progress» and the pick-your-buttons list at its foot; under Vault the kanban, the habit tracker, the file template and Drive sync. The sidebar's bottom bar is gone with them: folding the folders and sorting moved up to its top row, settings sits at the end of that row, and the sidebar itself folds away from the pane button to the left of the back arrow.

## v26.9.17.1 — 17 September 2026

### Fixes

- Fixed UX with code blocks

### Improvements

- Text in `backticks` is amber now instead of the blue the editor uses for links.
- Logo on empty page is better right now
- UI
- The big file name above the editor is gone — the tab and the path at the top already say which note is open. Renaming still lives in the right-click menu in the sidebar.

### Features

- The key that opens templates is yours to pick: **Settings → Shortcuts** has a recorder — click it, press the combination, done. F1 stays the default and *Reset* brings it back. Handy on laptops where F1 hides behind Fn, and on keyboards with no function row at all. The combination is remembered by the physical key, so it still fires while you are typing in another layout.

## v26.9.16.1 — 16 September 2026

### Fixes

- Plain links pasted into a note are recognised more reliably.
- The "/" menu inside a table cell offers a numbered item instead of a checklist one (a cell of boxes can't be typed in), and Shift+Enter carries a numbered list on to the next number. 🥲

### Improvements

- Table column settings moved from a small floating popup into a proper window, matching the alarm editor: tags, filling the column and sorting are all in one place, and it no longer gets clipped at the edge of a pane.

### Features

- Checkbox columns: the column window has a switch that puts a checkbox in front of every cell of that column, and takes them away again without losing the text.
- Sorting a table by any column: right-click a column header and pick ascending or descending. If the column has coloured tags set up, rows follow the order the tags are listed in (todo, doing, done) instead of the alphabet; numbers, dates and checkboxes sort by value, and empty cells always stay at the bottom. The order is written into the note itself, so the table looks the same on your phone.

🥹

## v26.9.15.1 — 15 September 2026

### Fixes

- UX/UI
- Google Drive work with sync and conflicts between files
- Security: the app can now only reach the Claude API over the network, instead of any address at all, and it is kept away from things like SSH keys, cloud credentials and .env files even though your vault can live anywhere.
- Creating a new file no longer slides the window: the sidebar header, the tabs and the note stay where they are while the new file is revealed.
- A table can be removed more easily: the × in its bottom-right corner deletes the whole thing. On Windows there was no way to get rid of a table at all.

### Improvements

- UX/UI

### Features

- Find and replace in a note: the find bar takes a second field, replacing either the match you are on or every one in the file at once — and a single undo takes the whole file back.

⌘⇧F / Ctrl+Shift+F

😻

## v26.9.5.1 — 5 September 2026

### Fixes

- Move a line (⌥↑/⌥↓, ⌃↑/⌃↓): A collapsed item moves in its entirety; you can skip over a collapsed neighboring item with a single press; other items do not expand.
- Clicking at the end of a wrapped line places the cursor at the end of the line, not before the last letter.

### Improvements

- The error log in Valt has been removed: the “🔴 logs” folder is no longer created, and the Save Logs command has been removed.

## v26.8.31.1 — 31 August 2026

### Fixes

- UI scaling

### Improvements

- The "About Features" help page no longer creates a file in the vault: when you first launch the app or after an update, the "What's New" full-screen window opens, and nothing is written to the vault. To open it again, press ⌘P → "What's New." The old `demo_file.md` remains in the vault; you can delete it manually.
- Settings → Shortcuts

## v26.8.27.1 — 27 August 2026

### Fixes

- The "/" menu and link hints no longer scroll down away from the cursor when the interface is enlarged — previously, starting at around 130%, they simply stopped appearing. The same has been fixed for context menus and pop-ups in tables.
- In the command palette (⌘P), the list now scrolls with the selection: the up arrow from the first line jumps to the last one, and it's visible.
- AI actions from the "/" menu worked without effect: typing "/" erased the selection, without which the edit wouldn't start.

### Improvements

- AI editing can now be called without a selection — it takes what the cursor points to: a block where it's located (paragraph, list, table), and from a header line — the entire section below it, no matter how many paragraphs it contains. The header above a list is not touched when editing the list itself. What exactly was taken is highlighted in the text and shown in the panel. Works from "/", from ⌘P, and via right-click.
- Long edits are no longer cut off mid-word: the buffer for the response and waiting time grow together with the text size.

## v26.8.24.1 — 24 August 2026

### Features

- AI text editing: Select a section → right-click or ⌘P → “AI: Improve / Shorten / Fix grammar / Continue.” The response appears in the panel on the right, and then you decide what to do: insert it below the text, open the diff, and accept the changes line by line, or copy it. **The AI doesn’t delete anything**—any deletions are made by you checking the box in the diff.
- AI responses based on notes: ⌘P → “AI: Ask about my notes”—the model searches for and reads your notes, responds with links to the notes it used, and can save the response as a separate new note. It cannot edit or delete notes. The key and model are found in Settings → Plugins → AI.
- Demo note `demo_file.md`: Upon initial installation and after every update, it automatically appears in the root of your vault and opens—at the top, it lists what’s new in this version with a link to the changelog; below that, it provides live examples of the features.

## v26.8.21.1 — 21 August 2026

### Features

- Phone reminders: Alarms from notes are added to a separate Google Calendar; date, time, event duration, and recurrence—one-time, daily, on selected days of the week, or once a month

### Improvements

- Settings: the list of keyboard shortcuts has been updated to reflect what actually works

### Fixes

- After zooming in on the interface, the bottom of the window would go off-screen and the settings button would become inaccessible

## v26.8.20.1 — 20 August 2026

### Fixes

- The `%%progress%%` progress bar used to treat checkboxes as empty strings - now an empty string stops the count

### Improvements

- Highlighting + quotation marks wrap around the text rather than erasing it: `` ` ``, `'`, `"`, `‘ ’`, `“ ”`, `„ “`, `« »`
- Tabs: Inactive tabs are noticeably brighter
- And some UI fixes

## v26.8.17.1 — 17 August 2026

### Fixes

- Clicking on an empty spot in the file list deselects the folder or file—previously, the selection remained until you clicked

### Improvements

- UI minors
- The "Hide note title" setting hides the file name bar above the editor
- The web parser has been removed from the editor

## v26.8.16.1 — 16 August 2026

### Fixes

- Markdown: Highlighting a selected word with `==`

- Markdown: Ticking a checklist item that has collapsed sub-items no longer springs everything open

### Improves

- Flashcard decks written as plain two-line blocks
- Collapsed sections stay collapsed after reopening a file
- Folders in the sidebar are outlined with a faint frame, so they read as separate blocks among the files

- Folders now carry an arrow that points right when closed and turns down when opened, plus a count of the notes inside (all subfolders included). The count is shown on closed folders and under the cursor

- A custom colour now paints the name of a file too
- Numbered lists: "Insert Numbered List" in the command palette, switches a bullet list to numbers

### Important

- Auto-translation for "Add to Anki" now goes through Claude instead of DeepL: paste a Claude API key in Settings and pick a model (Haiku / Sonnet / Opus). Cards come back in the two languages chosen in Settings, with a short clarification on the front side

## v26.8.5.1 — 5 August 2026

### Fixes

- The copy icon for inline code no longer flickers when you hover over it

### Improves

- You can copy the entire table by clicking the ⧉ button in its lower-right corner
- Selecting table cells now includes the top row; Cmd/Ctrl+C copies the selection as a complete table
- There's now a little less noise in the settings

### Features

- Cmd/Ctrl + and − change the editor's font size 🥲

## v26.8.2.1 — 2 August 2026

### Fixes

- The color and icon of a folder or file no longer disappear when moving or renaming it—embedded files also retain their own colors and icons.
- Dragging multiple selected files into a folder moves all of them, not just one.

### Improvements

- The YAML template now applies only to selected folders: in the File Template panel, you specify a list of folders by name; “/” refers to the entire vault. Subfolders are included in the selection. “Update Metadata” will not run until at least one folder has been selected.
- Ctrl/Cmd+O — Open a note by name; the search covers the entire vault.
- Ctrl/Cmd+N — Create a note in the root of the vault and open it immediately.

## v26.7.29.1 — 29 July 2026

### Fixes

- Images in a public note no longer disappear immediately after the note is moved to another folder

### Improvements

- New icon
- The "Report" button has been removed from the breadcrumbs—logs are now saved using ⌘P

## v26.7.28.2 — 29 July 2026

### Features

- The button panel in Breadcrumbs: the “B” button on the right opens a window where you can add, remove, or rearrange buttons -spreadsheet, drawing tool, Excel-style spreadsheet, alarm clock, and progress bar. Only text commands remain in ⌘P and the shortcut.

- Checkbox progress bar: The "%" button adds a bar to the row showing the percentage of checkboxes completed out of all those nested beneath it. If there are no nested tasks, nothing is displayed.

### Improvements

- A checked sub-task no longer drops to the very bottom of the list: it moves down only within its own group, along with its sub -items.
- The "Report" button has been removed from the breadcrumbs - logs are now saved via ⌘P → "Save Logs."
- Line wrapping now occurs right at the line number: the barely noticeable arrow has been removed.

- Click on a word: the remaining matches are now highlighted with a border instead of a fill, and the selected word itself becomes brighter.

And lots of UI/UX changes! 🪄💫✨

## v26.7.28.1 — 28 July 2026

Fixes

- Fixed row/column drag handles disappearing from tables after clicking into a cell — particularly noticeable on empty rows, which couldn't be dragged.

Improvements

- Inline code (`code` inside text) is now blue instead of orange, making it easier to distinguish from headings and links.
- Hovering over inline code now shows a ⧉ icon on the right — click it to copy the code to your clipboard.
- `==` now auto-closes: typing `==` instantly gives you `==|==` with the cursor inside, just like auto-closing brackets.

## v26.7.9.1 — 9 July 2026

### Features

- Web parser: The "Waiting" status (bright blue chip) has been added to the standard set of statuses in the results table; "Research" has been recolored to purple to avoid confusion with "Waiting"
- Web parser: Exclusion words in keywords.md — a line like `!word` filters out links containing that word, even if the keyword matches
- Web parser: pagination — the “Pages” field on the Run tab: the parser automatically follows links such as “next / page 2…” deeper into the site up to the specified number of pages (default 1 — only the first page)
- Web parser: results.md — cumulative table (Source / Link / Status / Comment / Found): each run adds only new links to the top; statuses (New/Research/Positive/Negative—colored chips) and comments are preserved between runs

### Improvements

- Web Parser: The 🆕 counter no longer displays “all new” after the loss of the status service file—the history is now retrieved from the results table itself
- Web Parser: The folder has been renamed to “🌐 Web Parser” (emoji icon in the sidebar); the old folder is automatically migrated; the parser now recognizes link cards without text (title taken from `aria-label`)
- Sidebar: The emoji at the beginning of a folder name is displayed instead of the folder icon, not in the name (“🌐 Web Parser,” “🔴 logs”)

## v26.7.4.1 — 4 July 2026

### Bugs

- Renaming a file or folder by changing only the case (Bureau → bureau) is no longer blocked by an error.
- Font changes now work in Excalidraw—previously, selecting a font had no effect.
- The number “100” on the transparency slider in Excalidraw no longer breaks into a vertical column.
- A newly created file can no longer “disappear” after syncing: the sync process no longer confuses a new file with a deleted empty file of a different type.
- Deleting multiple selected files no longer freezes the application or deletes them one by one—all files are moved to the trash in a single operation.
- Selecting files by Shift-clicking no longer opens the clicked file in the editor.

### Improvements

- The Excalidraw settings panel is now compactly positioned on the side, rather than over the entire drawing.
- When you open a file, the cursor is placed at the end of the last line.
- The tabs are now thinner.

### Features

- Habit tracker: .habits file — a “habits × days of the month” grid, a pie chart showing completion percentage, and an annual overview; create one using the button next to the databases.

- Tables: multi-line cells — press Shift+Enter inside a cell; lists and checklists with clickable checkmarks; slash menu “/”

## v26.6.28.2 — 28 June 2026

**Fixes**

- Clicking the end of a line that ends with a `[[wiki-link]]` now places the caret there as expected, and clicking such a trailing link opens it — before, the click was swallowed and nothing happened.
- The log no longer fills up with a "save" line on every keystroke — it records a save once per file you switch to, instead of on each autosave.
- Wiki-links inside checklist items (`- [ ] … [[link]]`) now open when clicked — before, the checkbox threw off click detection and nothing happened.
- Diagnostic reports now fully mask file names that contain spaces — before, only the first word of such a name was hidden and the rest leaked into the report.
- Clicking inside or just after a wiki-link on a checklist line now places the caret where you clicked — before, it jumped to the start of the link.

## v26.6.28.1 — 28 June 2026

**Improvements**

- The sidebar now auto-scrolls when you drag a file or folder near its top or bottom edge, so you can drag items out of a long list (e.g. to the trash) without scrolling first.

**Features**

- Flashcards (Anki) now live straight inside your `.md` notes in the Spaced Repetition format — the same cards are shared with Obsidian on mobile, so you can study on the go and progress syncs through iCloud. Reviewing, adding words by right-click, FSRS scheduling and the stats screen all run off these deck notes.
- New "Hide tab names" option (Settings → Editor): tabs become fixed-width unlabeled chips — inactive ones show an orange outline, the active one is filled orange with its underline, so you can tell them apart without file names.

## v26.6.27.2 — 27 June 2026

⚠️ Update fix—after installing this build, the next update will install smoothly ⚠️

## v26.6.27.1 — 27 June 2026

### Fixes

- Base view (Cards) columns now follow the template field's option order (as set in settings), not a random one
- Removed the redundant ✕ button next to "Report" — files are closed via the tab's ✕
- Closing a file via the tab ✕ over a Base view no longer leaves an empty pane on the right
- Renaming a column header no longer drops that column's preset tags/options
- Moving a table column no longer breaks the table (the select-column style used to disappear and a stray empty column appeared)
- A table row can now be dragged all the way to the bottom (it used to land second-to-last)
- Clicking inside or near a collapsed code block (or after copy/paste) no longer throws an internal error (CM6 TypeError)
- Clicking in a file with collapsed frontmatter (---) no longer throws an internal error (CM6 TypeError)
- Closing a file (including all tabs) no longer leaves the closed file highlighted in the sidebar
- Removed the white splash on editor startup
- A file dragged from the sidebar into a top/bottom split no longer "vanishes" (only the divider used to be visible)
- The indent guide in numbered lists no longer overlaps the numbers
- Files with a dot in the name (e.g. "Tech.Debt") are now created and visible in the sidebar (they used to vanish)
- Deleting a file from the sidebar in split mode no longer resets the editor to the empty start screen — a file still open in a neighbouring pane is kept
- Opening the editor with multiple panes (split): panes whose files are missing on the device no longer leave empty panels

### Improvements

- Text selection highlight made less bright (easier on the eyes)
- Sidebar: every file open in a pane/tab is now marked white (grey bar on the left), the active one orange — handy to see what's open across splits
- The split divider, once it hits a neighbouring pane's minimum, now keeps pushing the next one along (VS Code–style)
- After picking a wiki-link the caret automatically moves past `]]`
- Collapsed list: an orange square with a "+" instead of "…", plus a thin orange underline hinting at the hidden content
- Settings → About now has a clickable support email (opens a draft + copies the address)
- List indent guides made noticeably brighter
- Removed the pane-close ✕ on the split divider
- Stronger protection against data loss during sync (added safety checks)
- Table column settings no longer overflow when the table is pushed right up against the text
- A value chip in a table now always has a border (some colours used to lose it)
- Lists and checklists (of any kind) can now be collapsed — an arrow appears on hover over the left margin

### Features

- You can select several files in the sidebar and drag them into the editor: dropped on a pane's centre they open as tabs, dropped on an edge as a new split (all files as tabs inside). The drag ghost shows the count
- The command palette is back (Cmd/Ctrl+P); to turn selected text into a checklist — select it and choose "Insert Checkbox"

## v26.6.23.1 — 23 June 2026

### Features

1. **voidless_table** — insert a table via slash command (comes with ready-made headers).
2. Reorder columns by dragging the strip above the header; reorder rows by the grip on the left.
3. Creating a file or folder now centers the sidebar on it and flashes it orange.
4. After the Report button, the logs folder flashes red and expands.
5. Cleaner breadcrumb path in the header (no spaces around `/`).

### Improvements

1. Toned down the match highlight and strengthened the text selection — the selection now stands out clearly.

### Fixes

1. Real path leak in logs: on Windows the `C:\Users\<name>` path leaked into logs with the username. Now scrubbed.
2. Links in tables weren't shortened — a raw URL was shown. Now consistent everywhere: `domain: segment`.

## v26.6.21.3 — 21 June 2026

First public version 🚀
