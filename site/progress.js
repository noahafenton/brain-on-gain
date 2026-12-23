/* What the visitor has done. Kept in this browser, and also in their account when they're signed in.
   { lessons: { id: { done: true, answered: { stepId: true } } } }
   Lessons once had two depths, so an older record says player and/or engineer instead of done, here or in an
   account. Reading one counts either as done, and its old marks stay in it.
   A repair bench is kept as "repair:<name>": `answered` holds each fault fixed (by its number), and
   `done` is set once they all are. */
(function (root) {
  const KEY = "brainongain.progress";
  let pushing = null;
  function read() {
    try { return merge(JSON.parse(localStorage.getItem(KEY) || "{}")); }
    catch { return { lessons: {} }; }
  }
  function write(p) {
    try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* private browsing: just don't remember */ }
    try { root.dispatchEvent(new Event("progress-changed")); } catch { /* no events here */ } // the lesson list redraws
  }
  function update(change) { const p = read(); change(p); write(p); push(); return p; }
  const lesson = (p, id) => (p.lessons[id] ??= { answered: {} });

  // Two records of progress as one: anything finished in either counts.
  function merge(mine, theirs) {
    const out = { lessons: {} };
    for (const p of [theirs, mine]) {
      for (const [id, l] of Object.entries(p?.lessons || {})) {
        const o = (out.lessons[id] ??= { answered: {} });
        for (const d of ["player", "engineer", "done"]) if (l[d]) o[d] = o.done = true;
        Object.assign(o.answered, l.answered || {});
      }
    }
    return out;
  }

  // Signed in: save to the account a moment after each change (several changes, one request).
  function push() {
    const A = root.Account;
    if (!A?.signedIn()) return;
    clearTimeout(pushing);
    pushing = setTimeout(() => A.api("/progress", { method: "PUT", body: { progress: read() } }).catch(() => {}), 1500);
  }

  // Signed in: fold the account's progress into this browser's, and save the result to both.
  async function sync() {
    const A = root.Account;
    if (!A?.signedIn()) return false;
    const { progress } = await A.api("/progress");
    const both = merge(read(), progress);
    write(both);
    if (JSON.stringify(both) !== JSON.stringify(progress)) await A.api("/progress", { method: "PUT", body: { progress: both } });
    return true;
  }

  root.Progress = {
    read, merge, sync,
    finished: (id) => update((p) => { lesson(p, id).done = true; }),
    answered: (id, step) => update((p) => { lesson(p, id).answered[step] = true; }),
  };
})(typeof self !== "undefined" ? self : this);
