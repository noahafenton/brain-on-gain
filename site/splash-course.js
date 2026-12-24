/* The front page's list of modules and lessons, from lessons/course.json, so it always matches the course map.
   If it can't load, the link to the map that's already on the page stays. */
fetch("lessons/course.json").then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then((plan) => {
  document.getElementById("modules").innerHTML = plan.modules.map((m) => `<article class="box">
    <p class="kind">Module ${m.number}</p><h3>${m.title}</h3><p>${m.summary}</p>
    <ol>${m.lessons.map((l) => `<li>${l.href ? `<a href="${l.href}">${l.title}</a>` : `${l.title} <span class="small">Coming soon</span>`}</li>`).join("")}</ol></article>`).join("");
}).catch(() => {});
