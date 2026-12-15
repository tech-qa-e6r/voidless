// Whole-file saves the trainer fires per rating: read the deck note, change one card,
// write the whole thing back. Two ratings a few hundred milliseconds apart both read the
// pre-edit file and the second write wins — the first card's progress is gone, and it
// comes back due next session. Rating with the keyboard is the normal way to use the
// trainer, so this is the hot path, not an edge case.
//
// Every such save goes through this queue: they run one after another, each reading what
// the one before it wrote.
//
// The key is the deck FOLDER, not the file. A plain/By-Rote card keeps its schedule in the
// folder's shared `.anki-schedules.json` sidecar, so saves against two different deck notes
// can still be writes to the same file.

const chains = new Map<string, Promise<unknown>>();

export function queuedByFolder<T>(folder: string, op: () => Promise<T>): Promise<T> {
  const previous = chains.get(folder) ?? Promise.resolve();
  // `then(op, op)` runs it whether the save before it resolved or rejected: one failed
  // write must not strand every write queued behind it.
  const result = previous.then(op, op);
  const settled = result.catch(() => {});
  chains.set(folder, settled);
  void settled.then(() => {
    // Drop the chain once it has drained, so a folder studied once is not kept forever.
    if (chains.get(folder) === settled) chains.delete(folder);
  });
  return result;
}
