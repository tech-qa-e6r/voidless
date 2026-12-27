# What's inside right now

All changes: [GitHub Releases](https://github.com/tech-qa-e6r/voidless/releases)

Support: [GitHub Issues](https://github.com/tech-qa-e6r/voidless/issues)

**Bold** is a button or menu item as it reads on screen; `/table` is something to type, and → shows what you get. Keys are for Mac — on Windows use **Ctrl** for ⌘ and **Alt** for ⌥. Reopen this screen any time: `⌘P` → *What's inside right now*. The buttons at the foot of the sidebar are icons: hover one to see its name.

![[guide-00-window.webp|900]]

1. **Tasks + progress** — `/checkbox` → a task. Add a couple more under it and indent them with Tab → the top one gets a bar showing how much is done. Tick one → it sinks below the open ones. Tick every sub-task → the top one ticks itself; tick the top one → all of its sub-tasks get ticked too (unticking works the same way).

![[guide-05-tasks.webp|900]]

2. **Coloured tags + column sort** — Right-click a column header → the column window. Add options in **Options** — say `Done`, `In progress`, `Planned` → **Save** → cells with those values become coloured tags. In the same window: **↑ Ascending** / **↓ Descending** (dates and numbers by value), **Fill the whole column** and the **Checkboxes** switch.

![[guide-06-col-window.webp|400]]

3. **Link to a spot + highlight** — Select a word → right-click → **Link to block…** → pick a paragraph or a heading (this note's first, type to search every note) → the word becomes a link with an arrow: ↑ / ↓ — a spot in this note, → — in another one. A click scrolls there and blinks it yellow twice; another note opens in a new tab. The other way round: select some words → right-click → **Copy link to these words** → paste it anywhere → a click lights up exactly those words. Hover a paragraph that links point to → a faint 🔗 shows where they come from.

4. **Alarm + phone** — `/alarm` → **Save** → an **ALARM** chip appears in the line; ⚙ on the chip opens it again. At the set time a banner pops up over the editor: **Open** — go to the line, **Snooze 10 min** — later. Settings → Editor → **Reminders on your phone** → **Connect** → alarms go to a Google calendar of their own and ring on your phone, even with Voidless closed.

![[guide-08-alarm-window.webp|400]]
![[guide-08-banner.webp|900]]
![[guide-08-phone.webp|900]]

5. **Folder fields + fields panel** — At the foot of the sidebar → **YAML** → **+ New template** → folder `Tasks`, field `status` with the value `[todo, doing, done]` → **Done**. A new note in `Tasks` gets these fields at once — a panel at the top of the note shows them; pick **doing** from the status list to change it. A click on a choice under its field in **YAML** gives it a colour. **Update Metadata** adds the fields to the folder's older notes too.

![[guide-09-templates-window.webp|900]]
![[guide-09-fields-panel.webp|900]]

6. **Kanban + drag and drop** — Right-click `Tasks` → **New kanban** → every status from the template becomes a column. Drag a card to another column → the status in the note changes. **+ New card** under a column makes a note with that status.

![[guide-10-board.webp|900]]
![[guide-10-card-drag-1.webp|900]]
![[guide-10-card-drag-2.webp|900]]

7. **Card beside the board + table view** — Click a card → it opens beside the board, ready to write in; Esc closes it. From the keyboard: arrows move between cards, Space shows or hides a card, ⌥← / ⌥→ moves it to the next column. Right-click a card → move, rename, delete. **Table** on the board's bar → notes as rows; ▾ in a column header fills that field for all of them, **Filter…** and **Folders** narrow the list.

![[guide-10-card-open.webp|900]]
![[guide-10-card-menu.webp|264]]
![[guide-10-table-view.webp|900]]

8. **Node + automations** — At the foot of the sidebar → **Node** → a canvas. Drag blocks from the right and link them: where notes come from (**On save**, **On schedule**, **Made today**, **Ticked links**, **From ⌘P** — or a note's right-click menu), filters that split them into yes and no (**YAML field**, **Tag**, **Date**, **Tasks**…), then what happens to them (**Create note** + **Add text**, **Move**, **Set field**, **Rename**, **Log a line**, **Reminder**, **List**). The numbers on the ports show what **Run now** would touch; **Report** lists it note by note and keeps the past runs with **Undo**. The **AI** block puts its version below each note — **Compare…** on it shows both, and you take only what you tick. Not sure where to start? **Examples**.

![[guide-17-node.webp|900]]

9. **Habits + a year at a glance** — At the foot of the sidebar → **Habits** → **+ new habit** → `Walk` → click the days you did it. The ring on the left shows the month at a glance; **Year** gives a percentage for every month.

![[guide-11-habits.webp|900]]

10. **Drawing + spreadsheet** — `/draw` → an Excalidraw board right in the note: shapes, arrows, text. `/sheet` → a spreadsheet with formulas such as `=SUM(B1:B3)`. Both are saved inside the note itself.

![[guide-12-excalidraw.webp|900]]
![[guide-12-univer.webp|900]]

11. **AI: ask + write + make** — It needs your own key, from Claude or OpenAI: Settings → **Plugins** → **AI**. `⌘J` from anywhere → the AI opens beside your note. Say what to make: `Make a board for my trip to Lisbon: ideas, booked, done` → cards with everything it wants to add → **Apply all** → the board is there, and **Undo** takes it back. Automations, habit trackers, YAML fields and reminders (`Remind me tomorrow at 10 to call the bank`) work the same way: nothing changes until you press **Apply**. Ask: `What did I plan for October?` → an answer with links to your notes. Select text → `⌘J` → **Improve** and **Fix grammar** → **Replace…** → tick what you want → **Apply to note**. The AI never deletes anything, and an automation it makes stays off until you turn it on.

![[guide-13-ai-board.webp|900]]
![[guide-13-ai-ask.webp|390]] ![[guide-13-ai-text.webp|390]]
![[guide-13-ai-diff.webp|720]]

12. **Colour + icon in the sidebar** — Right-click a folder or a note → **Set color** and **Set icon** → a colour, and an emoji or an outline icon in a muted colour by its name. They're stored in the vault itself and move with it to another computer.

![[guide-02-color-icon.webp|298]]

13. **Focus + quiet** — At the foot of the sidebar → **Focus** → a timer in 10-minute steps (or **No timer**), **Turn the sound off**, **Hold the editor's alarms**, on a Mac **Do Not Disturb on the Mac and iPhone** → **Start**. The editor fills the whole screen (on Windows over the taskbar), mail and chat sounds go quiet, `@⏰` alarms wait until you're done, and with Do Not Disturb the iPhone goes quiet too. `Esc` twice leaves early.

![[guide-19-focus.webp|400]]

14. **Descartes square + verdict** — `/` or `⌘P` → **Descartes square** → a square in the note, and its window opens: the decision on top, then four questions — what will and won't happen if you do it, and if you don't. Add answers and rate each 1–10 → the sums for and against and the verdict (**Do it**, **Leave it as it is** or **A draw**) change as you type. `Esc`, `⌘Enter`, **Done** or a click outside writes it into the note; a click on the square opens it again. In the file it's plain headings and a list, so Obsidian shows it too.

![[guide-18-descartes.webp|893]]
![[guide-18-descartes-window.webp|880]]

15. **Conflict copy + side-by-side compare** — The vault is plain files: sync it with iCloud, Dropbox, Google Drive for desktop or Syncthing. Edited a note on two computers and Dropbox or Syncthing left a conflict copy (or Voidless did, when the note changed on disk while you were typing)? The sidebar marks it **⚠ conflict** → click it → **Conflict detected**: both versions line by line, the differences coloured → **Keep original**, **Keep conflict copy** or **Decide later**.

![[guide-16-conflict.webp|900]]

16. **PDF reader + side by side** — Click a PDF in the sidebar → it opens in the reader: page thumbnails and contents on the left, `⌘F` searches the book. Select a phrase → pick a colour → a highlight; `⌘D` bookmarks the page; the book reopens where you stopped, and the marks are kept in the vault, so they follow the file. Right-click the PDF → **Open to the side** → the book on the left, your notes on the right: read and write at once.

![[guide-20-pdf-side.webp|900]]
