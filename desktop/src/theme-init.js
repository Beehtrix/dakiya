// Runs before the first paint (loaded without defer), so a reload never flashes the wrong colours.
// app.js applies the theme again once it loads; keep the palette ids below in step with PALETTES there.
(() => {
  try {
    const pref = localStorage.getItem("fl.theme");
    const dark = pref === "dark" || (pref !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    const mode = dark ? "dark" : "light";
    const ids = dark ? ["paper", "black"] : ["paper", "default"];
    const stored = localStorage.getItem(`fl.palette.${mode}`);
    const palette = ids.includes(stored) ? stored : ids[0];
    const root = document.documentElement;
    root.dataset.theme = mode;
    if (palette === "default") delete root.dataset.palette;
    else root.dataset.palette = palette;
  } catch {
    // Storage unavailable: app.js sets the theme later.
  }
})();
