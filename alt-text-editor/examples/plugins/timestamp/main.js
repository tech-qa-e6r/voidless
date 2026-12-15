api.addCommand({
  id: "insert-date",
  name: "Insert Current Date",
  callback: () => {
    api.editor.insertText(new Date().toLocaleDateString('ru-RU'));
  }
});

api.addCommand({
  id: "insert-time",
  name: "Insert Current Time",
  callback: () => {
    api.editor.insertText(new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }));
  }
});
