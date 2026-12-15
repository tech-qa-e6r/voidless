import { useEffect, useMemo, useRef, useState } from "react";
import "./anki.css";
import { loadDecksFromFolder, appendCard, deleteCard, saveCardSchedule } from "./deckStore";
import { Deck, ReviewItem, buildItems, dueItems } from "./review";
import { setDirectionSchedule } from "./srFormat";
import { newSchedule, reviewSchedule } from "./fsrs";
import { loadReviewLog, saveReviewLog } from "./reviewLog";
import {
  LogEntry, dayKey, reviewsByDay, currentStreak, retention, ratingCounts,
  reviewsToday, intervalBins, difficultyBins, difficultCards,
} from "./deckStats";

// Intensity level (0–4) for a heatmap cell, GitHub-style.
function heatLevel(count: number): number {
  if (count <= 0) return 0;
  if (count <= 2) return 1;
  if (count <= 5) return 2;
  if (count <= 9) return 3;
  return 4;
}

interface HeatCell { key: string; count: number; future: boolean; }
/** Last `weeks` Mon-anchored weeks as columns of 7 days, for the activity heatmap. */
function buildHeatmap(byDay: Map<string, number>, weeks = 18, now: Date = new Date()): HeatCell[][] {
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  const dow = (today.getDay() + 6) % 7; // 0 = Monday
  const start = new Date(today); start.setDate(today.getDate() - dow - (weeks - 1) * 7);
  const cols: HeatCell[][] = [];
  for (let w = 0; w < weeks; w++) {
    const col: HeatCell[] = [];
    for (let d = 0; d < 7; d++) {
      const date = new Date(start); date.setDate(start.getDate() + w * 7 + d);
      const future = date.getTime() > today.getTime();
      col.push({ key: dayKey(date), count: future ? 0 : (byDay.get(dayKey(date)) ?? 0), future });
    }
    cols.push(col);
  }
  return cols;
}

interface Props {
  /** Folder holding the deck `.md` notes (parent of the configured default deck). */
  decksFolder: string | null;
  /** Return to the editor (button or Esc). */
  onClose: () => void;
}

type View = "review" | "add" | "cards" | "stats";
type Status = { msg: string; type: "success" | "error" } | null;
type FormState = { front: string; back: string; deck: string; reversed: boolean };

const EMPTY_FORM: FormState = { front: "", back: "", deck: "", reversed: true };

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Full-view flashcard trainer that opens in place of the editor. Studies cards
 * straight from the SR-format deck notes in `decksFolder` (shared 1:1 with
 * Obsidian Spaced Repetition); rating reschedules via FSRS and writes the
 * `<!--SR:-->` comment back. History stats (streak/retention/heatmap) return in
 * a later step once a review log is kept — see the anki-plugin-plan notes.
 */
