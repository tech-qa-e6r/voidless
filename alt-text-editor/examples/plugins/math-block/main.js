api.registerMarkdownBlock("math", (source, el) => {
  el.style.backgroundColor = "#1a1a1a";
  el.style.borderLeft = "4px solid #4a9eff";
  el.style.padding = "10px";
  el.style.margin = "10px 0";
  el.style.fontFamily = "serif";
  el.style.fontSize = "1.2em";
  el.style.textAlign = "center";
  el.style.color = "#4a9eff";
  
  // Simple "rendering" - wrap in LaTeX-like markers for visual effect
  el.innerText = `$$\\text{ ${source.trim()} }$$`;
});

api.addCommand({
  id: "insert-math-sample",
  name: "Insert Math Block Sample",
  callback: () => {
    api.editor.insertText("\n```math\nE = mc^2\n```\n");
  }
});
