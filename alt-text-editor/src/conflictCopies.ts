// Conflict copies left next to a file, by whoever wrote them: ours (EditorPane, when the
// file changed on disk under unsaved typing — "notes.conflict.md", "notes.conflict 2.md"),
// Dropbox ("notes (John's conflicted copy 2024-01-15).md") and Syncthing
// ("notes.sync-conflict-20241015-123456-ABCDEFG.md"). The vault is synced by the user's own
// cloud, so the merge window and the automations have to know all three. iCloud's
// "notes 2.md" reads exactly like a note named so, and isn't taken for a copy.

const OURS_RE = /^(.+)\.conflict(?: \d+)?(\.[^.]+)$/i;
const DROPBOX_RE = /^(.+?) \((?:.*?conflicted copy \d{4}-\d{2}-\d{2}(?:\s*#\d+)?)\)(\.[^.]+)$/i;
const SYNCTHING_RE = /^(.+)\.sync-conflict-\d{8}-\d{6}-[A-Z0-9]{7}(\.[^.]+)$/;

/** The name of the file a conflict copy was made of ("notes.md"), or null for any other name. */
export function conflictOriginalName(name: string): string | null {
  const m = name.match(DROPBOX_RE) ?? name.match(SYNCTHING_RE) ?? name.match(OURS_RE);
  return m ? m[1] + m[2] : null;
}
