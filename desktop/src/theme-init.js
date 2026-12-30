// Runs before the first paint (loaded without defer), so a reload never flashes the wrong colours.
// Also migrates legacy `fl.*` localStorage keys to `dk.*` once.
// app.js applies the theme again once it loads; keep the palette ids below in step with PALETTES there.
(() => {
  try {
    const legacy = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith("fl.")) legacy.push(k);
    }
    for (const oldKey of legacy) {
      const newKey = "dk." + oldKey.slice(3);
      if (localStorage.getItem(newKey) === null) {
        const val = localStorage.getItem(oldKey);
        if (val !== null) localStorage.setItem(newKey, val);
      }
      localStorage.removeItem(oldKey);
    }

    const pref = localStorage.getItem("dk.theme");
    const dark = pref === "dark" || (pref !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    const mode = dark ? "dark" : "light";
    const ids = dark ? ["paper", "black"] : ["paper", "default"];
    const stored = localStorage.getItem(`dk.palette.${mode}`);
    const palette = ids.includes(stored) ? stored : ids[0];
    const root = document.documentElement;
    root.dataset.theme = mode;
    if (palette === "default") delete root.dataset.palette;
    else root.dataset.palette = palette;
  } catch {
    // Storage unavailable: app.js sets the theme later.
  }
})();