export function AnkiTrainer({ decksFolder, onClose }: Props) {
  const [view, setView] = useState<View>("review");
  const [decks, setDecks] = useState<Deck[]>([]);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [loaded, setLoaded] = useState(false);

  // Review session state.
  const [queue, setQueue] = useState<ReviewItem[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isFlipped, setIsFlipped] = useState(false);
  const [doneCount, setDoneCount] = useState(0);
  const [finished, setFinished] = useState(false);

  // `activeDeck` = deck file path, or null = "All".
  const [activeDeck, setActiveDeck] = useState<string | null>(null);

  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [status, setStatus] = useState<Status>(null);
  const [busy, setBusy] = useState(false);
  const statusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showStatus = (msg: string, type: "success" | "error") => {
    setStatus({ msg, type });
    if (statusTimer.current) clearTimeout(statusTimer.current);
    statusTimer.current = setTimeout(() => setStatus(null), 2500);
  };
  useEffect(() => () => { if (statusTimer.current) clearTimeout(statusTimer.current); }, []);

  // Review items in scope (selected deck, or all decks).
  const scopedDecks = (path: string | null) => (path ? decks.filter((d) => d.path === path) : decks);
  const scopedItems = (path: string | null) => buildItems(scopedDecks(path));

  // `all` ignores the schedule and queues every item — used by "Again" after a
  // session, where due-filtering would leave nothing (just rescheduled forward).
  const startReview = (items: ReviewItem[], all = false) => {
    setQueue(shuffle(all ? items : dueItems(items)));
    setCurrentIndex(0);
    setDoneCount(0);
    setIsFlipped(false);
    setFinished(false);
  };

  // Load every deck in the folder (+ the review log) when the trainer opens.
  useEffect(() => {
    if (!decksFolder) { setDecks([]); setLog([]); setLoaded(true); return; }
    const folder = decksFolder;
    let cancelled = false;
    (async () => {
      try {
        const ds = await loadDecksFromFolder(folder);
        const lg = await loadReviewLog(folder);
        if (cancelled) return;
        setDecks(ds);
        setLog(lg);
        setLoaded(true);
        startReview(buildItems(ds));
      } catch {
        if (!cancelled) { setDecks([]); setLoaded(true); }
      }
    })();
    return () => { cancelled = true; };
  }, [decksFolder]);

  const reviewDeck = (path: string | null, all = false) => {
    setActiveDeck(path);
    setView("review");
    startReview(scopedItems(path), all);
  };

  const reload = async () => {
    if (!decksFolder) return;
    setDecks(await loadDecksFromFolder(decksFolder));
  };

  // Rate the current item (0=Again,1=Hard,2=Good,3=Easy): reschedule via FSRS,
  // write the schedule back into the deck note, update local state, advance.
  const rate = (ratingIndex: number) => {
    const item = queue[currentIndex];
    if (item) {
      const now = new Date();
      const next = reviewSchedule(item.schedule ?? newSchedule(now), ratingIndex, now);
      const schedules = setDirectionSchedule(item.card, item.dir, next);
      saveCardSchedule(item.deckPath, item.card, schedules).catch(() =>
        showStatus("Could not save review", "error"),
      );
      setDecks((prev) =>
        prev.map((d) =>
          d.path !== item.deckPath
            ? d
            : { ...d, cards: d.cards.map((c) => (c === item.card ? { ...c, schedules } : c)) },
        ),
      );
      // Append to the Voidless-only review log (powers history stats).
      const entry: LogEntry = {
        ts: now.toISOString(), rating: ratingIndex,
        deckPath: item.deckPath, front: item.card.front, dir: item.dir,
      };
      const nextLog = [...log, entry];
      setLog(nextLog);
      if (decksFolder) saveReviewLog(decksFolder, nextLog).catch(() => {});
    }
    setDoneCount((n) => n + 1);
    if (currentIndex + 1 < queue.length) {
      setCurrentIndex(currentIndex + 1);
      setIsFlipped(false);
    } else {
      setFinished(true);
      setIsFlipped(false);
    }
  };

  // Keyboard: Esc → editor; Space → flip; Enter ≈ Good; 1–4 → rate when flipped.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); return; }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (view !== "review" || finished || queue.length === 0) return;
      if (e.code === "Space") {
        e.preventDefault(); e.stopPropagation();
        setIsFlipped((f) => !f);
      } else if (e.key === "Enter") {
        e.preventDefault(); e.stopPropagation();
        if (isFlipped) rate(2); else setIsFlipped(true);
      } else if (isFlipped && ["1", "2", "3", "4"].includes(e.key)) {
        e.preventDefault(); e.stopPropagation();
        rate(Number(e.key) - 1);
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [onClose, view, isFlipped, finished, queue, currentIndex]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const front = form.front.trim();
    const back = form.back.trim();
    if (!front) { showStatus("Front is required", "error"); return; }
    const deckPath = form.deck || decks[0]?.path;
    if (!deckPath) { showStatus("No deck — set a deck in Settings", "error"); return; }
    try {
      setBusy(true);
      await appendCard(deckPath, front, back, form.reversed);
      await reload();
      setForm({ ...EMPTY_FORM, deck: deckPath, reversed: form.reversed });
      showStatus("Card added", "success");
    } catch {
      showStatus("Could not save", "error");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (item: ReviewItem) => {
    try {
      await deleteCard(item.deckPath, item.card);
      await reload();
    } catch {
      showStatus("Could not delete", "error");
    }
  };

  const allItems = useMemo(() => buildItems(decks), [decks]);
  const stats = useMemo(() => ({
    byDay: reviewsByDay(log),
    ret: retention(log),
    ratings: ratingCounts(log),
    streak: currentStreak(log),
    today: reviewsToday(log),
    intervals: intervalBins(allItems),
    difficulty: difficultyBins(allItems),
    problems: difficultCards(allItems),
  }), [log, allItems]);
  const recallPct = stats.ret.total ? Math.round(stats.ret.rate * 100) : null;
  const current = queue[currentIndex];
  const remaining = finished ? 0 : Math.max(0, queue.length - currentIndex);
  const progress = queue.length > 0 ? (doneCount / queue.length) * 100 : 0;
  const centerView = !decksFolder || view === "review";
  const cardsInScope = scopedDecks(activeDeck).reduce((n, d) => n + d.cards.length, 0);
  // One card per note-block (front+back), shown in the All Cards list.
  const scopeCards = scopedDecks(activeDeck).flatMap((d) =>
    d.cards.map((c) => ({ deckName: d.name, deckPath: d.path, card: c })),
  );

  return (
    <div className="ank-overlay">
      <div className="ank-app">
        {/* SIDEBAR */}
        <div className="ank-sidebar">
          <div className="ank-logo">
            <div className="ank-logo-name">Anki</div>
            <div className="ank-logo-tag">flashcards ◈</div>
          </div>
          <nav className="ank-nav">
            <div className="ank-nav-section">Study</div>
            <button
              className={`ank-nav-item ${view === "review" ? "active" : ""}`}
              onClick={() => reviewDeck(activeDeck)}
            >
              Review
            </button>

            <div className="ank-nav-section">Decks</div>
            <button
              className={`ank-nav-item ${activeDeck === null ? "active" : ""}`}
              onClick={() => reviewDeck(null)}
            >
              All <span className="ank-deck-count">{decks.reduce((n, d) => n + d.cards.length, 0)}</span>
            </button>
            {decks.map((d) => (
              <div
                key={d.path}
                className={`ank-deck-row ${activeDeck === d.path ? "active" : ""}`}
                onClick={() => reviewDeck(d.path)}
              >
                <span className="ank-deck-name">{d.name}</span>
                <span className="ank-deck-count">{d.cards.length}</span>
              </div>
            ))}

            <div className="ank-nav-section">Manage</div>
            <button className={`ank-nav-item ${view === "stats" ? "active" : ""}`} onClick={() => setView("stats")}>
              Stats
            </button>
            <button className={`ank-nav-item ${view === "cards" ? "active" : ""}`} onClick={() => setView("cards")}>
              All Cards
            </button>
            <button
              className={`ank-nav-item ${view === "add" ? "active" : ""}`}
              onClick={() => { setView("add"); setForm((f) => ({ ...f, deck: activeDeck ?? "" })); }}
            >
              + New Card
            </button>
          </nav>
          <div className="ank-sidebar-footer">
            <div className="ank-kaomoji">(ﾉ◕ヮ◕)ﾉ*:･ﾟ✧</div>
            <div style={{ marginTop: 4, fontSize: 9 }}>learn your life</div>
          </div>
        </div>

        {/* MAIN */}
        <div className="ank-main">
          <div className="ank-topbar">
            <span className="ank-topbar-title">{view}</span>
            <span className="ank-topbar-sep">◈</span>
            <span className="ank-topbar-sub">flashcards</span>
            <div className="ank-topbar-right">
              <span className="ank-badge amber">{remaining} due</span>
              <button className="ank-back" onClick={onClose} title="Back to editor (Esc)">← Editor</button>
            </div>
          </div>

          <div className="ank-stats-row">
            <div className="ank-stat"><div className="ank-stat-val">{doneCount}</div><div className="ank-stat-label">Done</div></div>
            <div className="ank-stat"><div className="ank-stat-val">{remaining}</div><div className="ank-stat-label">Left</div></div>
            <div className="ank-stat"><div className="ank-stat-val">{cardsInScope}</div><div className="ank-stat-label">Cards</div></div>
            <div className="ank-stat"><div className="ank-stat-val">{recallPct === null ? "—" : `${recallPct}%`}</div><div className="ank-stat-label">Recall</div></div>
          </div>

          <div className={`ank-content ${centerView ? "center" : ""}`}>
            {status && <div className={`ank-status ${status.type}`}>{status.msg}</div>}

            {!decksFolder ? (
              <>
                <div className="ank-empty-kao">(・_・?)</div>
                <div className="ank-empty-title">No flashcard deck set</div>
                <div className="ank-empty-sub">Pick a deck <code>.md</code> in Settings → Plugins → Anki.</div>
              </>
            ) : !loaded ? (
              <div className="ank-empty-sub">Loading…</div>
            ) : view === "review" ? (
              queue.length === 0 ? (
                cardsInScope === 0 ? (
                  <>
                    <div className="ank-empty-title">{activeDeck ? "No cards in this deck" : "No cards yet"}</div>
                    <div className="ank-empty-sub">Add one via "+ New Card", or RMB a word in the editor.</div>
                  </>
                ) : (
                  <>
                    <div className="ank-empty-kao">(￣▽￣)ノ</div>
                    <div className="ank-empty-title">No cards due</div>
                    <div className="ank-empty-sub">All reviewed on schedule — check back later.</div>
                  </>
                )
              ) : finished ? (
                <div className="ank-finished">
                  <div className="ank-empty-kao">ヽ(´▽`)/</div>
                  <div className="ank-empty-title">Done! Reviewed {doneCount}</div>
                  <button className="ank-btn primary" style={{ maxWidth: 200 }} onClick={() => reviewDeck(activeDeck, true)}>Again</button>
                </div>
              ) : current ? (
                <>
                  <div className="ank-prog"><div className="ank-prog-fill" style={{ width: `${progress}%` }} /></div>

                  <div className="ank-card" onClick={() => setIsFlipped((f) => !f)}>
                    <div className="ank-card-header">
                      <span className="ank-card-tag">{current.deckName}{current.dir === 1 ? " ⇄" : ""}</span>
                      <span className="ank-card-num">{currentIndex + 1} / {queue.length}</span>
                    </div>
                    <div className="ank-card-body">
                      <div className="ank-card-word">{current.prompt}</div>
                    </div>
                    {isFlipped && (
                      <div className="ank-card-answer">
                        <div className="ank-answer-text">{current.answer || "—"}</div>
                      </div>
                    )}
                  </div>

                  <div className="ank-flip-hint">
                    <span>SPACE</span> flip
                    <span style={{ marginLeft: 8 }}>1–4</span> rating
                  </div>

                  {isFlipped && (
                    <div className="ank-rating">
                      <button className="ank-rating-btn again" onClick={() => rate(0)}>Again</button>
                      <button className="ank-rating-btn hard" onClick={() => rate(1)}>Hard</button>
                      <button className="ank-rating-btn good" onClick={() => rate(2)}>Good</button>
                      <button className="ank-rating-btn easy" onClick={() => rate(3)}>Easy</button>
                    </div>
                  )}
                </>
              ) : null
            ) : view === "add" ? (
              <form className="ank-form" onSubmit={handleAdd}>
                <div className="ank-section-lbl">New card</div>
                <input className="ank-input" placeholder="Front (word / phrase)" value={form.front} autoFocus onChange={(e) => setForm({ ...form, front: e.target.value })} />
                <input className="ank-input" placeholder="Back (translation)" value={form.back} onChange={(e) => setForm({ ...form, back: e.target.value })} />
                <select className="ank-input" value={form.deck} onChange={(e) => setForm({ ...form, deck: e.target.value })} title="Deck">
                  {decks.length === 0 && <option value="">No decks</option>}
                  {decks.map((d) => <option key={d.path} value={d.path}>{d.name}</option>)}
                </select>
                <label className="ank-check">
                  <input type="checkbox" checked={form.reversed} onChange={(e) => setForm({ ...form, reversed: e.target.checked })} />
                  Two-way (?? — study both directions)
                </label>
                <div className="ank-form-actions">
                  <button type="submit" className="ank-btn primary" disabled={busy}>Save</button>
                  <button type="button" className="ank-btn" onClick={() => reviewDeck(activeDeck)}>To review</button>
                </div>
              </form>
            ) : view === "stats" ? (
              stats.ret.total === 0 ? (
                <>
                  <div className="ank-empty-kao">(=ﾟωﾟ)ﾉ</div>
                  <div className="ank-empty-sub">Complete a few reviews — stats will appear here.</div>
                </>
              ) : (
                <div className="ank-stats-view">
                  <div className="ank-stats-cards">
                    <div className="ank-stcard"><div className="ank-stcard-val">{stats.streak}</div><div className="ank-stcard-lbl">🔥 day streak</div></div>
                    <div className="ank-stcard"><div className="ank-stcard-val">{Math.round(stats.ret.rate * 100)}%</div><div className="ank-stcard-lbl">retention</div></div>
                    <div className="ank-stcard"><div className="ank-stcard-val">{stats.ret.total}</div><div className="ank-stcard-lbl">total reviews</div></div>
                    <div className="ank-stcard"><div className="ank-stcard-val">{stats.today}</div><div className="ank-stcard-lbl">today</div></div>
                  </div>

                  <div className="ank-section-lbl">Activity</div>
                  <div className="ank-heatmap">
                    {buildHeatmap(stats.byDay).map((col, i) => (
                      <div className="ank-heat-col" key={i}>
                        {col.map((cell) => (
                          <div
                            key={cell.key}
                            className={`ank-heat-cell ${cell.future ? "future" : `lvl-${heatLevel(cell.count)}`}`}
                            title={`${cell.key}: ${cell.count} review(s)`}
                          />
                        ))}
                      </div>
                    ))}
                  </div>

                  <div className="ank-section-lbl">Ratings</div>
                  <div className="ank-bars">
                    {(["Again", "Hard", "Good", "Easy"] as const).map((lbl, i) => {
                      const max = Math.max(1, ...stats.ratings);
                      const cls = ["again", "hard", "good", "easy"][i];
                      return (
                        <div className="ank-bar-row" key={lbl}>
                          <span className="ank-bar-lbl">{lbl}</span>
                          <div className="ank-bar-track"><div className={`ank-bar-fill ${cls}`} style={{ width: `${(stats.ratings[i] / max) * 100}%` }} /></div>
                          <span className="ank-bar-num">{stats.ratings[i]}</span>
                        </div>
                      );
                    })}
                  </div>

                  <div className="ank-stats-two">
                    <div>
                      <div className="ank-section-lbl">Intervals</div>
                      <div className="ank-bars">
                        {stats.intervals.map((b) => {
                          const max = Math.max(1, ...stats.intervals.map((x) => x.count));
                          return (
                            <div className="ank-bar-row" key={b.label}>
                              <span className="ank-bar-lbl">{b.label}</span>
                              <div className="ank-bar-track"><div className="ank-bar-fill amber" style={{ width: `${(b.count / max) * 100}%` }} /></div>
                              <span className="ank-bar-num">{b.count}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                    <div>
                      <div className="ank-section-lbl">Difficulty</div>
                      <div className="ank-bars">
                        {stats.difficulty.map((b) => {
                          const max = Math.max(1, ...stats.difficulty.map((x) => x.count));
                          return (
                            <div className="ank-bar-row" key={b.label}>
                              <span className="ank-bar-lbl">{b.label}</span>
                              <div className="ank-bar-track"><div className="ank-bar-fill amber" style={{ width: `${(b.count / max) * 100}%` }} /></div>
                              <span className="ank-bar-num">{b.count}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {stats.problems.length > 0 && (
                    <>
                      <div className="ank-section-lbl">Difficult cards</div>
                      <div className="ank-problems">
                        {stats.problems.map((p, i) => (
                          <div className="ank-problem" key={`${p.front}:${i}`}>
                            <span className="ank-problem-front">{p.front}</span>
                            <span className="ank-problem-back">{p.back}</span>
                            <span className="ank-problem-lapses">{p.lapses}× Again</span>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )
            ) : (
              /* view === "cards" */
              scopeCards.length === 0 ? (
                <>
                  <div className="ank-empty-kao">(￣ー￣)</div>
                  <div className="ank-empty-sub">{activeDeck ? "No cards in this deck." : "No cards yet."}</div>
                </>
              ) : (
                <>
                  <div className="ank-section-lbl">{activeDeck ? scopedDecks(activeDeck)[0]?.name : "All cards"} · {scopeCards.length}</div>
                  <div className="ank-list">
                    {scopeCards.map(({ card, deckName, deckPath }, i) => (
                      <div className="ank-row" key={`${deckPath}:${i}`}>
                        <span className="ank-row-front">{card.front}</span>
                        <span className="ank-row-back">{card.back || "—"}</span>
                        <span className="ank-row-tag">{card.reversed ? "⇄" : "→"}</span>
                        {!activeDeck && <span className="ank-row-tag">{deckName}</span>}
                        <button
                          className="ank-row-del"
                          title="Delete"
                          onClick={() => handleDelete({ deckPath, deckName, card, dir: 0, prompt: card.front, answer: card.back, schedule: null })}
                        >✕</button>
                      </div>
                    ))}
                  </div>
                </>
              )
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
