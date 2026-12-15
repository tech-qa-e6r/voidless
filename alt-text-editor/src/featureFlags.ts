// Features kept in the code but out of the UI.
//
// Flashcards (Anki trainer): no sidebar button, no right-click "Add to Anki", no
// settings section — so nothing reaches the trainer or writes a card. The plugin
// under src/plugins/anki and the decks in the vault are untouched; flip this to
// true and the whole feature comes back.
export const ANKI_ENABLED = false;
