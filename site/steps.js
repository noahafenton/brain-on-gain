/* On a narrow screen the lesson steps are one row that scrolls sideways (style.css). This keeps the step you're on
   in view: it recenters when that step changes, and leaves the row alone if you've scrolled it yourself. */
(() => {
  const row = document.getElementById("steps");
  let at = null;
  function center(moved) {
    const now = row.querySelector("[aria-current]");
    if (!now || (moved && now.id === at)) return;
    at = now.id;
    row.scrollLeft = now.offsetLeft - (row.clientWidth - now.offsetWidth) / 2;
  }
  new MutationObserver(() => center(true)).observe(row, { childList: true });
  document.fonts?.ready.then(() => center(false)); // the buttons change width when the font arrives
})();
