/* "Dig deeper": the datasheet-level layer, folded away under a lesson's step (learn.js), and under a meter task or a
   repaired fault (editor.js). A blank line in its text starts a new paragraph, and a paragraph starting "= " is a
   formula, set on its own line. Every page passes its own `fill`, which works out the {formulas} for the circuit on
   show. A lesson's section can end with a question, which the page draws and marks (`ask`). engine/deeper.py checks
   the sections. */
(function (root) {
  const opened = new Set(); // which ones are open, so redrawing the panel doesn't fold them again
  document.addEventListener("toggle", (e) => {
    const k = e.target.dataset?.key;
    if (k) e.target.open ? opened.add(k) : opened.delete(k);
  }, true);

  function body(d, fill) {
    let h = String(d.text).split("\n").filter((t) => t.trim()).map((t) => (t.startsWith("= ") ? `<p class="eq">${fill(t.slice(2))}</p>` : `<p>${fill(t)}</p>`)).join("");
    if (d.table) h += `<div class="scroll"><table><thead><tr>${d.table.head.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>` +
      d.table.rows.map((r) => `<tr>${r.map((c) => `<td>${fill(String(c))}</td>`).join("")}</tr>`).join("") + `</tbody></table></div>`;
    return h;
  }
  root.Deeper = {
    // the sections, folded. `id`: what they belong to on this page; `sources`: the file's list, by key;
    // `ask`: draws a section's question.
    html: (sections, sources, id, fill, ask) => (sections || []).map((d, i) => {
      const key = `${id}/${i}`, from = d.sources.length ? "From: " + d.sources.map((r) => sources[r]).join("; ") : "Our own explanation, worked out on this circuit. It cites no outside source.";
      return `<details class="box deeper" data-key="${key}"${opened.has(key) ? " open" : ""}><summary><span><span class="tag">Dig deeper:</span> ${d.title}${d.question ? ` <span class="hasq">Includes a question</span>` : ""}</span></summary>` +
        `<div class="deep-body" data-i="${i}">${body(d, fill)}</div>${d.question && ask ? ask(d.question) : ""}<p class="sources">${from}</p></details>`;
    }).join(""),
    // work the numbers out again, where they are: they follow the knobs
    update: (el, sections, fill) => el.querySelectorAll(".deep-body").forEach((b) => (b.innerHTML = body(sections[+b.dataset.i], fill))),
  };
})(self);
