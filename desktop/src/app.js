(() => {
  "use strict";

  const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
  const IS_MAC = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
  const fmtShortcut = (s) =>
    IS_MAC
      ? s
          .replace(/Alt\+F4/g, "⌘Q")
          .replace(/Ctrl\+/g, "⌘")
          .replace(/Alt\+/g, "⌥")
          .replace(/Shift\+/g, "⇧")
      : s;
  const BODY_TYPES = {
    none: "None",
    raw: "Raw (JSON or text)",
    "x-www-form-urlencoded": "x-www-form-urlencoded",
    "form-data": "Form data",
    binary: "Binary (single file)",
  };
  const AUTH_TYPES = { none: "No auth", bearer: "Bearer token", basic: "Basic auth" };
  const ROLES = ["viewer", "editor", "admin"];
  const EDIT_ROLES = ["editor", "admin"];
  const REQUEST_TABS = ["Params", "Headers", "Body", "Auth"];
  const RESPONSE_TABS = ["Body", "Visualize", "Headers"];
  const { MASK, substitute, rowsToText, textToRows, utf8ToBase64, buildRequest } = window.DakiyaRequestUtils;

  const S = {
    me: null,
    workspaces: [],
    workspace: null,
    collections: [],
    collection: null,
    folders: [],
    requests: [],
    environments: [],
    environment: null,
    envVars: [],
    collVars: [],
    draft: null,
    reqTab: "Params",
    resTab: "Body",
    response: null,
    sending: false,
    // Saved responses of the open collection (light rows: id, request, name, status).
    saved: [],
    // The saved response being viewed, or null. Its request state is shown read-only.
    savedView: null,
    // The request state that produced S.response, kept for "Save response".
    lastSent: null,
    collectionOpen: true,
    // Main area: "request" (request builder), "env" (environments and variables) or "admin" (users and roles).
    page: "request",
    // Users and roles page: { tab, users, audit, query, loaded, error }.
    admin: null,
    envScope: null, // { kind: "env", id } or { kind: "collection" }
    envPageVars: [],
    // Inline rename in the tree or the environments list: { kind, id, value, original, focus }.
    renaming: null,
    // Expanded folders ("f12") and requests ("r34"), remembered per collection.
    expanded: new Set(),
    // Autosave of the open request.
    dirty: false,
    saving: false,
    saveError: false,
    // Open requests of this workspace, as tabs: { id, collectionId, name, method, state }.
    // state holds a background tab's draft, response and sub-tabs; null for the active one.
    tabs: [],
  };

  const AUTOSAVE_DELAY_MS = 700;
  const $ = (id) => document.getElementById(id);

  // ---------- Icons (inline SVG, built without innerHTML) ----------

  const ICONS = {
    chevron: "M6 4l4 4-4 4",
    folder: "M1.75 3.25h4.1l1.5 1.5h6.9v8H1.75z",
    file: "M3.25 1.75h6l3.5 3.5v9H3.25zM9.25 1.75v3.5h3.5",
    folderOpen: "M1.75 12.75v-9.5h4.1l1.5 1.5h5.4v1.75M1.75 12.75l1.9-5.5h10.6l-1.9 5.5z",
    collection: "M2.25 3.25h11.5v3H2.25zM3 6.25v6.5h10v-6.5M6.5 8.75h3",
    saved: "M3.25 1.75h6.5l3 3v9.5h-9.5zM9.75 1.75v3h3M5.5 8.5h5M5.5 11h3.5",
    minimize: "M3 8h10",
    maximize: "M3.5 3.5h9v9h-9z",
    restore: "M5.5 5.5V3.5h7v7h-2M3.5 5.5h7v7h-7z",
    close: "M4 4l8 8M12 4l-8 8",
    menu: "M2.5 4h11M2.5 8h11M2.5 12h11",
    sidebar: "M2.25 2.75h11.5v10.5H2.25zM6.25 2.75v10.5",
    sun: "M8 5.25a2.75 2.75 0 1 0 0 5.5a2.75 2.75 0 1 0 0-5.5zM8 1.5V3M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.06 1.06M11.54 11.54l1.06 1.06M3.4 12.6l1.06-1.06M11.54 4.46l1.06-1.06",
    moon: "M13.25 9.75A5.5 5.5 0 0 1 6.25 2.75a5.5 5.5 0 1 0 7 7z",
    copy: "M5.75 5.75h7.5v7.5h-7.5zM3.25 10.25h-.5v-7.5h7.5v.5",
    check: "M3 8.5l3 3 7-7",
    wrap: "M2.5 4h11M2.5 8h9a2 2 0 0 1 0 4H8.5M10 10.5L8.5 12l1.5 1.5M2.5 12h3",
    chart: "M2.5 13.25h11M4 13.25v-4M7 13.25v-8M10 13.25v-5.5M13 13.25v-9.5",
    bulb: "M8 1.75a4.25 4.25 0 0 0-2.5 7.7c.5.4.75.9.75 1.55v.25h3.5V11c0-.65.25-1.15.75-1.55A4.25 4.25 0 0 0 8 1.75zM6.25 13.25h3.5M7 14.75h2",
    palette: "M8 1.75a6.25 6.25 0 1 0 0 12.5c.85 0 1.4-.55 1.4-1.35 0-.38-.14-.72-.36-.98-.2-.24-.32-.54-.32-.87 0-.75.6-1.35 1.35-1.35h1.58A2.6 2.6 0 0 0 14.25 7.1C14.25 4.05 11.45 1.75 8 1.75zM5 7a.75.75 0 1 1 0-1.5A.75.75 0 0 1 5 7zM8 5a.75.75 0 1 1 0-1.5A.75.75 0 0 1 8 5zM11 7a.75.75 0 1 1 0-1.5A.75.75 0 0 1 11 7z",
    server: "M2.25 3.25h11.5v3.5H2.25zM2.25 9.25h11.5v3.5H2.25zM4.75 5h.01M4.75 11h.01",
    plug: "M5.5 2.25v3M10.5 2.25v3M3.5 5.25h9v2.5a4.5 4.5 0 0 1-9 0zM8 12.25v2",
    shield: "M8 1.75L2.75 3.8v4.1c0 3.35 2.25 5.65 5.25 6.6 3-.95 5.25-3.25 5.25-6.6V3.8z",
    download: "M8 2.25v7.5M5 7l3 3 3-3M2.75 12.75h10.5",
    info: "M8 1.75a6.25 6.25 0 1 0 0 12.5 6.25 6.25 0 0 0 0-12.5zM8 7v4M8 4.75h.01",
  };

  function icon(name, cls = "") {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("class", `icon ${cls}`.trim());
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", ICONS[name]);
    svg.append(path);
    return svg;
  }

  // ---------- Tauri bridge ----------

  function invoke(cmd, args) {
    const fn = window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke;
    if (!fn) return Promise.reject(new Error("Open this app with `cargo tauri dev`."));
    return fn(cmd, args);
  }

  // Calls the Dakiya backend through the Rust proxy (which holds the session cookie).
  function api(method, path, body) {
    return invoke("api_call", { call: { method, path, body: body === undefined ? null : body } });
  }

  // ---------- DOM helpers ----------

  // Text is always set with textContent, so server or user text is never parsed as HTML.
  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === "class") node.className = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (key === "value" || typeof value === "boolean") node[key] = value;
      else node.setAttribute(key, value);
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function labelled(text, control) {
    return el("label", { class: "field" }, el("span", { class: "field-label" }, text), control);
  }

  // Grey placeholder rows for lists and pages that are still loading. `widths` are classes (w90, in1...).
  function skeletonRows(widths, cls = "") {
    return el("div", { class: `skel-rows ${cls}`.trim(), "aria-hidden": "true" }, widths.map((w) => el("i", { class: `skel ${w}` })));
  }

  const skeletonCards = (n) => el("div", { class: "skel-rows", "aria-hidden": "true" }, Array.from({ length: n }, () => el("i", { class: "skel skel-card" })));

  function errText(err) {
    if (typeof err === "string") return err;
    return (err && err.message) || String(err);
  }

  let toastTimer;
  function toast(message, kind = "info", ms = 3500) {
    const node = $("toast");
    node.textContent = message;
    node.className = `toast ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.add("hidden"), ms);
  }

  // Runs an async action and shows any error as a toast.
  function run(fn) {
    Promise.resolve()
      .then(fn)
      .catch((err) => toast(errText(err), "error"));
  }

  // ---------- Dialogs ----------

  // `sticky`: a click beside the dialog does not close it (for dialogs where closing has a cost).
  function showDialog(title, content, onClose, { sticky = false } = {}) {
    const backdrop = el("div", { class: "backdrop" });
    // Esc closes the top dialog only. A popover open above it takes Esc first.
    const onKey = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if ($("dialog-root").lastElementChild !== backdrop) return;
      e.preventDefault();
      close();
    };
    const close = () => {
      if (!backdrop.isConnected) return;
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
      if (onClose) onClose();
    };
    document.addEventListener("keydown", onKey);
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop && !sticky) close();
    });
    backdrop.append(
      el(
        "div",
        { class: "dialog", role: "dialog", "aria-modal": "true", "aria-label": title },
        el(
          "div",
          { class: "dialog-head" },
          el("strong", {}, title),
          el("button", { class: "icon-btn", type: "button", title: "Close", "aria-label": "Close", onclick: close }, "×"),
        ),
        content,
      ),
    );
    $("dialog-root").append(backdrop);
    return { close, node: backdrop.firstElementChild };
  }

  function askText(label, initial = "", actionLabel = "Create") {
    return new Promise((resolve) => {
      let done = false;
      let dlg = null;
      const finish = (value) => {
        if (done) return;
        done = true;
        if (dlg) dlg.close();
        resolve(value);
      };
      const input = el("input", { class: "kv-input", value: initial, placeholder: label, spellcheck: false });
      const form = el(
        "form",
        {
          class: "dialog-body",
          onsubmit: (e) => {
            e.preventDefault();
            finish(input.value.trim() || null);
          },
        },
        labelled(label, input),
        el(
          "div",
          { class: "dialog-actions" },
          el("button", { class: "btn-secondary", type: "button", onclick: () => finish(null) }, "Cancel"),
          el("button", { class: "btn-primary", type: "submit" }, actionLabel),
        ),
      );
      dlg = showDialog(label, form, () => finish(null));
      input.focus();
      input.select();
    });
  }

  function confirmAction(message, confirmLabel = "Delete") {
    return new Promise((resolve) => {
      let done = false;
      let dlg = null;
      const finish = (value) => {
        if (done) return;
        done = true;
        if (dlg) dlg.close();
        resolve(value);
      };
      const content = el(
        "div",
        { class: "dialog-body" },
        el("p", {}, message),
        el(
          "div",
          { class: "dialog-actions" },
          el("button", { class: "btn-secondary", type: "button", onclick: () => finish(false) }, "Cancel"),
          el("button", { class: "btn-danger", type: "button", onclick: () => finish(true) }, confirmLabel),
        ),
      );
      dlg = showDialog("Confirm", content, () => finish(false));
    });
  }

  // ---------- Popovers and context menus ----------

  let activePopover = null;

  function closePopover() {
    const p = activePopover;
    if (!p) return;
    activePopover = null;
    if (p.anchor && p.anchor.hasAttribute("aria-expanded")) p.anchor.setAttribute("aria-expanded", "false");
    p.node.remove();
    document.removeEventListener("mousedown", p.onDown, true);
    document.removeEventListener("keydown", p.onKey, true);
    window.removeEventListener("resize", closePopover);
    window.removeEventListener("blur", closePopover);
  }

  // Shows node at (x, y), kept inside the window. Closes on an outside click, Escape, resize or
  // window blur. A click on `anchor` is left to the anchor, so it can toggle the popover.
  function openPopover(node, x, y, anchor = null) {
    closePopover();
    node.classList.add("popover");
    document.body.append(node);
    const box = node.getBoundingClientRect();
    node.style.left = `${Math.max(4, Math.min(x, window.innerWidth - box.width - 4))}px`;
    node.style.top = `${Math.max(4, Math.min(y, window.innerHeight - box.height - 4))}px`;
    const onDown = (e) => {
      if (node.contains(e.target) || (anchor && anchor.contains(e.target))) return;
      closePopover();
    };
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      closePopover();
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", closePopover);
    window.addEventListener("blur", closePopover);
    if (anchor && anchor.hasAttribute("aria-expanded")) anchor.setAttribute("aria-expanded", "true");
    activePopover = { node, anchor, onDown, onKey };
  }

  // items: { label, action, disabled, danger } or "-" for a separator.
  function showMenu(x, y, items, anchor = null) {
    const buttons = [];
    const menu = el(
      "div",
      {
        class: "menu",
        role: "menu",
        onkeydown: (e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          const live = buttons.filter((b) => !b.disabled);
          if (!live.length) return;
          const i = live.indexOf(document.activeElement);
          const next = e.key === "ArrowDown" ? i + 1 : i - 1;
          live[(next + live.length) % live.length].focus();
        },
      },
      items.filter(Boolean).map((item) => {
        if (item === "-") return el("div", { class: "menu-sep", role: "separator" });
        const button = el(
          "button",
          {
            class: "menu-item" + (item.danger ? " danger" : ""),
            type: "button",
            role: "menuitem",
            disabled: !!item.disabled,
            onclick: () => {
              closePopover();
              run(item.action);
            },
          },
          item.checked !== undefined ? el("span", { class: "menu-check" }, item.checked ? "✓" : "") : null,
          el("span", { class: "grow-text" }, item.label),
          item.hint ? el("span", { class: "menu-hint" }, item.hint) : null,
        );
        buttons.push(button);
        return button;
      }),
    );
    openPopover(menu, x, y, anchor);
    const first = buttons.find((b) => !b.disabled);
    if (first) first.focus();
  }

  // Right-click handler for an element: shows its own menu instead of the webview's default one.
  function withMenu(items) {
    return (e) => {
      e.preventDefault();
      e.stopPropagation();
      const list = typeof items === "function" ? items() : items;
      if (list.length) showMenu(e.clientX, e.clientY, list);
    };
  }

  function isTextField(node) {
    if (node instanceof HTMLTextAreaElement) return !node.disabled;
    if (node instanceof HTMLInputElement) {
      return !node.disabled && !["checkbox", "radio", "button", "submit", "file"].includes(node.type);
    }
    return !!(node && node.isContentEditable);
  }

  // Replaces the webview's default menu (Back, Reload, Inspect and so on) everywhere. Editable
  // text fields keep the system menu, which has cut, copy and paste.
  function onContextMenu(e) {
    if (isTextField(e.target)) return;
    e.preventDefault();
    const selected = String(window.getSelection() || "");
    if (selected.trim()) {
      showMenu(e.clientX, e.clientY, [{
        label: "Copy",
        action: async () => {
          await copyText(selected);
          toast("Copied", "ok");
        },
      }]);
    } else if (S.me && S.workspace && e.target.closest && e.target.closest(".sidebar")) {
      showMenu(e.clientX, e.clientY, [{ label: "New…", action: openNewDialog }]);
    } else {
      closePopover();
    }
  }

  // ---------- Permissions ----------

  const isLocal = () => !!(S.me && S.me.is_local);

  const canEditCol = () => !!S.collection && EDIT_ROLES.includes(S.collection.role);
  const canEditWs = () => !!S.workspace && EDIT_ROLES.includes(S.workspace.role);
  const canManageWs = () => !!S.workspace && S.workspace.role === "admin";
  const canManageCol = () => !!S.collection && S.collection.role === "admin";
  const isRO = () => !canEditCol();
  const canEditRole = (role) => EDIT_ROLES.includes(role);

  // ---------- Data loading ----------

  function clone(value) {
    return JSON.parse(JSON.stringify(value ?? []));
  }

  function fromApi(r) {
    const cfg = r.auth_config || {};
    return {
      id: r.id,
      name: r.name,
      method: r.method,
      url: r.url,
      params: clone(r.params),
      headers: clone(r.headers),
      bodyType: r.body_type,
      bodyRaw: r.body_raw || "",
      bodyFields: clone(r.body_fields),
      authType: r.auth_type,
      auth: { token: cfg.token || "", username: cfg.username || "", password: cfg.password || "" },
      folder: r.folder,
    };
  }

  function blankDraft() {
    return {
      id: null,
      name: "New Request",
      method: "GET",
      url: "",
      params: [],
      headers: [],
      // New requests start with a raw (JSON) body, as most bodies are JSON. An empty body is not sent.
      bodyType: "raw",
      bodyRaw: "",
      bodyFields: [],
      authType: "none",
      auth: { token: "", username: "", password: "" },
      folder: null,
    };
  }

  function authConfig(d) {
    if (d.authType === "bearer") return { token: d.auth.token };
    if (d.authType === "basic") return { username: d.auth.username, password: d.auth.password };
    return {};
  }

  function toApi(d) {
    return {
      collection: S.collection.id,
      folder: d.folder || null,
      name: d.name.trim() || "Untitled request",
      method: d.method,
      url: d.url,
      params: d.params,
      headers: d.headers,
      body_type: d.bodyType,
      body_raw: d.bodyRaw,
      body_fields: d.bodyFields,
      auth_type: d.authType,
      auth_config: authConfig(d),
    };
  }

  // Shares made by others show up when this window is focused again (at most every 20 s).
  let lastShareRefresh = 0;
  const wsSig = (list) => JSON.stringify((list || []).map((w) => [w.id, w.name, w.role, w.visibility, !!w.shared_only]));
  const colSig = (list) => JSON.stringify((list || []).map((c) => [c.id, c.name, c.role]));
  async function refreshShares() {
    if (!S.me || !S.workspaces || S.sending || Date.now() - lastShareRefresh < 20000) return;
    lastShareRefresh = Date.now();
    const prevWs = wsSig(S.workspaces);
    const prevCol = colSig(S.collections);
    const list = await api("GET", "/api/workspaces/");
    if (!S.me) return;
    S.workspaces = list;
    let changed = wsSig(list) !== prevWs;
    if (S.workspace) {
      const fresh = list.find((w) => w.id === S.workspace.id);
      if (!fresh) {
        const oldName = S.workspace.name;
        clearTimeout(saveTimer);
        S.workspace = null;
        S.collections = [];
        S.collection = null;
        S.folders = [];
        S.requests = [];
        S.saved = [];
        S.draft = null;
        S.savedView = null;
        S.response = null;
        S.lastSent = null;
        S.environments = [];
        S.environment = null;
        S.envVars = [];
        S.collVars = [];
        S.tabs = [];
        S.dirty = false;
        S.saveError = false;
        S.page = "request";
        toast(`You no longer have access to "${oldName}".`, "error");
        renderAll();
        return;
      }
      const wsId = S.workspace.id;
      S.workspace = fresh;
      await refreshCollections();
      if (!S.me || !S.workspace || S.workspace.id !== wsId) return;
      if (colSig(S.collections) !== prevCol) changed = true;
    }
    if (changed) renderAll();
  }
  window.addEventListener("focus", () => {
    refreshShares().catch(() => {});
    refreshMcpStatus().catch(() => {});
  });

  async function loadWorkspaces(preferId) {
    S.workspaces = await api("GET", "/api/workspaces/");
    const pick = S.workspaces.find((w) => w.id === preferId) || S.workspaces[0] || null;
    await selectWorkspace(pick ? pick.id : null);
    renderAll();
  }

  async function selectWorkspace(id) {
    if (!(await leaveDraft())) return;
    stashActiveTab();
    saveTabs();
    S.workspace = S.workspaces.find((w) => w.id === id) || null;
    const remembered = S.workspace ? loadTabs(S.workspace.id) : { tabs: [], active: null };
    S.tabs = remembered.tabs;
    S.collection = null;
    S.collections = [];
    S.folders = [];
    S.requests = [];
    S.draft = null;
    S.response = null;
    S.environments = [];
    S.environment = null;
    S.envVars = [];
    S.collVars = [];
    if (!S.workspace) return;
    const [collections, environments] = await Promise.all([
      api("GET", `/api/collections/?workspace=${id}`),
      api("GET", `/api/environments/?workspace=${id}`),
    ]);
    S.collections = collections;
    S.environments = environments;
    S.tabs = S.tabs.filter((t) => t.kind === "page" || collections.some((c) => c.id === t.collectionId));
    if (pageTabOf(S.page)) ensurePageTab(pageTabOf(S.page));
    const active = S.tabs.find((t) => t.id === remembered.active);
    if (active) {
      await selectCollection(active.collectionId);
      const row = S.requests.find((r) => r.id === active.id);
      if (row) openRequest(row);
      else S.tabs = S.tabs.filter((t) => t.id !== active.id);
    } else if (collections.length) {
      await selectCollection(collections[0].id);
    }
    saveTabs();
    await syncEnvPage();
  }

  // Keeps the environments page pointing at something that exists after a switch.
  async function syncEnvPage() {
    if (S.page !== "env") return;
    if (!envScopeValid(S.envScope)) S.envScope = defaultEnvScope();
    await loadEnvPageVars();
  }

  async function selectCollection(id) {
    if (!(await leaveDraft())) return;
    stashActiveTab();
    S.collection = S.collections.find((c) => c.id === id) || null;
    S.folders = [];
    S.requests = [];
    S.saved = [];
    S.draft = null;
    S.savedView = null;
    S.response = null;
    S.lastSent = null;
    S.collectionOpen = true;
    S.expanded = loadExpanded(id);
    if (!S.collection) return;
    const [folders, requests, saved] = await Promise.all([
      api("GET", `/api/folders/?collection=${id}`),
      api("GET", `/api/requests/?collection=${id}`),
      api("GET", `/api/saved-responses/?collection=${id}`),
    ]);
    S.folders = folders;
    S.requests = requests;
    S.saved = saved;
    await loadCollVars();
    await syncEnvPage();
  }

  // Expanded folders are a view preference, kept on this machine only.
  function loadExpanded(collectionId) {
    try {
      return new Set(JSON.parse(localStorage.getItem(`dk.expanded.${collectionId}`) || "[]"));
    } catch {
      return new Set();
    }
  }

  function setExpanded(key, open) {
    if (open) S.expanded.add(key);
    else S.expanded.delete(key);
    if (S.collection) {
      localStorage.setItem(`dk.expanded.${S.collection.id}`, JSON.stringify([...S.expanded]));
    }
  }

  // Expands every folder above a folder, so a moved or new item is visible.
  function revealFolder(folderId) {
    let folder = S.folders.find((f) => f.id === folderId);
    while (folder) {
      setExpanded(`f${folder.id}`, true);
      folder = S.folders.find((f) => f.id === folder.parent);
    }
  }

  // ---------- Autosave ----------

  // The open request saves itself a moment after each change, as in Postman's autosave.
  // The sidebar shows name and method changes at once, before the save completes.
  let saveTimer = null;
  let savePromise = null;

  function changed() {
    if (!S.draft || S.savedView || isRO()) return;
    S.dirty = true;
    const row = S.requests.find((r) => r.id === S.draft.id);
    if (row) {
      row.name = S.draft.name.trim() || "Untitled request";
      row.method = S.draft.method;
      row.folder = S.draft.folder;
    }
    renderSidebar();
    renderSaveState();
    renderTabs();
    renderSnippet();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      flushSave().catch(() => {});
    }, AUTOSAVE_DELAY_MS);
  }

  // Saves pending changes now. Safe to call at any time; waits for a save already in flight.
  async function flushSave() {
    clearTimeout(saveTimer);
    if (savePromise) await savePromise.catch(() => {});
    if (!S.draft || !S.dirty || !S.draft.id || isRO()) return;
    const draft = S.draft;
    S.dirty = false;
    S.saving = true;
    renderSaveState();
    savePromise = api("PATCH", `/api/requests/${draft.id}/`, toApi(draft));
    try {
      const saved = await savePromise;
      S.saveError = false;
      // Keep any edits typed while the save was in flight; only refresh the list row.
      const row = S.requests.find((r) => r.id === saved.id);
      if (row) Object.assign(row, saved, S.dirty && S.draft === draft ? { name: row.name, method: row.method } : {});
    } catch (err) {
      if (S.draft === draft) S.dirty = true;
      if (!S.saveError) toast(`Could not save: ${errText(err)}`, "error");
      S.saveError = true;
      throw err;
    } finally {
      savePromise = null;
      S.saving = false;
      renderSaveState();
      renderTabs();
    }
  }

  // Saves before leaving the open request. If saving fails, asks whether to drop the changes.
  async function leaveDraft() {
    try {
      await flushSave();
      return true;
    } catch {
      const leave = await confirmAction(
        `Changes to "${S.draft.name}" could not be saved. Leave without saving them?`,
        "Discard changes",
      );
      if (leave) S.dirty = false;
      return leave;
    }
  }

  function renderSaveState() {
    const node = $("save-state");
    if (!node) return;
    let text = "";
    if (S.draft && !S.savedView && !isRO()) {
      if (S.saving) text = "Saving…";
      else if (S.saveError && S.dirty) text = "Not saved";
      else if (S.dirty) text = "Unsaved";
      else text = "Saved";
    }
    node.textContent = text;
    node.classList.toggle("error-text", S.saveError && S.dirty);
  }

  async function loadCollVars() {
    S.collVars = S.collection ? await api("GET", `/api/variables/?collection=${S.collection.id}`) : [];
  }

  async function loadEnvVars() {
    S.envVars = S.environment ? await api("GET", `/api/variables/?environment=${S.environment.id}`) : [];
  }

  function upsertRequest(saved) {
    const index = S.requests.findIndex((r) => r.id === saved.id);
    if (index >= 0) S.requests[index] = saved;
    else S.requests.push(saved);
  }

  // ---------- Sign-in ----------

  function showLogin() {
    S.me = null;
    setBooting(false);
    localStorage.removeItem("dk.lastUser");
    // Nothing of the previous account stays on screen or in memory.
    clearTimeout(saveTimer);
    for (const t of varTimers.values()) clearTimeout(t);
    varTimers.clear();
    S.admin = null;
    S.fb = null;
    S.an = null;
    S.wsPage = null;
    ROWCLIP = null;
    lineClip = null;
    S.response = null;
    S.savedView = null;
    S.lastSent = null;
    S.page = "request";
    // Nothing of the previous account's workspace stays either (tabs are saved per account).
    S.tabs = [];
    S.workspace = null;
    S.collection = null;
    S.draft = null;
    responseView = null;
    syncPresence();
    // The log may hold another account's requests and responses.
    resetMcpState();
    clearConsole();
    toggleConsole(false);
    closePopover();
    renderTitlebar();
    setWindowTitle(null);
    renderLoginServerBar();
    run(loadServers);
    run(renderRememberedAccounts);
    $("app-view").classList.add("hidden");
    $("servers-view").classList.add("hidden");
    $("login-view").classList.remove("hidden");
    $("login-pass").value = "";
  }

  // True from the first paint until the workspace, collections and last place are loaded after a
  // start or reload: the sidebar and request area show skeletons instead of an empty shell.
  function setBooting(on) {
    S.booting = on;
    $("app-view").classList.toggle("booting", on);
  }

  function showApp() {
    $("login-view").classList.add("hidden");
    $("servers-view").classList.add("hidden");
    $("app-view").classList.remove("hidden");
    renderTitlebar();
  }

  // ---------- Workspace, collection, folder, request actions ----------

  async function createWorkspace(name) {
    const saved = await api("POST", "/api/workspaces/", { name });
    S.workspaces = await api("GET", "/api/workspaces/");
    await selectWorkspace(saved.id);
    renderAll();
    toast(`Workspace "${saved.name}" created`, "ok");
  }

  // Workspace admins only (the server checks too). Renaming keeps everything inside.
  async function renameWorkspace(w) {
    if (w.role !== "admin") throw new Error("Only a workspace admin can rename it.");
    const name = await askText("Workspace name", w.name, "Rename");
    if (!name || name === w.name) return;
    await api("PATCH", `/api/workspaces/${w.id}/`, { name });
    S.workspaces = await api("GET", "/api/workspaces/");
    if (S.workspace && S.workspace.id === w.id) S.workspace = S.workspaces.find((x) => x.id === w.id) || S.workspace;
    renderAll();
    toast(`Renamed to "${name}"`, "ok");
  }

  // Deleting removes every collection, request, environment and variable in it for everyone,
  // so the name must be typed to confirm.
  async function deleteWorkspace(w) {
    if (w.role !== "admin") throw new Error("Only a workspace admin can delete it.");
    const typed = await askText(
      `Type "${w.name}" to delete this workspace and everything in it for everyone. This cannot be undone.`,
      "",
      "Delete workspace",
    );
    if (typed === null) return;
    if (typed !== w.name.trim()) throw new Error("The name did not match. Nothing was deleted.");
    const current = !!S.workspace && S.workspace.id === w.id;
    if (current && !(await leaveDraft())) return;
    await api("DELETE", `/api/workspaces/${w.id}/`);
    forgetTabs(w.id);
    if (current) {
      S.tabs = [];
      closeDraft();
      S.workspace = null;
      S.page = "request";
      await loadWorkspaces(null);
    } else {
      S.workspaces = await api("GET", "/api/workspaces/");
      renderAll();
    }
    toast(`Workspace "${w.name}" deleted`, "ok");
  }

  async function switchWorkspace(id) {
    if (S.workspace && S.workspace.id === id) return;
    await selectWorkspace(id);
    renderAll();
  }

  // Loads a collection's folders and requests if it is not the open one.
  async function ensureCollection(id) {
    if (!S.collection || S.collection.id !== id) await selectCollection(id);
  }

  async function refreshCollections() {
    S.collections = await api("GET", `/api/collections/?workspace=${S.workspace.id}`);
    if (S.collection) S.collection = S.collections.find((c) => c.id === S.collection.id) || null;
  }

  // Windows-style default names: "New Folder", "New Folder (1)", "New Folder (2)", ...
  function uniqueName(base, names) {
    const taken = new Set(names.map((n) => n.trim().toLowerCase()));
    if (!taken.has(base.toLowerCase())) return base;
    for (let n = 1; ; n += 1) {
      const candidate = `${base} (${n})`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
  }

  // Creates the collection straight away and opens its name for editing in the tree.
  async function newCollection() {
    if (!canEditWs()) throw new Error("You need editor access on this workspace to create collections.");
    if (!(await leaveDraft())) return;
    const name = uniqueName("Untitled Collection", S.collections.map((c) => c.name));
    const saved = await api("POST", "/api/collections/", { workspace: S.workspace.id, name });
    await refreshCollections();
    await selectCollection(saved.id);
    S.page = "request";
    startRename("collection", saved.id, saved.name);
  }

  function renameCollection(c) {
    startRename("collection", c.id, c.name);
  }

  async function deleteCollection(c) {
    const ok = await confirmAction(
      `Delete collection "${c.name}" with all its folders, requests and variables? This cannot be undone.`,
    );
    if (!ok) return;
    await api("DELETE", `/api/collections/${c.id}/`);
    const wasOpen = !!S.collection && S.collection.id === c.id;
    const closed = removeTabs((t) => t.collectionId === c.id);
    await refreshCollections();
    if (wasOpen) await selectCollection(S.collections[0] ? S.collections[0].id : null);
    await openNeighbourTab(closed);
    renderAll();
  }

  // Creates the folder straight away and opens its name for editing in the tree.
  async function newFolder(collectionId = S.collection && S.collection.id, parentId = null) {
    if (!collectionId) throw new Error("Create a collection first.");
    await ensureCollection(collectionId);
    if (!canEditCol()) {
      renderAll();
      throw new Error("You need editor access to add folders.");
    }
    const siblings = S.folders.filter((f) => (f.parent || null) === (parentId || null)).map((f) => f.name);
    const saved = await api("POST", "/api/folders/", {
      collection: S.collection.id,
      parent: parentId,
      name: uniqueName("New Folder", siblings),
      position: S.folders.length,
    });
    S.folders.push(saved);
    S.collectionOpen = true;
    S.page = "request";
    if (parentId) revealFolder(parentId);
    startRename("folder", saved.id, saved.name);
  }

  function renameFolder(folder) {
    if (folder.parent) revealFolder(folder.parent);
    startRename("folder", folder.id, folder.name);
  }

  // A folder and every folder inside it, at any depth.
  function folderSubtree(folderId) {
    const ids = new Set([folderId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of S.folders) {
        if (f.parent && ids.has(f.parent) && !ids.has(f.id)) {
          ids.add(f.id);
          grew = true;
        }
      }
    }
    return ids;
  }

  async function deleteFolder(folder) {
    const ids = folderSubtree(folder.id);
    const requests = S.requests.filter((r) => ids.has(r.folder)).length;
    const folders = ids.size - 1;
    const parts = [];
    if (folders) parts.push(`${folders} folder${folders === 1 ? "" : "s"}`);
    if (requests) parts.push(`${requests} request${requests === 1 ? "" : "s"}`);
    const warning = parts.length
      ? `Delete folder "${folder.name}" and the ${parts.join(" and ")} inside it? This cannot be undone.`
      : `Delete folder "${folder.name}"?`;
    if (!(await confirmAction(warning))) return;
    await api("DELETE", `/api/folders/${folder.id}/`);
    const goneRequests = new Set(S.requests.filter((r) => ids.has(r.folder)).map((r) => r.id));
    S.folders = S.folders.filter((f) => !ids.has(f.id));
    S.requests = S.requests.filter((r) => !goneRequests.has(r.id));
    S.saved = S.saved.filter((x) => !goneRequests.has(x.request));
    if (S.draft && goneRequests.has(S.draft.id)) closeDraft();
    await openNeighbourTab(removeTabs((t) => goneRequests.has(t.id)));
    renderAll();
  }

  // Moves a request into a folder (or to the collection root when folderId is null).
  async function moveRequest(requestId, folderId) {
    const row = S.requests.find((r) => r.id === requestId);
    if (!row || row.folder === folderId) return;
    const previous = row.folder;
    row.folder = folderId;
    if (S.draft && S.draft.id === requestId) S.draft.folder = folderId;
    if (folderId) revealFolder(folderId);
    renderAll();
    try {
      const saved = await api("PATCH", `/api/requests/${requestId}/`, { folder: folderId });
      Object.assign(row, saved, S.draft && S.draft.id === requestId ? { name: row.name, method: row.method } : {});
    } catch (err) {
      row.folder = previous;
      if (S.draft && S.draft.id === requestId) S.draft.folder = previous;
      renderAll();
      throw err;
    }
  }

  async function moveFolder(folderId, parentId) {
    const folder = S.folders.find((f) => f.id === folderId);
    if (!folder || folder.parent === parentId) return;
    if (parentId && folderSubtree(folderId).has(parentId)) throw new Error("A folder cannot go inside itself.");
    const saved = await api("PATCH", `/api/folders/${folderId}/`, { parent: parentId });
    S.folders = S.folders.map((f) => (f.id === saved.id ? saved : f));
    if (parentId) revealFolder(parentId);
    renderAll();
  }

  function closeDraft() {
    clearTimeout(saveTimer);
    S.draft = null;
    S.savedView = null;
    S.response = null;
    S.lastSent = null;
    S.dirty = false;
    S.saveError = false;
  }

  // Opens a request of the open collection in its tab (a new tab after the current one if needed).
  // A background tab comes back with its response and sub-tab; its edits come back too unless
  // the request changed since (for example renamed from the sidebar).
  function openRequest(request) {
    stashActiveTab();
    if (MCP.conflict && String(MCP.conflict.requestId) !== String(request.id)) {
      MCP.conflict = null;
    }
    S.page = "request";
    let tab = S.tabs.find((t) => t.id === request.id);
    if (!tab) {
      tab = { id: request.id, collectionId: S.collection ? S.collection.id : request.collection, name: request.name, method: request.method, state: null };
      const at = S.draft ? S.tabs.findIndex((t) => t.id === S.draft.id) : -1;
      S.tabs.splice(at >= 0 ? at + 1 : S.tabs.length, 0, tab);
    }
    const st = tab.state;
    tab.state = null;
    S.draft = st && st.updatedAt === request.updated_at ? st.draft : fromApi(request);
    S.response = st ? st.response : null;
    S.lastSent = st ? st.lastSent : null;
    if (st) {
      S.reqTab = st.reqTab;
      S.resTab = st.resTab;
    }
    S.savedView = null;
    S.dirty = false;
    S.saveError = false;
    saveTabs();
  }

  // ---------- Request tabs ----------

  function tabsKey(workspaceId) {
    return S.me ? `dk.tabs.${S.me.username}.${workspaceId}` : null;
  }

  function loadTabs(workspaceId) {
    try {
      const data = JSON.parse(localStorage.getItem(tabsKey(workspaceId)) || "{}");
      const tabs = (Array.isArray(data.tabs) ? data.tabs : [])
        .filter((t) => t && ((Number.isInteger(t.id) && Number.isInteger(t.collectionId)) || (t.page === true && pageDef(t.id))))
        .slice(0, 50)
        .map((t) =>
          t.page === true
            ? { id: t.id, kind: "page", name: String(t.name || pageDef(t.id).name), state: null }
            : { id: t.id, collectionId: t.collectionId, name: String(t.name || ""), method: String(t.method || "GET"), state: null },
        );
      return { tabs, active: Number.isInteger(data.active) ? data.active : null };
    } catch {
      return { tabs: [], active: null };
    }
  }

  // Only ids and labels are kept on disk; drafts and responses stay in memory.
  function saveTabs() {
    const key = S.workspace && tabsKey(S.workspace.id);
    if (!key) return;
    const active = S.draft && S.tabs.some((t) => t.id === S.draft.id) ? S.draft.id : null;
    localStorage.setItem(
      key,
      JSON.stringify({
        active,
        // Page tabs (environments, settings, feedback) are kept too, so a reload (Ctrl+R) or restart brings them back.
        tabs: S.tabs.map((t) =>
          t.kind === "page" ? { id: t.id, page: true, name: t.name } : { id: t.id, collectionId: t.collectionId, name: t.name, method: t.method },
        ),
      }),
    );
  }

  function forgetTabs(workspaceId) {
    const key = tabsKey(workspaceId);
    if (key) localStorage.removeItem(key);
  }

  // Keeps the open request's state in its tab, before another request replaces it on screen.
  function stashActiveTab() {
    if (!S.draft) return;
    const tab = S.tabs.find((t) => t.id === S.draft.id);
    if (!tab) return;
    const row = S.requests.find((r) => r.id === S.draft.id);
    tab.name = S.draft.name.trim() || "Untitled request";
    tab.method = S.draft.method;
    tab.state = {
      draft: S.draft,
      updatedAt: row ? row.updated_at : null,
      response: S.response,
      lastSent: S.lastSent,
      reqTab: S.reqTab,
      resTab: S.resTab,
    };
  }

  const activeTabId = () => {
    const pageTab = pageTabOf(S.page);
    if (pageTab) return S.tabs.some((t) => t.id === pageTab) ? pageTab : null;
    if (S.page !== "request") return null;
    return S.draft && S.tabs.some((t) => t.id === S.draft.id) ? S.draft.id : null;
  };

  async function activateTab(id) {
    const tab = S.tabs.find((t) => t.id === id);
    if (!tab) return;
    if (tab.kind === "page") return pageDef(id).open();
    if (S.draft && S.draft.id === id) {
      if (S.savedView || S.page !== "request") {
        S.savedView = null;
        S.page = "request";
        renderAll();
      }
      return;
    }
    if (!(await leaveDraft())) return;
    if (!S.collection || S.collection.id !== tab.collectionId) {
      if (!S.collections.some((c) => c.id === tab.collectionId)) {
        removeTabs((t) => t.id === id);
        renderAll();
        throw new Error("That request's collection is no longer available.");
      }
      await selectCollection(tab.collectionId);
    }
    const row = S.requests.find((r) => r.id === id);
    if (!row) {
      removeTabs((t) => t.id === id);
      renderAll();
      throw new Error(`"${tab.name}" no longer exists.`);
    }
    if (row.folder) revealFolder(row.folder);
    openRequest(row);
    renderAll();
  }

  // Removes tabs; returns the index the active tab had if it was removed, else -1.
  function removeTabs(predicate) {
    const active = activeTabId();
    const index = S.tabs.findIndex((t) => t.id === active);
    const removedActive = index >= 0 && predicate(S.tabs[index]);
    S.tabs = S.tabs.filter((t) => !predicate(t));
    saveTabs();
    return removedActive ? index : -1;
  }

  async function openNeighbourTab(index) {
    if (index < 0 || !S.tabs.length || (S.draft && S.tabs.some((t) => t.id === S.draft.id))) return;
    const next = S.tabs[Math.min(index, S.tabs.length - 1)];
    await activateTab(next.id).catch((err) => toast(errText(err), "error"));
  }

  async function closeTab(id) {
    if (pageDef(id)) {
      const wasActive = activeTabId() === id;
      removeTabs((t) => t.id === id);
      if (wasActive) {
        S.page = "request";
        // Back to the request that was open, or the next tab.
        if (!S.draft && S.tabs.length) await activateTab(S.tabs[S.tabs.length - 1].id).catch(() => {});
      }
      renderAll();
      return;
    }
    const isActive = activeTabId() === id;
    if (isActive && !(await leaveDraft())) return;
    const index = removeTabs((t) => t.id === id);
    if (isActive) {
      closeDraft();
      await openNeighbourTab(index);
    }
    renderAll();
  }

  async function closeTabs(keepId) {
    if (activeTabId() !== keepId && !(await leaveDraft())) return;
    const index = removeTabs((t) => t.id !== keepId);
    const onPage = pageTabOf(S.page);
    if (onPage && keepId !== onPage) S.page = "request";
    if (index >= 0 && !pageDef(keepId)) closeDraft();
    if (keepId && activeTabId() !== keepId) await activateTab(keepId);
    renderAll();
  }

  function cycleTab(step) {
    if (!S.tabs.length) return;
    const i = S.tabs.findIndex((t) => t.id === activeTabId());
    const next = S.tabs[(i + step + S.tabs.length) % S.tabs.length];
    run(() => activateTab(next.id));
  }

  function renderTabs() {
    const strip = $("req-tabs");
    const active = activeTabId();
    strip.classList.toggle("hidden", !S.tabs.length);
    strip.replaceChildren(
      ...S.tabs.map((t) => {
        const isActive = t.id === active;
        const page = t.kind === "page";
        const live = isActive && !page;
        const name = live ? S.draft.name.trim() || "Untitled request" : t.name;
        const method = live ? S.draft.method : t.method;
        const col = S.collections.find((c) => c.id === t.collectionId);
        const unsaved = live && (S.dirty || S.saving);
        const node = el(
          "div",
          {
            class: "req-tab" + (isActive ? " active" : ""),
            role: "tab",
            tabindex: "0",
            "aria-selected": String(isActive),
            title: col ? `${name}\n${col.name}` : name,
            onclick: () => run(() => activateTab(t.id)),
            onkeydown: (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                run(() => activateTab(t.id));
              }
            },
            onauxclick: (e) => {
              if (e.button === 1) {
                e.preventDefault();
                run(() => closeTab(t.id));
              }
            },
            onmousedown: (e) => {
              if (e.button === 1) e.preventDefault();
            },
            oncontextmenu: withMenu(() => [
              { label: "Close", hint: fmtShortcut("Ctrl+W"), action: () => closeTab(t.id) },
              { label: "Close other tabs", disabled: S.tabs.length < 2, action: () => closeTabs(t.id) },
              { label: "Close all tabs", action: () => closeTabs(null) },
            ]),
          },
          page
            ? el("span", { class: "req-tab-icon", "aria-hidden": "true" }, pageDef(t.id) ? pageDef(t.id).icon : "")
            : el("span", { class: `method-tag m-${method}` }, method === "DELETE" ? "DEL" : method === "OPTIONS" ? "OPT" : method),
          el("span", { class: "req-tab-name" }, name),
          el(
            "button",
            {
              class: "req-tab-close" + (unsaved ? " unsaved" : ""),
              type: "button",
              title: unsaved ? "Saving… Close" : `Close (${fmtShortcut("Ctrl+W")})`,
              "aria-label": `Close ${name}`,
              onclick: (e) => {
                e.stopPropagation();
                run(() => closeTab(t.id));
              },
            },
            icon("close"),
          ),
        );
        return node;
      }),
    );
    const current = strip.querySelector(".req-tab.active");
    if (current) current.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  async function goToRequest(request) {
    if (S.draft && S.draft.id === request.id) {
      // Same request (for example back from a saved response): keep its live state.
      if (!S.savedView && S.page === "request") return;
      S.savedView = null;
      S.page = "request";
      renderAll();
      return;
    }
    if (!(await leaveDraft())) return;
    openRequest(request);
    renderAll();
  }

  async function newRequest(collectionId = S.collection && S.collection.id, folderId = null) {
    if (!collectionId) throw new Error("Create a collection first.");
    if (!(await leaveDraft())) return;
    await ensureCollection(collectionId);
    if (!canEditCol()) {
      renderAll();
      throw new Error("You need editor access to add requests.");
    }
    const draft = blankDraft();
    draft.folder = folderId;
    const saved = await api("POST", "/api/requests/", { ...toApi(draft), position: S.requests.length });
    upsertRequest(saved);
    if (folderId) revealFolder(folderId);
    openRequest(saved);
    S.reqTab = "Params";
    renderAll();
    $("url").focus();
  }

  function renameRequest(r) {
    if (r.folder) revealFolder(r.folder);
    startRename("request", r.id, r.name);
  }

  async function duplicateRequest(r) {
    if (!canEditCol()) throw new Error("You need editor access to duplicate requests.");
    if (!(await leaveDraft())) return;
    const source = S.draft && S.draft.id === r.id ? S.draft : fromApi(r);
    const copy = { ...source, name: `${source.name} copy` };
    const saved = await api("POST", "/api/requests/", { ...toApi(copy), position: S.requests.length });
    upsertRequest(saved);
    openRequest(saved);
    renderAll();
  }

  async function deleteRequest(r) {
    if (!canEditCol()) throw new Error("You need editor access to delete requests.");
    const count = S.saved.filter((x) => x.request === r.id).length;
    const extra = count ? ` Its ${count} saved response${count === 1 ? "" : "s"} will go too.` : "";
    if (!(await confirmAction(`Delete "${r.name}"?${extra} This cannot be undone.`))) return;
    if (S.draft && S.draft.id === r.id) clearTimeout(saveTimer);
    await api("DELETE", `/api/requests/${r.id}/`);
    S.requests = S.requests.filter((x) => x.id !== r.id);
    S.saved = S.saved.filter((x) => x.request !== r.id);
    if (S.draft && S.draft.id === r.id) closeDraft();
    await openNeighbourTab(removeTabs((t) => t.id === r.id));
    renderAll();
  }

  // ---------- Saved responses ----------

  // The request fields kept with a saved response. Auth credentials are left out on purpose.
  function snapshotOf(d) {
    return {
      method: d.method,
      url: d.url,
      params: clone(d.params),
      headers: clone(d.headers),
      body_type: d.bodyType,
      body_raw: d.bodyRaw,
      body_fields: clone(d.bodyFields),
      auth_type: d.authType,
    };
  }

  async function saveResponse() {
    const r = S.response;
    if (!S.draft || !S.lastSent || !r || r.error) return;
    if (!canEditCol()) throw new Error("You need editor access to save responses.");
    const name = await askText("Name this response", `${r.status} ${r.statusText}`.trim(), "Save");
    if (!name) return;
    const saved = await api("POST", "/api/saved-responses/", {
      request: S.draft.id,
      name,
      request_snapshot: S.lastSent,
      status: r.status,
      status_text: r.statusText || "",
      headers: r.headers,
      body: r.body,
      duration_ms: r.durationMs,
      size_bytes: r.sizeBytes,
    });
    S.saved.push({ id: saved.id, request: saved.request, name: saved.name, status: saved.status });
    setExpanded(`r${S.draft.id}`, true);
    toast("Response saved", "ok");
    renderSidebar();
  }

  // A new request with the method, URL, params, headers and body a saved response was sent with,
  // in the same folder as the original. Saved responses keep no credentials, so the auth settings
  // come from the original request when it still uses the same auth type.
  async function newRequestFromSaved(row) {
    if (!canEditCol()) throw new Error("You need editor access to create requests.");
    const original = S.requests.find((r) => r.id === row.request);
    if (!original) throw new Error("The original request no longer exists.");
    if (!(await leaveDraft())) return;
    const full = await api("GET", `/api/saved-responses/${row.id}/`);
    const snap = full.request_snapshot || {};
    const base = S.draft && S.draft.id === original.id && !S.savedView ? S.draft : fromApi(original);
    const authType = snap.auth_type || "none";
    const draft = {
      ...fromApi({
        ...original,
        method: snap.method || original.method,
        url: snap.url ?? "",
        params: snap.params || [],
        headers: snap.headers || [],
        body_type: snap.body_type || "none",
        body_raw: snap.body_raw || "",
        body_fields: snap.body_fields || [],
        auth_type: authType,
        auth_config: {},
      }),
      auth: authType === base.authType ? { ...base.auth } : { token: "", username: "", password: "" },
      name: uniqueName(original.name, S.requests.map((r) => r.name)),
      folder: original.folder,
    };
    const created = await api("POST", "/api/requests/", { ...toApi(draft), position: S.requests.length });
    upsertRequest(created);
    S.savedView = null;
    openRequest(created);
    if (created.folder) revealFolder(created.folder);
    renderAll();
    toast(`Created "${created.name}" from ${row.name}`, "ok");
    // Ready to rename, like a new file in Windows.
    $("req-name").focus();
    $("req-name").select();
  }

  async function openSaved(row) {
    const request = S.requests.find((r) => r.id === row.request);
    if (!request) return;
    if (!S.draft || S.draft.id !== request.id) {
      if (!(await leaveDraft())) return;
      openRequest(request);
    } else {
      await flushSave().catch(() => {});
    }
    const full = await api("GET", `/api/saved-responses/${row.id}/`);
    const snap = full.request_snapshot || {};
    const draft = fromApi({
      ...request,
      method: snap.method || request.method,
      url: snap.url ?? "",
      params: snap.params || [],
      headers: snap.headers || [],
      body_type: snap.body_type || "none",
      body_raw: snap.body_raw || "",
      body_fields: snap.body_fields || [],
      auth_type: snap.auth_type || "none",
      auth_config: {},
    });
    S.page = "request";
    S.savedView = {
      id: full.id,
      name: full.name,
      createdBy: full.created_by,
      createdAt: full.created_at,
      draft,
      response: {
        status: full.status,
        statusText: full.status_text,
        headers: full.headers || [],
        body: full.body,
        durationMs: full.duration_ms,
        sizeBytes: full.size_bytes,
      },
    };
    renderAll();
  }

  function renameSaved(row) {
    const request = S.requests.find((r) => r.id === row.request);
    if (request && request.folder) revealFolder(request.folder);
    setExpanded(`r${row.request}`, true);
    startRename("saved", row.id, row.name);
  }

  // ---------- Inline rename (tree and environments list) ----------

  function startRename(kind, id, value) {
    S.renaming = { kind, id, value, original: value, focus: true };
    renderAll();
  }

  const isRenaming = (kind, id) => !!S.renaming && S.renaming.kind === kind && S.renaming.id === id;

  // Like renaming a file in Windows: the name is selected, Enter or clicking away keeps it,
  // Esc keeps the old name.
  function renameField() {
    const r = S.renaming;
    const input = el("input", {
      class: "inline-rename",
      value: r.value,
      spellcheck: false,
      autocomplete: "off",
      "aria-label": "Name",
      oninput: (e) => {
        r.value = e.target.value;
      },
      onkeydown: (e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          finishRename(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finishRename(false);
        }
      },
      onblur: () => {
        if (input.isConnected) finishRename(true);
      },
      onclick: (e) => e.stopPropagation(),
      onmousedown: (e) => e.stopPropagation(),
    });
    if (r.focus) {
      r.focus = false;
      requestAnimationFrame(() => {
        input.focus();
        input.select();
      });
    }
    return input;
  }

  // A tree or list label, or the rename field when this item is being renamed.
  function nameLabel(kind, id, text) {
    return isRenaming(kind, id) ? renameField() : el("span", { class: "grow-text" }, text);
  }

  function finishRename(commit) {
    const r = S.renaming;
    if (!r) return;
    S.renaming = null;
    const name = r.value.trim();
    if (commit && name && name !== r.original) {
      run(() => commitRename(r.kind, r.id, name));
    } else {
      renderAll();
    }
  }

  async function commitRename(kind, id, name) {
    if (kind === "collection") {
      await api("PATCH", `/api/collections/${id}/`, { name });
      await refreshCollections();
    } else if (kind === "folder") {
      const saved = await api("PATCH", `/api/folders/${id}/`, { name });
      S.folders = S.folders.map((f) => (f.id === saved.id ? saved : f));
    } else if (kind === "request") {
      if (S.draft && S.draft.id === id && !isRO()) {
        // The open request saves through autosave, so the two never race.
        S.draft.name = name;
        changed();
      } else {
        upsertRequest(await api("PATCH", `/api/requests/${id}/`, { name }));
      }
    } else if (kind === "saved") {
      const saved = await api("PATCH", `/api/saved-responses/${id}/`, { name });
      const row = S.saved.find((x) => x.id === id);
      if (row) row.name = saved.name;
      if (S.savedView && S.savedView.id === id) S.savedView.name = saved.name;
    } else if (kind === "environment") {
      await api("PATCH", `/api/environments/${id}/`, { name });
      await refreshEnvironments();
    }
    renderAll();
  }

  async function deleteSaved(row) {
    if (!(await confirmAction(`Delete saved response "${row.name}"?`))) return;
    await api("DELETE", `/api/saved-responses/${row.id}/`);
    S.saved = S.saved.filter((x) => x.id !== row.id);
    if (S.savedView && S.savedView.id === row.id) S.savedView = null;
    renderAll();
  }

  function promptCreateWorkspace() {
    const input = el("input", { class: "kv-input", placeholder: "Workspace name", maxlength: 100 });
    const err = el("div", { class: "error-text" });
    let dlg = null;
    const submit = async (e) => {
      e.preventDefault();
      const name = input.value.trim();
      if (!name) {
        err.textContent = "Enter a workspace name.";
        input.focus();
        return;
      }
      err.textContent = "";
      try {
        await createWorkspace(name);
        dlg.close();
      } catch (ex) {
        err.textContent = errText(ex);
      }
    };
    const form = el(
      "form",
      { class: "dialog-body", onsubmit: submit },
      el("label", { class: "field" }, el("span", { class: "field-label" }, "Name"), input),
      err,
      el(
        "div",
        { class: "dialog-actions" },
        el("button", { class: "btn-secondary", type: "button", onclick: () => dlg.close() }, "Cancel"),
        el("button", { class: "btn-primary", type: "submit" }, "Create workspace"),
      ),
    );
    dlg = showDialog("New workspace", form);
    input.focus();
  }

  function openNewMenu() {
    const anchor = $("new-btn");
    if (activePopover && activePopover.anchor === anchor) return closePopover();
    const rect = anchor.getBoundingClientRect();
    const hasWs = !!S.workspace;
    const hasCol = !!S.collection;
    const editWs = hasWs && canEditWs();
    const editCol = hasCol && canEditCol();
    const colHint = !hasWs ? "No workspace" : !hasCol ? "No collection" : !canEditCol() ? "Read-only" : S.collection.name;
    const wsHint = !hasWs ? "No workspace" : !canEditWs() ? "Read-only" : S.workspace.name;
    showMenu(
      rect.left,
      rect.bottom + 4,
      [
        { label: "New Request", hint: colHint, disabled: !editCol, action: () => newRequest() },
        { label: "New Folder", hint: colHint, disabled: !editCol, action: () => newFolder() },
        { label: "New Collection", hint: wsHint, disabled: !editWs, action: newCollection },
        "-",
        {
          label: "New Environment",
          hint: wsHint,
          disabled: !editWs,
          action: async () => {
            await openEnvironmentsPage();
            await newEnvironment();
          },
        },
        { label: "New Workspace…", disabled: !S.me, action: promptCreateWorkspace },
      ],
      anchor,
    );
  }

  // ---------- "New" dialog and workspace picker ----------

  function openNewDialog() {
    if (!S.workspace) return toast("Create a workspace first, from the workspace menu.", "error");
    const colNote = !S.collection
      ? "Create a collection first"
      : !canEditCol()
        ? "Needs editor access"
        : `In ${S.collection.name}`;
    const choices = [
      {
        icon: "HTTP",
        title: "HTTP Request",
        desc: colNote,
        disabled: !S.collection || !canEditCol(),
        action: () => newRequest(),
      },
      {
        icon: "▤",
        title: "Collection",
        desc: canEditWs() ? "Group related requests" : "Needs editor access",
        disabled: !canEditWs(),
        action: newCollection,
      },
      {
        icon: "▸",
        title: "Folder",
        desc: colNote,
        disabled: !S.collection || !canEditCol(),
        action: () => newFolder(),
      },
    ];
    let dlg = null;
    const grid = el(
      "div",
      { class: "new-grid" },
      choices.map((c) =>
        el(
          "button",
          {
            class: "new-card",
            type: "button",
            disabled: c.disabled,
            onclick: () => {
              dlg.close();
              run(c.action);
            },
          },
          el("span", { class: "new-icon" }, c.icon),
          el("strong", {}, c.title),
          el("span", { class: "new-desc" }, c.desc),
        ),
      ),
    );
    dlg = showDialog("Create new", el("div", { class: "dialog-body" }, grid));
    const first = grid.querySelector("button:not(:disabled)");
    if (first) first.focus();
  }

  function openWorkspacePicker() {
    const anchor = $("workspace-picker");
    if (activePopover && activePopover.anchor === anchor) return closePopover();

    const input = el("input", {
      class: "kv-input",
      placeholder: "Search or create a workspace",
      spellcheck: false,
      autocomplete: "off",
      "aria-label": "Search workspaces",
    });
    const list = el("div", { class: "picker-list", role: "listbox" });
    let options = [];
    let active = 0;

    const highlight = () => {
      [...list.children].forEach((node, i) => node.classList.toggle("active", i === active));
      const node = list.children[active];
      if (node) node.scrollIntoView({ block: "nearest" });
    };
    const choose = (i) => {
      const option = options[i];
      if (!option) return;
      closePopover();
      run(option.pick);
    };
    const draw = () => {
      const query = input.value.trim();
      const q = query.toLowerCase();
      options = S.workspaces
        .filter((w) => w.name.toLowerCase().includes(q))
        .map((w) => ({
          label: w.name,
          shared: !!w.shared_only,
          current: !!S.workspace && w.id === S.workspace.id,
          pick: () => switchWorkspace(w.id),
          ws: w,
        }));
      if (query && !S.workspaces.some((w) => w.name.toLowerCase() === q)) {
        options.push({ label: `Create workspace "${query}"`, create: true, pick: () => createWorkspace(query) });
      }
      active = query ? 0 : Math.max(0, options.findIndex((o) => o.current));
      list.replaceChildren(
        ...(options.length
          ? options.map((o, i) =>
              el(
                "button",
                {
                  class: "picker-item" + (o.create ? " create" : ""),
                  type: "button",
                  role: "option",
                  tabindex: "-1",
                  "aria-selected": String(o.current === true),
                  onmousemove: () => {
                    if (active === i) return;
                    active = i;
                    highlight();
                  },
                  onclick: () => choose(i),
                  oncontextmenu: o.ws ? (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    wsMenu(o.ws, e.clientX, e.clientY);
                  } : null,
                },
                o.create ? el("span", { class: "picker-plus" }, "+") : null,
                el("span", { class: "grow-text" }, o.label),
                o.shared ? el("span", { class: "share-tag" }, "Shared with you") : null,
                o.current ? el("span", { class: "picker-check" }, "✓") : null,
                o.ws && o.ws.role === "admin"
                  ? el(
                      "span",
                      {
                        class: "picker-more",
                        role: "button",
                        title: "Rename or delete",
                        "aria-label": `More actions for ${o.label}`,
                        onclick: (e) => {
                          e.stopPropagation();
                          const r = e.currentTarget.getBoundingClientRect();
                          wsMenu(o.ws, r.left, r.bottom + 2);
                        },
                      },
                      "⋯",
                    )
                  : null,
              ),
            )
          : [el("p", { class: "muted pad" }, "Type a name to create your first workspace.")]),
      );
      highlight();
    };

    input.addEventListener("input", draw);
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!options.length) return;
        active = (active + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
        highlight();
      } else if (e.key === "Enter") {
        e.preventDefault();
        choose(active);
      }
    });

    // Rename and delete close the picker first, so their dialogs sit on top.
    const wsMenu = (w, x, y) => {
      const admin = w.role === "admin";
      closePopover();
      showMenu(x, y, [
        { label: "Open", action: () => switchWorkspace(w.id) },
        "-",
        { label: "Rename…", disabled: !admin, action: () => renameWorkspace(w) },
        { label: "Delete…", danger: true, disabled: !admin, action: () => deleteWorkspace(w) },
      ]);
    };

    const rect = anchor.getBoundingClientRect();
    const node = el("div", { class: "picker" }, input, list);
    node.style.width = `${Math.max(rect.width, 320)}px`;
    openPopover(node, rect.left, rect.bottom + 4, anchor);
    draw();
    input.focus();
  }

  async function saveDraft() {
    if (!S.draft || S.savedView || isRO()) return;
    S.dirty = true;
    await flushSave();
    toast("Saved", "ok");
  }

  async function deleteDraft() {
    if (!S.draft || !S.draft.id) return;
    await deleteRequest(S.draft);
  }

  // ---------- Variables ----------

  // Environment values override collection values, the same precedence as Postman.
  function variableMap() {
    const map = {};
    for (const v of S.collVars) map[v.key] = v.value;
    for (const v of S.envVars) map[v.key] = v.value;
    return map;
  }

  // ---------- Variable-aware fields: colouring, {{ autocomplete, hover value ----------

  const VAR_RE = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;
  const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  // Every variable in reach, with where it comes from. Environment overrides collection.
  function varLookup() {
    const out = {};
    const coll = S.collection ? S.collection.name : "";
    for (const v of S.collVars) {
      out[v.key] = { key: v.key, value: v.value, secret: !!v.is_secret, scope: "Collection", scopeName: coll, overrides: false };
    }
    const envName = S.environment ? S.environment.name : "";
    for (const v of S.envVars) {
      out[v.key] = { key: v.key, value: v.value, secret: !!v.is_secret, scope: "Environment", scopeName: envName, overrides: hasOwn(out, v.key) };
    }
    return out;
  }

  function varRanges(text, lookup, limit = 2000) {
    const ranges = [];
    VAR_RE.lastIndex = 0;
    let m;
    while ((m = VAR_RE.exec(text)) && ranges.length < limit) {
      ranges.push({ start: m.index, end: m.index + m[0].length, key: m[1], known: hasOwn(lookup, m[1]) });
    }
    return ranges;
  }

  const measureCtx = document.createElement("canvas").getContext("2d");
  function textWidth(text, cs) {
    measureCtx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    return measureCtx.measureText(text).width;
  }

  // Where the autocomplete list opens: under the caret of a one-line input.
  function caretPointInput(input) {
    const cs = getComputedStyle(input);
    const r = input.getBoundingClientRect();
    const x = r.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft)
      + textWidth(input.value.slice(0, input.selectionStart), cs) - input.scrollLeft;
    return { x: Math.max(r.left, Math.min(x - 8, r.right - 40)), y: r.bottom + 4 };
  }

  // The same for the body editor (monospace, fixed line height).
  function caretPointTextarea(ta) {
    const cs = getComputedStyle(ta);
    const r = ta.getBoundingClientRect();
    const lines = ta.value.slice(0, ta.selectionStart).split("\n");
    const lineHeight = parseFloat(cs.lineHeight) || 20;
    const x = r.left + parseFloat(cs.paddingLeft) + textWidth(lines[lines.length - 1].replace(/\t/g, "  "), cs) - ta.scrollLeft;
    const y = r.top + parseFloat(cs.paddingTop) + lines.length * lineHeight - ta.scrollTop + 2;
    return { x: Math.max(r.left, Math.min(x - 8, r.right - 40)), y: Math.min(y, r.bottom) };
  }

  // ----- hover -----

  let varTip = null;

  function hideVarTip() {
    if (varTip) varTip.node.remove();
    varTip = null;
  }

  function varTipContent(key) {
    const lookup = varLookup();
    const info = lookup[key];
    const name = el("div", { class: "var-tip-name" }, `{{${key}}}`);
    if (!info) {
      const near = Object.keys(lookup).find((k) => k.toLowerCase() === key.toLowerCase());
      const hint = near
        ? `Did you mean {{${near}}}? Names are case-sensitive.`
        : S.environment
          ? `Not in ${S.environment.name} or this collection.`
          : "Not in this collection, and no environment is selected.";
      return [name, el("div", { class: "var-tip-missing" }, "Not defined"), el("div", { class: "var-tip-scope" }, hint)];
    }
    const hidden = info.secret || info.value === MASK;
    let value = hidden ? "•••••••• secret" : info.value === "" ? "(empty)" : info.value;
    if (value.length > 300) value = value.slice(0, 300) + "…";
    const where = `${info.scope}${info.scopeName ? ` · ${info.scopeName}` : ""}${info.overrides ? " · overrides the collection value" : ""}`;
    return [
      name,
      el("div", { class: "var-tip-value" + (hidden || info.value === "" ? " faint" : "") }, value),
      el("div", { class: "var-tip-scope" }, where),
    ];
  }

  function showVarTip(key, rect) {
    if (varTip && varTip.key === key && varTip.left === rect.left && varTip.top === rect.top) return;
    hideVarTip();
    const node = el("div", { class: "var-tip", role: "tooltip" }, ...varTipContent(key));
    document.body.append(node);
    const h = node.offsetHeight;
    const w = node.offsetWidth;
    const top = rect.bottom + 6 + h > window.innerHeight ? rect.top - h - 6 : rect.bottom + 6;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - w - 8));
    node.style.setProperty("left", `${left}px`);
    node.style.setProperty("top", `${top}px`);
    varTip = { key, node, left: rect.left, top: rect.top };
  }

  function wireVarHover(target, getLayer) {
    target.addEventListener("mousemove", (e) => {
      const box = target.getBoundingClientRect();
      for (const span of getLayer().querySelectorAll("[data-var]")) {
        const r = span.getBoundingClientRect();
        if (r.right < box.left || r.left > box.right || r.bottom < box.top || r.top > box.bottom) continue;
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
          return showVarTip(span.dataset.var, r);
        }
      }
      hideVarTip();
    });
    target.addEventListener("mouseleave", hideVarTip);
    target.addEventListener("keydown", hideVarTip);
  }

  // ----- autocomplete -----

  let varMenu = null; // { field, node, items, index, start }

  function closeVarMenu() {
    if (varMenu) varMenu.node.remove();
    varMenu = null;
  }

  function acceptVar(item) {
    const { field, start } = varMenu;
    let end = field.selectionStart;
    // Also replace what is already typed after the caret: the rest of the name and a closing }}.
    const rest = /^[A-Za-z0-9_.-]*\s*\}\}/.exec(field.value.slice(end));
    if (rest) end += rest[0].length;
    closeVarMenu();
    replaceRange(field, start, end, `{{${item.key}}}`);
  }

  function drawVarMenu() {
    const { node, items, index } = varMenu;
    if (!items.length) {
      node.replaceChildren(
        el("div", { class: "var-menu-empty" }, Object.keys(varLookup()).length
          ? "No variable matches."
          : "No variables yet. Add them on the Environments page."),
      );
      return;
    }
    node.replaceChildren(
      ...items.map((item, i) => {
        const hidden = item.secret || item.value === MASK;
        const row = el(
          "div",
          { class: "var-menu-item" + (i === index ? " active" : ""), role: "option", "aria-selected": String(i === index) },
          el("span", { class: "var-menu-key" }, item.key),
          el("span", { class: "var-menu-value" }, hidden ? "••••••" : item.value),
          el("span", { class: "var-menu-scope" }, item.scope === "Environment" ? "Env" : "Coll"),
        );
        row.addEventListener("mousedown", (e) => {
          e.preventDefault(); // Keep focus in the field.
          acceptVar(item);
        });
        return row;
      }),
    );
    const active = node.querySelector(".active");
    if (active) active.scrollIntoView({ block: "nearest" });
  }

  function updateVarMenu(field, caretPoint) {
    if (field.disabled || field.readOnly || field.selectionStart !== field.selectionEnd) return closeVarMenu();
    const before = field.value.slice(0, field.selectionStart);
    const m = /\{\{\s*([A-Za-z0-9_.-]*)$/.exec(before);
    if (!m) return closeVarMenu();
    const query = m[1].toLowerCase();
    const items = Object.values(varLookup())
      .filter((v) => v.key.toLowerCase().includes(query))
      .sort((a, b) => {
        const pa = a.key.toLowerCase().startsWith(query) ? 0 : 1;
        const pb = b.key.toLowerCase().startsWith(query) ? 0 : 1;
        return pa - pb || a.key.localeCompare(b.key);
      })
      .slice(0, 50);
    if (!varMenu || varMenu.field !== field) {
      closeVarMenu();
      varMenu = { field, node: el("div", { class: "var-menu", role: "listbox" }), items, index: 0, start: m.index };
      document.body.append(varMenu.node);
    }
    varMenu.items = items;
    varMenu.start = m.index;
    varMenu.index = Math.min(varMenu.index, Math.max(0, items.length - 1));
    drawVarMenu();
    const p = caretPoint(field);
    const h = varMenu.node.offsetHeight;
    const w = varMenu.node.offsetWidth;
    const top = p.y + h > window.innerHeight - 8 ? Math.max(8, p.y - h - 30) : p.y;
    varMenu.node.style.setProperty("left", `${Math.max(8, Math.min(p.x, window.innerWidth - w - 8))}px`);
    varMenu.node.style.setProperty("top", `${top}px`);
  }

  // keydown in capture phase on the field's container, so it runs before the field's own keys
  // (Enter sends the request, Enter in the body adds a line).
  function varMenuKeys(e) {
    if (!varMenu || e.target !== varMenu.field) return;
    const { items } = varMenu;
    const take = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    if (e.key === "Escape") {
      take();
      closeVarMenu();
    } else if (!items.length) {
      return;
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      take();
      varMenu.index = (varMenu.index + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      drawVarMenu();
    } else if (e.key === "Enter" || e.key === "Tab") {
      take();
      acceptVar(items[varMenu.index]);
    }
  }

  function wireVarComplete(field, container, caretPoint) {
    field.addEventListener("input", () => updateVarMenu(field, caretPoint));
    field.addEventListener("click", () => (varMenu && varMenu.field === field ? updateVarMenu(field, caretPoint) : null));
    field.addEventListener("blur", () => {
      if (varMenu && varMenu.field === field) closeVarMenu();
    });
    container.addEventListener("keydown", varMenuKeys, true);
  }

  window.addEventListener("scroll", (e) => {
    if (varMenu && !varMenu.node.contains(e.target)) closeVarMenu();
    hideVarTip();
  }, true);
  window.addEventListener("resize", () => {
    closeVarMenu();
    hideVarTip();
  });

  // ----- one-line fields -----

  // Wraps an input so {{variables}} in it are coloured (known, or red when not defined), show
  // their value on hover, and autocomplete after "{{". The input's own text is transparent and
  // the coloured copy is drawn behind it. Password fields get autocomplete only.
  function varField(input) {
    const paints = input.type !== "password";
    const inner = el("span", { class: "var-layer-inner" });
    const layer = el("div", { class: "var-layer", "aria-hidden": "true" }, inner);
    const wrap = el("div", { class: "var-field" }, paints ? layer : null, input);
    const sync = () => inner.style.setProperty("transform", `translateX(${-input.scrollLeft}px)`);
    const paint = () => {
      if (!paints) return;
      if (input.isConnected && !layer.dataset.font) {
        const cs = getComputedStyle(input);
        layer.style.setProperty("font", `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`);
        layer.style.setProperty("padding-left", cs.paddingLeft);
        layer.style.setProperty("padding-right", cs.paddingRight);
        layer.dataset.font = "1";
      }
      const text = input.value;
      const parts = [];
      let at = 0;
      for (const r of varRanges(text, varLookup())) {
        parts.push(text.slice(at, r.start));
        parts.push(el("span", { class: `var-tok ${r.known ? "known" : "unknown"}`, "data-var": r.key }, text.slice(r.start, r.end)));
        at = r.end;
      }
      parts.push(text.slice(at));
      inner.replaceChildren(...parts);
      sync();
    };
    if (paints) {
      input.classList.add("var-paint");
      input.addEventListener("input", paint);
      for (const ev of ["scroll", "keyup", "click", "focus", "blur", "select"]) input.addEventListener(ev, sync);
      wireVarHover(input, () => layer);
      // Paint once the field is in the page, so the font can be read from it.
      requestAnimationFrame(paint);
    }
    wireVarComplete(input, wrap, caretPointInput);
    input.paintVars = paint;
    paint();
    return wrap;
  }

  // The URL field lives in index.html; wrap it once.
  function mountUrlField() {
    const url = $("url");
    if (url.paintVars) return;
    const parent = url.parentNode;
    const next = url.nextSibling;
    parent.insertBefore(varField(url), next);
  }

  function resolveDraft(d, map = variableMap()) {
    return window.DakiyaRequestUtils.resolveDraft(d, map);
  }

  // ---------- Environments and variables page ----------

  async function refreshEnvironments() {
    S.environments = await api("GET", `/api/environments/?workspace=${S.workspace.id}`);
    if (S.environment) S.environment = S.environments.find((e) => e.id === S.environment.id) || null;
  }

  function defaultEnvScope() {
    if (S.environment) return { kind: "env", id: S.environment.id };
    if (S.environments.length) return { kind: "env", id: S.environments[0].id };
    return S.collection ? { kind: "collection" } : null;
  }

  function envScopeValid(scope) {
    if (!scope) return false;
    if (scope.kind === "collection") return !!S.collection;
    return S.environments.some((e) => e.id === scope.id);
  }

  async function openEnvironmentsPage(scope = null) {
    if (!S.workspace) return toast("Open a workspace first.", "error");
    if (S.page === "request" && !(await leaveDraft())) return;
    ensurePageTab(ENV_TAB);
    S.page = "env";
    S.envScope = scope || (envScopeValid(S.envScope) ? S.envScope : defaultEnvScope());
    await loadEnvPageVars();
    renderAll();
  }

  function closeEnvironmentsPage() {
    S.renaming = null;
    run(() => closeTab(ENV_TAB));
  }

  async function loadEnvPageVars() {
    const scope = S.envScope;
    if (!scope) S.envPageVars = [];
    else if (scope.kind === "env") S.envPageVars = await api("GET", `/api/variables/?environment=${scope.id}`);
    else S.envPageVars = S.collection ? await api("GET", `/api/variables/?collection=${S.collection.id}`) : [];
  }

  // After an edit on the page, refresh the values used when sending requests too.
  async function reloadEnvPageVars() {
    await loadEnvPageVars();
    const scope = S.envScope;
    if (scope && scope.kind === "env" && S.environment && S.environment.id === scope.id) await loadEnvVars();
    if (scope && scope.kind === "collection") await loadCollVars();
  }

  async function newEnvironment() {
    if (!canEditWs()) throw new Error("You need editor access on this workspace to add environments.");
    const name = uniqueName("New Environment", S.environments.map((e) => e.name));
    const saved = await api("POST", "/api/environments/", { workspace: S.workspace.id, name });
    await refreshEnvironments();
    S.envScope = { kind: "env", id: saved.id };
    await loadEnvPageVars();
    startRename("environment", saved.id, saved.name);
  }

  async function selectEnvScope(scope) {
    S.envScope = scope;
    await loadEnvPageVars();
    renderAll();
  }

  async function setActiveEnvironment(id) {
    S.environment = S.environments.find((e) => e.id === id) || null;
    await loadEnvVars();
    renderAll();
  }

  async function deleteEnvironment(env) {
    if (!(await confirmAction(`Delete environment "${env.name}" and all its variables? This cannot be undone.`))) return;
    await api("DELETE", `/api/environments/${env.id}/`);
    if (S.environment && S.environment.id === env.id) {
      S.environment = null;
      S.envVars = [];
    }
    await refreshEnvironments();
    S.envScope = defaultEnvScope();
    await loadEnvPageVars();
    renderAll();
  }

  function renderEnvPage() {
    const page = $("env-page");
    if (S.page !== "env") {
      page.replaceChildren();
      return;
    }
    const scope = S.envScope;
    const editWs = canEditWs();

    const envRows = S.environments.map((env) => {
      const selected = !!scope && scope.kind === "env" && scope.id === env.id;
      const active = !!S.environment && S.environment.id === env.id;
      const renaming = isRenaming("environment", env.id);
      return el(
        renaming ? "div" : "button",
        renaming
          ? { class: "tree-row env-row active renaming" }
          : {
              class: "tree-row env-row" + (selected ? " active" : ""),
              type: "button",
              title: env.name,
              onclick: () => run(() => selectEnvScope({ kind: "env", id: env.id })),
              onkeydown: (e) => {
                if (e.key === "F2" && editWs) startRename("environment", env.id, env.name);
              },
              oncontextmenu: withMenu(() => [
                { label: active ? "Active" : "Set as active", checked: active, disabled: active, action: () => setActiveEnvironment(env.id) },
                "-",
                { label: "Rename", disabled: !editWs, action: () => startRename("environment", env.id, env.name) },
                { label: "Delete", danger: true, disabled: !editWs, action: () => deleteEnvironment(env) },
              ]),
            },
        nameLabel("environment", env.id, env.name),
        active ? el("span", { class: "role-tag" }, "active") : null,
      );
    });

    const list = el(
      "nav",
      { class: "env-list" },
      el(
        "div",
        { class: "section-row" },
        el("span", { class: "section-title" }, "Environments"),
        el("button", { class: "add-row", type: "button", disabled: !editWs, onclick: () => run(newEnvironment) }, "+ New"),
      ),
      ...(envRows.length ? envRows : [el("p", { class: "muted pad" }, "No environments yet.")]),
      el("div", { class: "section-row env-gap" }, el("span", { class: "section-title" }, "Collection")),
      S.collection
        ? el(
            "button",
            {
              class: "tree-row env-row" + (scope && scope.kind === "collection" ? " active" : ""),
              type: "button",
              onclick: () => run(() => selectEnvScope({ kind: "collection" })),
            },
            icon("collection", "tree-icon"),
            el("span", { class: "grow-text" }, S.collection.name),
          )
        : el("p", { class: "muted pad" }, "Open a collection to see its variables."),
    );

    let detail;
    if (!scope) {
      detail = el(
        "section",
        { class: "env-detail" },
        el("p", { class: "muted" }, editWs ? "Create an environment with + New." : "No environments in this workspace yet."),
      );
    } else if (scope.kind === "env") {
      const env = S.environments.find((e) => e.id === scope.id);
      const active = !!S.environment && S.environment.id === env.id;
      detail = el(
        "section",
        { class: "env-detail" },
        el(
          "div",
          { class: "env-detail-head" },
          el("h3", { class: "grow-text" }, env.name),
          active
            ? el("span", { class: "role-tag" }, "Active")
            : el("button", { class: "btn-secondary btn-small", type: "button", onclick: () => run(() => setActiveEnvironment(env.id)) }, "Set as active"),
          editWs ? el("button", { class: "add-row", type: "button", onclick: () => startRename("environment", env.id, env.name) }, "Rename") : null,
          editWs ? el("button", { class: "danger-link btn-small", type: "button", onclick: () => run(() => deleteEnvironment(env)) }, "Delete") : null,
        ),
        el("p", { class: "muted" }, "Use {{name}} in URLs, params, headers, bodies and auth. Environment values override collection values."),
        varTable({
          rows: S.envPageVars,
          scopeKey: "environment",
          scopeId: env.id,
          canEdit: editWs,
          redraw: renderEnvPage,
          reload: reloadEnvPageVars,
        }),
      );
    } else {
      detail = el(
        "section",
        { class: "env-detail" },
        el("div", { class: "env-detail-head" }, el("h3", { class: "grow-text" }, `${S.collection.name} variables`)),
        el("p", { class: "muted" }, "Collection variables apply to every request in this collection. An active environment's value wins over these."),
        varTable({
          rows: S.envPageVars,
          scopeKey: "collection",
          scopeId: S.collection.id,
          canEdit: canEditCol(),
          redraw: renderEnvPage,
          reload: reloadEnvPageVars,
        }),
      );
    }

    page.replaceChildren(
      el(
        "div",
        { class: "env-page-head" },
        el("h2", {}, "Environments and variables"),
        el("button", { class: "btn-secondary btn-small", type: "button", title: `Close this tab (${fmtShortcut("Ctrl+W")})`, onclick: closeEnvironmentsPage }, "Close"),
      ),
      el("div", { class: "env-layout" }, list, detail),
    );
  }

  // Variables save as they are typed (no Add button): an existing row a moment after the last
  // key press or when leaving the field; the empty row at the bottom becomes a variable as soon
  // as it has a key, and a new empty row appears below it.
  const VAR_SAVE_DELAY_MS = 600;
  const varTimers = new Map(); // variable id or "new" -> timeout
  let varNew = { scope: null, key: "", value: "", secret: false, busy: false };

  function varTable({ rows, scopeKey, scopeId, canEdit, redraw, reload }) {
    const path = "/api/variables/";
    const scope = `var:${scopeKey}:${scopeId}`;
    if (varNew.scope !== scope) varNew = { scope, key: "", value: "", secret: false, busy: false };
    const draftRow = varNew;
    const sel = rowSelection(scope);
    for (const id of [...sel]) if (!rows.some((v) => v.id === id)) sel.delete(id);
    const host = el("div", { class: "var-table", "data-rowtable": "1" });

    // Re-renders the page and puts the cursor back where it was (on the new id after a create).
    const focusInfo = (mapNewTo) => {
      const a = document.activeElement;
      if (!a || !a.dataset || !a.dataset.var) return null;
      const id = a.dataset.var === "new" && mapNewTo ? String(mapNewTo) : a.dataset.var;
      return { id, field: a.dataset.field, start: a.selectionStart, end: a.selectionEnd };
    };
    const restoreFocus = (info) => {
      if (!info) return;
      const node = $("env-page").querySelector(`[data-var="${info.id}"][data-field="${info.field}"]`);
      if (!node) return;
      node.focus();
      if (typeof info.start === "number" && node.setSelectionRange) {
        try {
          node.setSelectionRange(info.start, info.end);
        } catch {
          /* not a text field */
        }
      }
    };
    const refresh = async (mapNewTo = null) => {
      const info = focusInfo(mapNewTo);
      await reload();
      redraw();
      restoreFocus(info);
    };

    const saveRow = async (v, input) => {
      clearTimeout(varTimers.get(v.id));
      varTimers.delete(v.id);
      const key = v.key.trim();
      if (!key) {
        if (input) input.classList.add("invalid");
        throw new Error("A variable needs a name.");
      }
      if (input) input.classList.remove("invalid");
      if (key === v.savedKey && v.value === v.savedValue) return;
      await api("PATCH", `${path}${v.id}/`, { key, value: v.value });
      v.savedKey = key;
      v.savedValue = v.value;
      await reload();
    };
    const scheduleRow = (v, input) => {
      clearTimeout(varTimers.get(v.id));
      varTimers.set(v.id, setTimeout(() => run(() => saveRow(v, input)), VAR_SAVE_DELAY_MS));
    };

    const createNew = async () => {
      clearTimeout(varTimers.get("new"));
      varTimers.delete("new");
      if (draftRow.busy || !draftRow.key.trim()) return;
      draftRow.busy = true;
      const sent = { key: draftRow.key.trim(), value: draftRow.value, secret: draftRow.secret };
      let saved;
      try {
        saved = await api("POST", path, { [scopeKey]: scopeId, key: sent.key, value: sent.value, is_secret: sent.secret });
      } finally {
        draftRow.busy = false;
      }
      // Keep anything typed while the variable was being created.
      if (draftRow.key.trim() !== sent.key || draftRow.value !== sent.value) {
        await api("PATCH", `${path}${saved.id}/`, { key: draftRow.key.trim() || sent.key, value: draftRow.value });
      }
      if (varNew === draftRow) varNew = { scope, key: "", value: "", secret: false, busy: false };
      await refresh(saved.id);
    };
    const scheduleNew = () => {
      clearTimeout(varTimers.get("new"));
      if (draftRow.key.trim()) varTimers.set("new", setTimeout(() => run(createNew), VAR_SAVE_DELAY_MS));
    };

    const deleteVars = async (list) => {
      if (!list.length) return;
      const what = list.length === 1 ? `variable "${list[0].key}"` : `${list.length} variables`;
      if (!(await confirmAction(`Delete ${what}?`))) return;
      for (const v of list) await api("DELETE", `${path}${v.id}/`);
      list.forEach((v) => sel.delete(v.id));
      await refresh();
    };

    // Pasted rows: a key that exists gets the new value, others are added.
    host.pasteRows = (incoming) =>
      run(async () => {
        if (!canEdit) throw new Error("You need editor access to change these variables.");
        let added = 0;
        let updated = 0;
        for (const r of incoming) {
          const key = String(r.key || "").trim();
          if (!key) continue;
          const existing = rows.find((v) => v.key === key);
          const body = { value: r.value ?? "" };
          if (r.secret !== undefined) body.is_secret = !!r.secret;
          if (existing) {
            await api("PATCH", `${path}${existing.id}/`, body);
            updated += 1;
          } else {
            await api("POST", path, { [scopeKey]: scopeId, key, is_secret: false, ...body });
            added += 1;
          }
        }
        await refresh();
        toast(`Pasted: ${added} added${updated ? `, ${updated} updated` : ""}`, "ok");
      });
    const toCopy = () =>
      (sel.size ? rows.filter((v) => sel.has(v.id)) : rows).map((v) => ({ key: v.key, value: v.value === MASK ? "" : v.value, secret: !!v.is_secret }));
    rowKeys(host, {
      onCopy: () => copyRows(toCopy()),
      onSelectAll: () => {
        rows.forEach((v) => sel.add(v.id));
        redraw();
      },
      onDelete: canEdit ? () => deleteVars(rows.filter((v) => sel.has(v.id))) : null,
    });
    const onPaste = rowPasteHandler(host, () => null);
    const ids = rows.map((v) => v.id);

    const rowNodes = rows.map((v, index) => {
      v.savedKey = v.savedKey ?? v.key;
      v.savedValue = v.savedValue ?? v.value;
      const keyInput = el("input", {
        class: "kv-input",
        value: v.key,
        disabled: !canEdit,
        spellcheck: false,
        "aria-label": "Variable name",
        "data-var": String(v.id),
        "data-field": "key",
        onpaste: onPaste,
        oninput: (e) => {
          v.key = e.target.value;
          scheduleRow(v, keyInput);
        },
        onblur: () => varTimers.has(v.id) && run(() => saveRow(v, keyInput)),
      });
      const valueInput = el("input", {
        class: "kv-input",
        type: v.is_secret ? "password" : "text",
        value: v.value,
        disabled: !canEdit,
        spellcheck: false,
        autocomplete: "off",
        "aria-label": "Value",
        "data-var": String(v.id),
        "data-field": "value",
        onpaste: onPaste,
        oninput: (e) => {
          v.value = e.target.value;
          scheduleRow(v, keyInput);
        },
        onblur: () => varTimers.has(v.id) && run(() => saveRow(v, keyInput)),
      });
      return el(
        "div",
        { class: "var-row" + (sel.has(v.id) ? " selected" : "") },
        rowGrip(sel.has(v.id), (e) => {
          selectRow(scope, ids, v.id, e);
          redraw();
          restoreFocus({ id: String(v.id), field: "grip" });
        }, `Select ${v.key}`),
        keyInput,
        valueInput,
        el("label", { class: "secret-toggle" },
          el("input", {
            type: "checkbox",
            checked: v.is_secret,
            disabled: !canEdit,
            onchange: (e) => run(async () => {
              await saveRow(v, keyInput).catch(() => {});
              await api("PATCH", `${path}${v.id}/`, { is_secret: e.target.checked });
              await refresh();
            }),
          }),
          "secret",
        ),
        el(
          "button",
          {
            class: "icon-btn",
            type: "button",
            title: "Delete",
            disabled: !canEdit,
            onclick: () => run(() => deleteVars([v])),
          },
          "×",
        ),
      );
    });
    // Grips carry the row id too, so the focus can come back to them after a redraw.
    rowNodes.forEach((node, i) => {
      const grip = node.querySelector(".row-grip");
      grip.dataset.var = String(rows[i].id);
      grip.dataset.field = "grip";
    });

    let newRow = null;
    if (canEdit) {
      const field = (name, placeholder) =>
        el("input", {
          class: "kv-input",
          placeholder,
          value: draftRow[name],
          spellcheck: false,
          autocomplete: "off",
          "aria-label": name === "key" ? "New variable name" : "New variable value",
          "data-var": "new",
          "data-field": name,
          onpaste: onPaste,
          oninput: (e) => {
            draftRow[name] = e.target.value;
            scheduleNew();
          },
        });
      newRow = el(
        "div",
        {
          class: "var-row var-new",
          onfocusout: (e) => {
            if (!e.currentTarget.contains(e.relatedTarget) && draftRow.key.trim()) run(createNew);
          },
          onkeydown: (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              run(createNew);
            }
          },
        },
        el("span", { class: "row-grip-space" }),
        field("key", "Add a variable"),
        field("value", "value"),
        el("label", { class: "secret-toggle" },
          el("input", {
            type: "checkbox",
            checked: draftRow.secret,
            onchange: (e) => {
              draftRow.secret = e.target.checked;
              scheduleNew();
            },
          }),
          "secret",
        ),
        el("span"),
      );
    }

    const count = sel.size;
    const tools = el(
      "div",
      { class: "kv-tools" },
      el("span", { class: "muted var-hint" }, canEdit ? "Changes save automatically." : ""),
      el("span", { class: "grow" }),
      rows.length
        ? el("button", { class: "add-row", type: "button", title: `Copy variables (${fmtShortcut("Ctrl+C")})`, onclick: () => run(() => copyRows(toCopy())) }, count ? `Copy ${count} selected` : "Copy all")
        : null,
      canEdit
        ? el("button", { class: "add-row", type: "button", title: `Paste variables (${fmtShortcut("Ctrl+V")})`, onclick: () => run(async () => host.pasteRows(await readClipRows())) }, "Paste")
        : null,
      canEdit && count
        ? el("button", { class: "add-row danger-text", type: "button", onclick: () => run(() => deleteVars(rows.filter((v) => sel.has(v.id)))) }, `Delete ${count}`)
        : null,
    );

    host.append(...rowNodes, newRow || "", tools);
    return host;
  }

  // ---------- Sharing ----------

  async function shareCollection(c) {
    await ensureCollection(c.id);
    renderAll();
    openShare("collection");
  }

  // One list of everyone in the organisation, with checkboxes. Select people, pick a role,
  // Give access. Admins can also lower and remove access; editors can add and raise up to editor.
  function openShare(prefer = "workspace") {
    if (!S.workspace) return toast("Open a workspace first.", "error");
    if (S.workspace.shared_only && !S.collection) return toast("Open a collection to see who has access.", "error");
    const scopes = S.workspace.shared_only
      ? []
      : [{ key: "workspace", label: "Workspace", name: S.workspace.name, path: `/api/workspaces/${S.workspace.id}/access/`, role: S.workspace.role }];
    if (S.collection) {
      scopes.push({ key: "collection", label: "Collection", name: S.collection.name, path: `/api/collections/${S.collection.id}/access/`, role: S.collection.role });
    }
    const st = {
      scope: scopes.find((sc) => sc.key === prefer) || scopes[0],
      people: null,
      access: [],
      selected: new Set(),
      query: "",
      filter: "all",
      role: "viewer",
      busy: false,
    };

    const body = el("div", { class: "share-body" });
    showDialog("Share", body);
    body.closest(".dialog").classList.add("dialog-share");

    const tabs = el("div", { class: "share-tabs", role: "tablist" });
    const search = el("input", {
      class: "kv-input share-search",
      type: "search",
      name: `share-search-${Date.now()}`,
      placeholder: "Search people",
      autocomplete: "off",
      autocorrect: "off",
      autocapitalize: "off",
      spellcheck: false,
      "aria-label": "Search people",
      oninput: (e) => {
        st.query = e.target.value.trim().toLowerCase();
        drawList();
      },
    });
    const filter = el(
      "select",
      {
        class: "select share-filter",
        "aria-label": "Show",
        onchange: (e) => {
          st.filter = e.target.value;
          drawList();
        },
      },
      el("option", { value: "all" }, "Everyone"),
      el("option", { value: "with" }, "Has access"),
      el("option", { value: "without" }, "No access"),
    );
    const count = el("span", { class: "share-count muted" });
    const allBox = el("input", { type: "checkbox", class: "kv-check", "aria-label": "Select all shown" });
    const list = el("div", { class: "share-people", role: "list" }, el("p", { class: "muted share-empty" }, "Loading…"));
    const note = el("p", { class: "share-note muted" });
    const footer = el("div", { class: "share-footer" });
    body.append(
      tabs,
      el("div", { class: "share-toolbar" }, search, filter),
      el("div", { class: "share-head" }, allBox, el("span", {}, "Person"), el("span", {}, "Access"), count),
      list,
      note,
      footer,
    );

    const canShare = () => EDIT_ROLES.includes(st.scope.role);
    const isAdmin = () => st.scope.role === "admin";
    const me = () => (S.me && S.me.username) || "";

    const accessOf = (username) => st.access.find((a) => a.username === username) || null;
    const hasAccess = (a) => !!(a && (a.role || a.inherited));
    const selectable = (p) => canShare() && p.username !== me() && (p.active || isAdmin());

    function rows() {
      const known = new Map((st.people || []).map((p) => [p.username, { ...p, active: true }]));
      // Members no longer in the directory (disabled) still show, so admins can remove them.
      for (const a of st.access) {
        if (!known.has(a.username)) known.set(a.username, { username: a.username, display_name: a.username, active: false });
      }
      return [...known.values()].sort((x, y) => {
        const ax = hasAccess(accessOf(x.username)) ? 0 : 1;
        const ay = hasAccess(accessOf(y.username)) ? 0 : 1;
        return ax - ay || x.display_name.localeCompare(y.display_name, undefined, { sensitivity: "base" });
      });
    }

    function visibleRows() {
      return rows().filter((p) => {
        const a = accessOf(p.username);
        if (st.filter === "with" && !hasAccess(a)) return false;
        if (st.filter === "without" && hasAccess(a)) return false;
        if (!st.query) return true;
        return p.username.toLowerCase().includes(st.query) || p.display_name.toLowerCase().includes(st.query);
      });
    }

    function accessCell(p) {
      const a = accessOf(p.username);
      const parts = [];
      if (a && a.role) parts.push(el("span", { class: `role-badge role-${a.role}` }, a.role));
      if (a && a.inherited) {
        parts.push(el("span", { class: "muted share-inherited", title: "From the workspace" }, `${a.inherited} via workspace`));
      }
      if (!parts.length) parts.push(el("span", { class: "muted" }, "No access"));
      return el("span", { class: "share-access" }, ...parts);
    }

    function personInitials(p) {
      const parts = p.display_name.trim().split(/\s+/).filter(Boolean);
      const text = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : p.display_name.slice(0, 2);
      return text.toUpperCase();
    }

    function drawTabs() {
      tabs.replaceChildren(
        ...scopes.map((sc) =>
          el(
            "button",
            {
              class: `share-tab${sc === st.scope ? " active" : ""}`,
              type: "button",
              role: "tab",
              "aria-selected": sc === st.scope ? "true" : "false",
              title: `${sc.label}: ${sc.name}`,
              onclick: () => {
                if (sc === st.scope) return;
                st.scope = sc;
                st.selected.clear();
                drawTabs();
                load();
              },
            },
            el("span", { class: "share-tab-label" }, sc.label),
            el("span", { class: "share-tab-name" }, sc.name),
          ),
        ),
      );
    }

    function drawList() {
      if (!st.people) return;
      const shown = visibleRows();
      const all = rows();
      const withAccess = all.filter((p) => hasAccess(accessOf(p.username))).length;
      count.textContent = `${withAccess} with access · ${all.length} people`;
      const frag = document.createDocumentFragment();
      for (const p of shown) {
        const can = selectable(p);
        const box = el("input", {
          type: "checkbox",
          class: "kv-check",
          checked: st.selected.has(p.username),
          disabled: !can,
          "aria-label": `Select ${p.display_name}`,
          onchange: (e) => {
            if (e.target.checked) st.selected.add(p.username);
            else st.selected.delete(p.username);
            row.classList.toggle("selected", e.target.checked);
            drawFooter();
            syncAllBox(shown);
          },
        });
        const row = el(
          "label",
          { class: `share-person${st.selected.has(p.username) ? " selected" : ""}${can ? "" : " locked"}`, role: "listitem" },
          box,
          el(
            "span",
            { class: "share-who" },
            el("span", { class: "share-avatar", "aria-hidden": "true" }, personInitials(p)),
            el(
              "span",
              { class: "share-names" },
              el(
                "span",
                { class: "share-name" },
                p.display_name,
                p.username === me() ? el("span", { class: "share-tag" }, "You") : null,
                p.active ? null : el("span", { class: "share-tag warn" }, "Disabled"),
              ),
              el("span", { class: "share-username muted" }, p.username),
            ),
          ),
          accessCell(p),
        );
        frag.append(row);
      }
      if (!shown.length) {
        frag.append(el("p", { class: "muted share-empty" }, st.query ? `No one matches "${st.query}".` : "No one here."));
      }
      list.replaceChildren(frag);
      syncAllBox(shown);
      drawFooter();
    }

    function syncAllBox(shown) {
      const pickable = shown.filter(selectable);
      const picked = pickable.filter((p) => st.selected.has(p.username)).length;
      allBox.disabled = !pickable.length;
      allBox.checked = pickable.length > 0 && picked === pickable.length;
      allBox.indeterminate = picked > 0 && picked < pickable.length;
    }

    allBox.onchange = () => {
      const pickable = visibleRows().filter(selectable);
      if (allBox.checked) pickable.forEach((p) => st.selected.add(p.username));
      else pickable.forEach((p) => st.selected.delete(p.username));
      drawList();
    };

    function drawFooter() {
      const pub =
        st.scope.key === "workspace" && S.workspace.visibility === "public"
          ? "This workspace is public: everyone can edit it, listed here or not. "
          : "";
      if (!canShare()) {
        note.textContent = pub + "You can see who has access. Editors and admins can share.";
        footer.replaceChildren();
        return;
      }
      note.textContent =
        pub +
        (isAdmin() ? "" : "As an editor you can add people and raise them up to editor. Ask an admin to lower or remove access.");
      const n = st.selected.size;
      const roles = isAdmin() ? ROLES : ROLES.filter((r) => r !== "admin");
      if (!roles.includes(st.role)) st.role = "viewer";
      const roleSelect = el(
        "select",
        {
          class: "select",
          "aria-label": "Role to give",
          disabled: st.busy,
          onchange: (e) => {
            st.role = e.target.value;
          },
        },
        roles.map((r) => el("option", { value: r, selected: r === st.role }, ROLE_NAMES[r] || r)),
      );
      footer.replaceChildren(...[
        el("span", { class: "share-selected" }, n ? `${n} selected` : "Select people above"),
        n ? el("button", { class: "btn-link", type: "button", onclick: () => { st.selected.clear(); drawList(); } }, "Clear") : null,
        el("span", { class: "grow" }),
        isAdmin()
          ? el(
              "button",
              { class: "btn-danger-quiet", type: "button", disabled: !n || st.busy, onclick: () => apply("remove") },
              "Remove access",
            )
          : null,
        roleSelect,
        el(
          "button",
          { class: "btn-primary", type: "button", disabled: !n || st.busy, onclick: () => apply(st.role) },
          st.busy ? "Saving…" : `Give ${st.scope.key} access`,
        ),
      ].filter(Boolean));
    }

    async function apply(role) {
      const usernames = [...st.selected];
      if (!usernames.length) return;
      if (role === "remove") {
        const what = st.scope.key === "workspace" ? "this workspace" : "this collection";
        const who = usernames.length === 1 ? usernames[0] : `${usernames.length} people`;
        const extra = st.scope.key === "collection" ? " Access through the workspace stays." : "";
        if (!(await confirmAction(`Remove ${who} from ${what}?${extra}`, "Remove access"))) return;
      }
      st.busy = true;
      drawFooter();
      try {
        st.access = await api("POST", st.scope.path, { usernames, role });
        st.selected.clear();
        toast(role === "remove" ? `Access removed for ${usernames.length}.` : `${usernames.length} now ${role === "admin" ? "admin" : role}.`);
      } catch (err) {
        toast(errText(err), "error");
      } finally {
        st.busy = false;
        drawList();
      }
    }

    async function load() {
      const scope = st.scope;
      list.replaceChildren(el("p", { class: "muted share-empty" }, "Loading…"));
      try {
        const [people, access] = await Promise.all([st.people || api("GET", "/api/people/"), api("GET", scope.path)]);
        if (scope !== st.scope) return;
        st.people = people;
        st.access = access;
        drawList();
      } catch (err) {
        list.replaceChildren(el("p", { class: "error-text share-empty" }, errText(err)));
      }
    }

    drawTabs();
    drawFooter();
    load();
    setTimeout(() => search.focus(), 0);
  }

  // ---------- Code editor (request body) ----------

  // A plain textarea with line numbers, find and replace (Ctrl+F, Ctrl+H) and Beautify.
  // Matches are drawn on a layer behind the transparent textarea, so they show while
  // typing in the find box. No library: the frontend has no bundler yet.

  const VAR_MARK = ""; // Private-use character: cannot clash with real JSON text.

  // Formats JSON text. {{variables}} outside strings and // or /* */ comments are allowed, as in Postman.
  // Values are copied as written (never parsed and re-printed), so large numbers keep every digit.
  function beautifyJson(text) {
    const tokens = [];
    let masked = "";
    let inStr = false;
    let esc = false;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (inStr) {
        masked += ch;
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') {
        inStr = true;
        masked += ch;
        continue;
      }
      if (ch === "/" && text[i + 1] === "/") {
        const end = text.indexOf("\n", i + 2);
        const stop = end < 0 ? text.length : end;
        masked += text.slice(i, stop);
        i = stop - 1;
        continue;
      }
      if (ch === "/" && text[i + 1] === "*") {
        const end = text.indexOf("*/", i + 2);
        const stop = end < 0 ? text.length : end + 2;
        masked += text.slice(i, stop);
        i = stop - 1;
        continue;
      }
      if (ch === "{" && text[i + 1] === "{") {
        const end = text.indexOf("}}", i + 2);
        if (end > 0) {
          tokens.push(text.slice(i, end + 2));
          masked += `"${VAR_MARK}${tokens.length - 1}${VAR_MARK}"`;
          i = end + 1;
          continue;
        }
      }
      masked += ch;
    }
    const forCheck = window.DakiyaSnippets && window.DakiyaSnippets.stripJsonComments
      ? window.DakiyaSnippets.stripJsonComments(masked)
      : masked;
    JSON.parse(forCheck); // Throws with a readable message when the body is not valid JSON.

    let out = "";
    let depth = 0;
    inStr = false;
    esc = false;
    const newline = () => "\n" + "  ".repeat(depth);
    const nextNonWs = (idx) => {
      for (let k = idx; k < masked.length; k += 1) {
        if (!/\s/.test(masked[k])) return masked[k];
      }
      return "";
    };
    const sameLineAsPrev = (idx) => {
      for (let k = idx - 1; k >= 0; k -= 1) {
        if (masked[k] === "\n") return false;
        if (masked[k] !== " " && masked[k] !== "\t" && masked[k] !== "\r") return true;
      }
      return false;
    };
    for (let i = 0; i < masked.length; i += 1) {
      const ch = masked[i];
      if (inStr) {
        out += ch;
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === " " || ch === "\n" || ch === "\r" || ch === "\t") continue;
      if (ch === "/" && masked[i + 1] === "/") {
        const end = masked.indexOf("\n", i + 2);
        const stop = end < 0 ? masked.length : end;
        const comment = masked.slice(i, stop);
        const next = nextNonWs(stop);
        if (sameLineAsPrev(i)) {
          out = out.replace(/\n[ ]*$/, "");
          out += (out && !/\s$/.test(out) ? " " : "") + comment;
        } else {
          if (out && !/\n[ ]*$/.test(out)) out += newline();
          out += comment;
        }
        if (next && next !== "}" && next !== "]") out += newline();
        i = stop - 1;
        continue;
      }
      if (ch === "/" && masked[i + 1] === "*") {
        const end = masked.indexOf("*/", i + 2);
        const stop = end < 0 ? masked.length : end + 2;
        const comment = masked.slice(i, stop);
        const next = nextNonWs(stop);
        const inline = sameLineAsPrev(i);
        const breakAfter = !!next && next !== "}" && next !== "]" && (!inline || masked.slice(stop, masked.indexOf(next, stop)).includes("\n"));
        if (inline) {
          out = out.replace(/\n[ ]*$/, "");
          out += (out && !/\s$/.test(out) ? " " : "") + comment;
        } else {
          if (out && !/\n[ ]*$/.test(out)) out += newline();
          out += comment;
        }
        if (breakAfter) out += newline();
        else if (next && next !== "," && next !== ":" && next !== "}" && next !== "]") out += " ";
        i = stop - 1;
        continue;
      }
      if (ch === '"') {
        inStr = true;
        out += ch;
      } else if (ch === "{" || ch === "[") {
        const close = ch === "{" ? "}" : "]";
        let j = i + 1;
        while (j < masked.length && /\s/.test(masked[j])) j += 1;
        if (masked[j] === close) {
          out += ch + close;
          i = j;
        } else {
          depth += 1;
          out += ch + newline();
        }
      } else if (ch === "}" || ch === "]") {
        depth -= 1;
        out += newline() + ch;
      } else if (ch === ",") {
        out += "," + newline();
      } else if (ch === ":") {
        out += ": ";
      } else {
        out += ch;
      }
    }
    const pattern = new RegExp(`"${VAR_MARK}(\\d+)${VAR_MARK}"`, "g");
    return out.replace(pattern, (_, n) => tokens[Number(n)]);
  }

  // Replaces the textarea's text in a way Ctrl+Z can undo.
  function replaceRange(textarea, start, end, text) {
    textarea.focus();
    textarea.setSelectionRange(start, end);
    const ok = document.execCommand && document.execCommand("insertText", false, text);
    if (!ok) {
      textarea.setRangeText(text, start, end, "end");
      textarea.dispatchEvent(new Event("input"));
    }
  }

  // JSON colouring that also copes with half-typed or non-JSON text: it only marks tokens.
  const SYNTAX_RE = /"(?:[^"\\\n]|\\.)*"?|(?<![\w.$])-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w.])|\b(?:true|false|null)\b|[{}[\],:]/g;
  const RICH_LIMIT = 150000; // characters; larger bodies are shown plain, so typing stays fast

  function syntaxRanges(text) {
    const out = [];
    SYNTAX_RE.lastIndex = 0;
    let m;
    while ((m = SYNTAX_RE.exec(text))) {
      const t = m[0];
      let cls;
      if (t[0] === '"') {
        const after = text.slice(m.index + t.length, m.index + t.length + 40);
        cls = /^\s*:/.test(after) ? "syn-key" : "syn-str";
      } else if (t === "true" || t === "false" || t === "null") cls = "syn-lit";
      else if (t.length === 1 && "{}[],:".includes(t)) cls = "syn-punc";
      else cls = "syn-num";
      out.push({ start: m.index, end: m.index + t.length, cls });
    }
    return out;
  }

  // Splits text at every range edge of several sorted, non-overlapping range lists.
  // Calls emit(start, end, coveringRangeOrNullPerList) for each piece, in order.
  function sweepRanges(text, lists, emit) {
    const cuts = new Set([0, text.length]);
    for (const list of lists) for (const r of list) cuts.add(r.start).add(r.end);
    const points = [...cuts].sort((x, y) => x - y);
    const at = lists.map(() => 0);
    for (let k = 0; k < points.length - 1; k++) {
      const a = points[k];
      const covering = lists.map((list, j) => {
        while (at[j] < list.length && list[at[j]].end <= a) at[j]++;
        const r = list[at[j]];
        return r && r.start <= a ? r : null;
      });
      emit(a, points[k + 1], covering);
    }
  }

  // vars: colour and autocomplete {{variables}} (request body); off for the response.
  // lint: mark the first JSON error (request body). Ctrl+/ comments lines, Ctrl+C and Ctrl+X with
  // nothing selected copy or cut the whole line, and typing " ' ( [ { over a selection wraps it.
  const WRAP_PAIRS = { '"': '"', "'": "'", "(": ")", "[": "]", "{": "}", "`": "`" };
  let lineClip = null; // the last whole line copied or cut, pasted back as a line

  function createCodeEditor({ value, readOnly, onChange = () => {}, placeholder = "", label = "Request body", vars = true, lint = false, mode = () => "json" }) {
    const textarea = el("textarea", {
      class: "code-text",
      spellcheck: false,
      autocomplete: "off",
      wrap: "off",
      placeholder,
      value,
      readOnly: !!readOnly,
      "aria-label": label,
    });
    const gutter = el("div", { class: "code-gutter", "aria-hidden": "true" });
    const layer = el("div", { class: "code-layer", "aria-hidden": "true" });

    // Find and replace state.
    const find = { open: false, replace: false, query: "", matchCase: false, matches: [], current: -1 };
    const findInput = el("input", { class: "find-input", placeholder: "Find", spellcheck: false, "aria-label": "Find" });
    const replaceInput = el("input", { class: "find-input", placeholder: "Replace", spellcheck: false, "aria-label": "Replace" });
    const count = el("span", { class: "find-count" });
    const caseBtn = el("button", { class: "find-btn", type: "button", title: "Match case", "aria-pressed": "false" }, "Aa");
    const prevBtn = el("button", { class: "find-btn", type: "button", title: `Previous match (${fmtShortcut("Shift+Enter")})` }, "↑");
    const nextBtn = el("button", { class: "find-btn", type: "button", title: "Next match (Enter)" }, "↓");
    const closeBtn = el("button", { class: "find-btn", type: "button", title: "Close (Esc)" }, "×");
    const replaceOne = el("button", { class: "find-btn wide", type: "button", title: "Replace (Enter)" }, "Replace");
    const replaceAll = el("button", { class: "find-btn wide", type: "button", title: `Replace all (${fmtShortcut("Ctrl+Alt+Enter")})` }, "All");
    const replaceRow = el("div", { class: "find-row" }, replaceInput, replaceOne, replaceAll);
    const findBar = el(
      "div",
      { class: "find-bar hidden" },
      el("div", { class: "find-row" }, findInput, count, caseBtn, prevBtn, nextBtn, closeBtn),
      replaceRow,
    );

    const beautify = readOnly
      ? null
      : el(
          "button",
          {
            class: "code-link",
            type: "button",
            title: "Format the JSON body",
            onclick: () => {
              try {
                const pretty = mode() === "xml" ? window.DakiyaXml.beautifyXml(textarea.value) : beautifyJson(textarea.value);
                if (pretty !== textarea.value) replaceRange(textarea, 0, textarea.value.length, pretty);
              } catch (err) {
                toast(`Cannot beautify: ${errText(err)}`, "error");
              }
            },
          },
          "Beautify",
        );

    const wrapKey = `dk.wrap.${label}`;
    let wrapOn = localStorage.getItem(wrapKey) === "1";
    const wrapBtn = el("button", { class: "code-icon", type: "button", title: "Word wrap", "aria-label": "Word wrap" }, icon("wrap"));
    const tools = el("div", { class: "code-tools" }, wrapBtn, beautify);
    const area = el("div", { class: "code-area" }, gutter, el("div", { class: "code-scroll" }, layer, textarea), tools);
    // The JSON error, in words; clicking it puts the cursor on it.
    let lintErr = null;
    const status = el("button", {
      class: "code-status hidden",
      type: "button",
      onclick: () => {
        if (!lintErr) return;
        textarea.focus();
        textarea.setSelectionRange(lintErr.start, lintErr.end);
        const line = textarea.value.slice(0, lintErr.start).split("\n").length - 1;
        textarea.scrollTop = Math.max(0, line * 20 - textarea.clientHeight / 2);
        syncScroll();
      },
    });
    const root = el("div", { class: "code-editor" }, findBar, area, status);

    // One div per line number, so a line can carry a lint mark or a wrapped height. Very long
    // texts (plain mode) get one text block instead: millions of nodes would stall the window.
    let gutterLines = 0;
    function drawGutter() {
      const text = textarea.value;
      let lines = 1;
      for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) lines += 1;
      if (gutterLines === lines) return;
      gutterLines = lines;
      if (text.length > RICH_LIMIT) {
        const numbers = new Array(lines);
        for (let i = 0; i < lines; i++) numbers[i] = i + 1;
        gutter.replaceChildren(el("div", { class: "gutter-block" }, numbers.join("\n")));
        return;
      }
      const nodes = new Array(lines);
      for (let i = 0; i < lines; i++) nodes[i] = el("div", {}, String(i + 1));
      gutter.replaceChildren();
      for (let i = 0; i < nodes.length; i += 10000) gutter.append(...nodes.slice(i, i + 10000));
    }

    // The layer behind the textarea draws the text again, one div per line: JSON colours,
    // {{variables}} and find matches. In rich mode the textarea's own text is transparent and
    // the layer is what you see. Bodies over RICH_LIMIT stay plain: the layer then only tints.
    let rich = false;
    function drawLayer() {
      const text = textarea.value;
      rich = text.length <= RICH_LIMIT;
      textarea.classList.toggle("rich", rich);
      layer.classList.toggle("rich", rich);
      wrapBtn.disabled = !rich;
      wrapBtn.title = rich ? "Word wrap" : "Too large to wrap";
      applyWrap();

      const kind = mode();
      const markup = kind === "xml" || kind === "html";
      const syn = rich ? (markup ? window.DakiyaXml.xmlRanges(text) : syntaxRanges(text)) : [];
      if (beautify) {
        beautify.classList.toggle("hidden", kind === "html");
        beautify.title = kind === "xml" ? "Format the XML body" : "Format the JSON body";
      }
      drawLint(text);
      const errs = lintErr ? [{ start: lintErr.start, end: lintErr.end }] : [];
      const varList = vars && text.length <= 1000000 ? varRanges(text, varLookup(), 5000) : [];
      const finds = find.open
        ? find.matches.map((start, i) => ({ start, end: start + find.query.length, current: i === find.current }))
        : [];
      if (!syn.length && !varList.length && !finds.length && !errs.length && !rich) {
        layer.replaceChildren();
        syncGutterHeights();
        return;
      }
      const lines = [];
      let line = el("div", { class: "code-line" });
      sweepRanges(text, [syn, varList, finds, errs], (a, b, [sy, v, f, bad]) => {
        const cls = [];
        if (sy) cls.push(sy.cls);
        if (bad) cls.push("json-err");
        if (v) cls.push("var-tok", v.known ? "known" : "unknown");
        if (f && f.current) cls.push("current");
        text.slice(a, b).split("\n").forEach((piece, i) => {
          if (i > 0) {
            lines.push(line);
            line = el("div", { class: "code-line" });
          }
          if (!piece) return;
          if (!cls.length && !f) return line.append(piece);
          const props = { class: cls.join(" ") };
          if (v) props["data-var"] = v.key;
          line.append(el(f ? "mark" : "span", props, piece));
        });
      });
      lines.push(line);
      layer.replaceChildren();
      // Appended in chunks: spreading a very long list into one call overflows the stack.
      for (let i = 0; i < lines.length; i += 10000) layer.append(...lines.slice(i, i + 10000));
      syncGutterHeights();
      syncScroll();
    }

    // First JSON error: a mark on its line number, a red squiggle, and the message under the editor.
    function drawLint(text) {
      lintErr = null;
      // A body sent as JSON (lint() says so) is always checked; others when they start with { or [.
      if (lint && !readOnly && text.length <= RICH_LIMIT) {
        try {
          const kind = mode();
          // XML is always checked; HTML is not (it is allowed to be loose); JSON as described above.
          lintErr = kind === "xml" ? window.DakiyaXml.xmlLint(text) : kind === "html" ? null : window.DakiyaEditing.jsonLint(text, { always: lint() });
        } catch {
          lintErr = null;
        }
      }
      for (const node of gutter.querySelectorAll(".warn")) {
        node.classList.remove("warn");
        node.removeAttribute("title");
      }
      status.classList.toggle("hidden", !lintErr);
      if (!lintErr) return;
      let line = 0;
      for (let p = text.indexOf("\n"); p !== -1 && p < lintErr.start; p = text.indexOf("\n", p + 1)) line++;
      const num = gutter.children[line];
      if (num) {
        num.classList.add("warn");
        num.title = lintErr.message;
      }
      status.textContent = `⚠ Line ${line + 1}: ${lintErr.message}`;
    }

    // Wrapped lines take several rows: each line number gets its line's height.
    function syncGutterHeights() {
      const nums = gutter.children;
      const rows = layer.children;
      const measure = wrapOn && rich && rows.length === nums.length;
      for (let i = 0; i < nums.length; i++) {
        if (measure) nums[i].style.setProperty("height", `${rows[i].offsetHeight}px`);
        else nums[i].style.removeProperty("height");
      }
    }

    function applyWrap() {
      const on = wrapOn && rich;
      root.classList.toggle("wrap", on);
      textarea.wrap = on ? "soft" : "off";
      if (on) layer.style.setProperty("width", `${textarea.clientWidth}px`);
      else layer.style.removeProperty("width");
      wrapBtn.classList.toggle("on", on);
      wrapBtn.setAttribute("aria-pressed", String(on));
    }

    let drawQueued = false;
    let drawTimer = 0;
    function scheduleDraw() {
      if (textarea.value.length <= RICH_LIMIT) {
        if (drawQueued) return;
        drawQueued = true;
        requestAnimationFrame(() => {
          drawQueued = false;
          drawLayer();
        });
      } else {
        clearTimeout(drawTimer);
        drawTimer = setTimeout(drawLayer, 300);
      }
    }

    function syncScroll() {
      gutter.scrollTop = textarea.scrollTop;
      layer.style.transform = `translate(${-textarea.scrollLeft}px, ${-textarea.scrollTop}px)`;
    }

    function computeMatches() {
      find.query = findInput.value;
      find.matches = [];
      if (find.query) {
        const hay = find.matchCase ? textarea.value : textarea.value.toLowerCase();
        const needle = find.matchCase ? find.query : find.query.toLowerCase();
        for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) {
          find.matches.push(i);
          if (find.matches.length >= 5000) break;
        }
      }
      // Keep the current match near the cursor.
      const caret = textarea.selectionStart;
      find.current = find.matches.length ? Math.max(0, find.matches.findIndex((m) => m >= caret)) : -1;
      if (find.current === -1 && find.matches.length) find.current = 0;
      drawFind();
    }

    function drawFind() {
      count.textContent = find.query ? (find.matches.length ? `${find.current + 1} of ${find.matches.length}` : "No results") : "";
      count.classList.toggle("none", !!find.query && !find.matches.length);
      drawLayer();
    }

    function reveal(index) {
      const start = find.matches[index];
      if (start === undefined) return;
      const line = textarea.value.slice(0, start).split("\n").length - 1;
      const lineHeight = 20;
      const top = line * lineHeight;
      if (top < textarea.scrollTop || top > textarea.scrollTop + textarea.clientHeight - lineHeight * 2) {
        textarea.scrollTop = Math.max(0, top - textarea.clientHeight / 2);
      }
      textarea.setSelectionRange(start, start + find.query.length);
      syncScroll();
    }

    function step(dir) {
      if (!find.matches.length) return;
      find.current = (find.current + dir + find.matches.length) % find.matches.length;
      drawFind();
      reveal(find.current);
    }

    function openFind(withReplace) {
      find.open = true;
      find.replace = withReplace && !readOnly;
      findBar.classList.remove("hidden");
      replaceRow.classList.toggle("hidden", !find.replace);
      const selected = textarea.value.slice(textarea.selectionStart, textarea.selectionEnd);
      if (selected && !selected.includes("\n")) findInput.value = selected;
      computeMatches();
      findInput.focus();
      findInput.select();
    }

    function closeFind() {
      find.open = false;
      findBar.classList.add("hidden");
      drawLayer();
      textarea.focus();
    }

    function doReplace() {
      if (readOnly || !find.matches.length) return;
      const start = find.matches[find.current];
      replaceRange(textarea, start, start + find.query.length, replaceInput.value);
      computeMatches();
      reveal(find.current);
      replaceInput.focus();
    }

    function doReplaceAll() {
      if (readOnly || !find.matches.length || !find.query) return;
      const flags = find.matchCase ? "g" : "gi";
      const pattern = new RegExp(find.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
      const total = find.matches.length;
      replaceRange(textarea, 0, textarea.value.length, textarea.value.replace(pattern, () => replaceInput.value));
      computeMatches();
      toast(`Replaced ${total} match${total === 1 ? "" : "es"}`, "ok");
      replaceInput.focus();
    }

    textarea.addEventListener("input", () => {
      drawGutter();
      if (find.open) computeMatches();
      else scheduleDraw();
      onChange(textarea.value);
    });
    if (vars) {
      wireVarHover(textarea, () => layer);
      if (!readOnly) wireVarComplete(textarea, root, caretPointTextarea);
    }
    textarea.addEventListener("scroll", syncScroll);
    const E = window.DakiyaEditing;
    const noSelection = () => textarea.selectionStart === textarea.selectionEnd;
    // The current line with its newline, and where to cut so no empty line is left behind.
    const currentLine = () => {
      const text = textarea.value;
      const { start, end } = E.lineRange(text, textarea.selectionStart);
      const last = end >= text.length;
      return { text: text.slice(start, end) + "\n", cutFrom: last && start > 0 ? start - 1 : start, cutTo: last ? end : end + 1 };
    };
    // A whole line copied with Ctrl+C or Ctrl+X pastes back above the cursor's line.
    if (!readOnly) {
      textarea.addEventListener("paste", (e) => {
        const text = e.clipboardData ? e.clipboardData.getData("text/plain") : "";
        if (!lineClip || text.replace(/\r\n/g, "\n") !== lineClip || !noSelection()) return;
        e.preventDefault();
        const caret = textarea.selectionStart;
        const { start } = E.lineRange(textarea.value, caret);
        replaceRange(textarea, start, start, lineClip);
        textarea.setSelectionRange(caret + lineClip.length, caret + lineClip.length);
      });
    }
    textarea.addEventListener("keydown", (e) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && !e.altKey && !e.shiftKey && key === "c" && noSelection()) {
        e.preventDefault();
        const line = currentLine();
        lineClip = line.text;
        copyText(line.text).catch((err) => toast(errText(err), "error"));
      } else if (mod && key === "f") {
        e.preventDefault();
        openFind(false);
      } else if (mod && key === "h") {
        e.preventDefault();
        openFind(true);
      } else if (e.key === "F3") {
        e.preventDefault();
        if (!find.open) openFind(false);
        else step(e.shiftKey ? -1 : 1);
      } else if (e.key === "Escape" && find.open) {
        e.preventDefault();
        e.stopPropagation();
        closeFind();
      } else if (readOnly) {
        // Nothing else to handle in a read-only body.
      } else if (mod && !e.altKey && !e.shiftKey && key === "x" && noSelection()) {
        e.preventDefault();
        const line = currentLine();
        lineClip = line.text;
        copyText(line.text)
          .then(() => replaceRange(textarea, line.cutFrom, line.cutTo, ""))
          .catch((err) => toast(errText(err), "error"));
      } else if (mod && !e.altKey && (e.key === "/" || e.code === "Slash" || e.code === "NumpadDivide")) {
        e.preventDefault();
        const r = E.toggleComment(textarea.value, textarea.selectionStart, textarea.selectionEnd);
        replaceRange(textarea, r.from, r.to, r.text);
        textarea.setSelectionRange(r.selStart, r.selEnd);
      } else if (!mod && !e.altKey && WRAP_PAIRS[e.key] && !noSelection()) {
        e.preventDefault();
        const start = textarea.selectionStart;
        const inner = textarea.value.slice(start, textarea.selectionEnd);
        replaceRange(textarea, start, textarea.selectionEnd, e.key + inner + WRAP_PAIRS[e.key]);
        textarea.setSelectionRange(start + 1, start + 1 + inner.length);
      } else if (e.key === "Tab" && !e.shiftKey && !mod) {
        e.preventDefault();
        replaceRange(textarea, textarea.selectionStart, textarea.selectionEnd, "  ");
      } else if (e.key === "Enter" && !mod) {
        // Keep the indentation of the current line, one level deeper after { or [.
        e.preventDefault();
        const before = textarea.value.slice(0, textarea.selectionStart);
        const lineStart = before.lastIndexOf("\n") + 1;
        const indent = before.slice(lineStart).match(/^[ \t]*/)[0];
        const extra = /[{[]\s*$/.test(before) ? "  " : "";
        replaceRange(textarea, textarea.selectionStart, textarea.selectionEnd, "\n" + indent + extra);
      }
    });

    findInput.addEventListener("input", computeMatches);
    findInput.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        step(e.shiftKey ? -1 : 1);
      } else if (e.key === "Escape") {
        e.preventDefault();
        closeFind();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "h") {
        e.preventDefault();
        openFind(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        findInput.select();
      }
    });
    replaceInput.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && e.altKey) {
        e.preventDefault();
        doReplaceAll();
      } else if (e.key === "Enter") {
        e.preventDefault();
        doReplace();
      } else if (e.key === "Escape") {
        e.preventDefault();
        closeFind();
      }
    });
    caseBtn.onclick = () => {
      find.matchCase = !find.matchCase;
      caseBtn.setAttribute("aria-pressed", String(find.matchCase));
      caseBtn.classList.toggle("on", find.matchCase);
      computeMatches();
      findInput.focus();
    };
    prevBtn.onclick = () => step(-1);
    nextBtn.onclick = () => step(1);
    closeBtn.onclick = closeFind;
    replaceOne.onclick = doReplace;
    replaceAll.onclick = doReplaceAll;

    wrapBtn.addEventListener("click", () => {
      wrapOn = !wrapOn;
      localStorage.setItem(wrapKey, wrapOn ? "1" : "0");
      drawLayer();
      textarea.focus();
    });
    // The width decides where wrapped lines break, so redraw when the box changes size.
    let lastWidth = 0;
    new ResizeObserver(() => {
      if (textarea.clientWidth === lastWidth) return;
      lastWidth = textarea.clientWidth;
      if (wrapOn && rich) drawLayer();
    }).observe(textarea);

    drawGutter();
    drawLayer();
    return root;
  }

  // ---------- Rendering ----------

  // The request shown in the main area: the open request, or a saved response's snapshot.
  const activeDraft = () => (S.savedView ? S.savedView.draft : S.draft);
  const viewRO = () => !!S.savedView || isRO();

  // ---------- Workspace settings: visibility and sharing ----------

  const VISIBILITY_HELP = {
    public:
      "Everyone in the organisation, including people who join later, can open and edit this workspace and see its secret variable values. Nobody gets admin or can delete it.",
    private: "Only the people it is shared with can open it.",
  };

  // Workspace settings and the list of all workspaces open in tabs next to the requests, so they
  // are easy to close or come back to. They are not kept after a restart.
  const SETTINGS_TAB = "ws-settings";
  const ALL_WS_TAB = "all-ws";
  const ENV_TAB = "env";
  const FEEDBACK_TAB = "feedback";
  const SERVERS_TAB = "servers";
  const PAGE_TABS = {
    [ENV_TAB]: { page: "env", name: "Environments", icon: "◈", open: () => openEnvironmentsPage() },
    [SETTINGS_TAB]: { page: "wsettings", name: "Workspace settings", icon: "⚙", open: () => openWorkspaceSettings() },
    [ALL_WS_TAB]: { page: "allws", name: "All workspaces", icon: "▦", open: () => openAllWorkspaces() },
    [SERVERS_TAB]: { page: "servers", name: "Servers", icon: "⇄", open: () => openServersPage() },
  };
  // Feedback: the list is a fixed page tab, and every ticket gets a tab of its own ("fb-<n>").
  const ANALYTICS_TAB = "analytics";
  PAGE_TABS[ANALYTICS_TAB] = { page: "analytics", name: "Analytics", icon: "\u25a5", open: () => openAnalytics() };
  PAGE_TABS[FEEDBACK_TAB] = { page: "feedback", name: "Feedback", icon: "\u270e", open: () => openFeedbackList() };
  const pageDef = (id) => {
    if (PAGE_TABS[id]) return PAGE_TABS[id];
    const ticket = fbTicketOf(id);
    return ticket ? { page: "fbticket", name: `Feedback #${ticket}`, icon: "\u270e", open: () => openFeedbackTicket(ticket) } : null;
  };
  const pageTabOf = (page) => {
    if (page === "fbticket") return S.fb && S.fb.openId ? fbTabId(S.fb.openId) : null;
    return Object.keys(PAGE_TABS).find((id) => PAGE_TABS[id].page === page) || null;
  };

  function ensurePageTab(id) {
    if (S.tabs.some((t) => t.id === id)) return;
    const at = S.tabs.findIndex((t) => t.id === activeTabId());
    const ticket = S.fb && S.fb.tickets[fbTicketOf(id)];
    const name = ticket ? fbTabName(ticket) : pageDef(id).name;
    S.tabs.splice(at >= 0 ? at + 1 : S.tabs.length, 0, { id, kind: "page", name, state: null });
    saveTabs();
  }

  function wsListState() {
    S.wsPage = S.wsPage || { query: "", filter: "all", selected: new Set(), busy: false };
    return S.wsPage;
  }

  async function refreshWorkspaceList() {
    try {
      S.workspaces = await api("GET", "/api/workspaces/");
      const fresh = S.workspace && S.workspaces.find((w) => w.id === S.workspace.id);
      if (fresh) S.workspace = fresh;
    } catch (err) {
      toast(errText(err), "error");
    }
  }

  async function openPageTab(id) {
    if (S.page === "request" && !(await leaveDraft())) return false;
    ensurePageTab(id);
    S.page = PAGE_TABS[id].page;
    wsListState();
    renderAll();
    await refreshWorkspaceList();
    renderAll();
    return true;
  }

  async function openWorkspaceSettings() {
    if (!S.workspace || S.workspace.shared_only) return toast("Open a workspace first.", "error");
    await openPageTab(SETTINGS_TAB);
  }

  async function openAllWorkspaces() {
    const fresh = !S.tabs.some((t) => t.id === ALL_WS_TAB);
    if (fresh) wsListState().selected = new Set();
    await openPageTab(ALL_WS_TAB);
  }

  function closeWorkspaceSettings() {
    run(() => closeTab(SETTINGS_TAB));
  }

  async function setVisibility(ids, visibility) {
    const W = S.wsPage;
    W.busy = true;
    renderWorkspaceSettings();
    renderAllWorkspaces();
    try {
      const result = await api("POST", "/api/workspaces/visibility/", { ids, visibility });
      S.workspaces = await api("GET", "/api/workspaces/");
      const fresh = S.workspaces.find((w) => S.workspace && w.id === S.workspace.id);
      if (fresh) S.workspace = fresh;
      W.selected = new Set();
      toast(`${result.changed} workspace${result.changed === 1 ? "" : "s"} now ${visibility}.`, "ok");
    } finally {
      W.busy = false;
      renderAll();
    }
  }

  async function confirmVisibility(ids, visibility) {
    const what = ids.length === 1 ? "this workspace" : `${ids.length} workspaces`;
    const ok =
      visibility === "public"
        ? await confirmAction(`Make ${what} public? ${VISIBILITY_HELP.public}`, "Make public")
        : await confirmAction(`Make ${what} private? People who only have access because it is public will lose it.`, "Make private");
    if (ok) await setVisibility(ids, visibility);
  }

  function renderWorkspaceSettings() {
    const page = $("wsettings-page");
    if (S.page !== "wsettings" || !S.workspace) {
      page.replaceChildren();
      return;
    }
    const W = S.wsPage;
    const ws = S.workspace;
    const isOwner = ws.role === "admin";

    const segment = (value, label) =>
      el(
        "button",
        {
          class: "seg" + (ws.visibility === value ? " active" : ""),
          type: "button",
          disabled: !isOwner || W.busy,
          "aria-pressed": ws.visibility === value,
          onclick: () => ws.visibility !== value && run(() => confirmVisibility([ws.id], value)),
        },
        label,
      );
    const current = el(
      "div",
      { class: "ws-card" },
      el("h3", {}, ws.name),
      isLocal() ? null : el("div", { class: "seg-group", role: "group", "aria-label": "Visibility" }, segment("private", "Private"), segment("public", "Public")),
      isLocal() ? el("p", { class: "muted" }, "Stored locally on this computer.") : el("p", { class: "muted" }, VISIBILITY_HELP[ws.visibility]),
      isLocal() || isOwner ? null : el("p", { class: "muted" }, "Only a workspace admin can change this."),
      el(
        "div",
        { class: "row-actions" },
        isLocal() ? null : el("button", { class: "btn-secondary btn-small", type: "button", onclick: () => openShare("workspace") }, "Share with people…"),
        isOwner ? el("button", { class: "btn-secondary btn-small", type: "button", onclick: () => run(() => renameWorkspace(ws)) }, "Rename…") : null,
        isOwner ? el("button", { class: "danger-link btn-small", type: "button", onclick: () => run(() => deleteWorkspace(ws)) }, "Delete workspace…") : null,
      ),
    );

    redrawKeepingScroll(page, () => [
      el(
        "div",
        { class: "env-page-head" },
        el("h2", {}, "Workspace settings"),
        el("div", { class: "row-actions" }, el("button", { class: "btn-secondary btn-small", type: "button", title: `Close this tab (${fmtShortcut("Ctrl+W")})`, onclick: closeWorkspaceSettings }, "Close")),
      ),
      el(
        "div",
        { class: "admin-body" },
        current,
        el(
          "button",
          { class: "link-btn", type: "button", title: "Opens in a new tab", onclick: () => run(openAllWorkspaces) },
          "View all workspaces →",
        ),
      ),
    ]);
  }

  // Redraws a page without losing its scroll position (ticking a box must not jump to the top).
  function redrawKeepingScroll(page, build) {
    const scrollers = [...page.querySelectorAll(".admin-body, .admin-table")].map((n) => n.scrollTop);
    const own = page.scrollTop;
    page.replaceChildren(...build());
    page.querySelectorAll(".admin-body, .admin-table").forEach((n, i) => {
      if (scrollers[i]) n.scrollTop = scrollers[i];
    });
    page.scrollTop = own;
  }

  // Every workspace you can see, with bulk Make public / Make private for those you administer.
  function renderAllWorkspaces() {
    const page = $("allws-page");
    if (S.page !== "allws") {
      page.replaceChildren();
      return;
    }
    const W = wsListState();
    const q = W.query.trim().toLowerCase();
    const listed = S.workspaces.filter((w) => !w.shared_only);
    const shown = listed.filter((w) => (W.filter === "all" || w.visibility === W.filter) && (!q || w.name.toLowerCase().includes(q)));
    const selectable = shown.filter((w) => w.role === "admin");
    const picked = [...W.selected].filter((id) => listed.some((w) => w.id === id));
    const publicCount = listed.filter((w) => w.visibility === "public").length;

    const search = el("input", {
      class: "kv-input admin-search",
      type: "search",
      placeholder: "Search workspaces",
      value: W.query,
      spellcheck: false,
      oninput: (e) => {
        W.query = e.target.value;
        const pos = e.target.selectionStart;
        renderAllWorkspaces();
        const again = $("allws-page").querySelector(".admin-search");
        again.focus();
        again.setSelectionRange(pos, pos);
      },
    });
    const filter = el(
      "select",
      {
        class: "select",
        "aria-label": "Show",
        onchange: (e) => {
          W.filter = e.target.value;
          renderAllWorkspaces();
        },
      },
      ...[
        ["all", "All"],
        ["public", "Public"],
        ["private", "Private"],
      ].map(([v, l]) => el("option", { value: v, selected: W.filter === v }, l)),
    );
    const bulk = (visibility, label) =>
      el(
        "button",
        {
          class: visibility === "public" ? "btn-primary btn-small" : "btn-secondary btn-small",
          type: "button",
          disabled: !picked.length || W.busy,
          onclick: () => run(() => confirmVisibility(picked, visibility)),
        },
        `${label}${picked.length ? ` (${picked.length})` : ""}`,
      );

    const allBox = el("input", {
      type: "checkbox",
      class: "kv-check",
      "aria-label": "Select all shown",
      checked: selectable.length > 0 && selectable.every((w) => W.selected.has(w.id)),
      disabled: !selectable.length,
      onchange: (e) => {
        selectable.forEach((w) => (e.target.checked ? W.selected.add(w.id) : W.selected.delete(w.id)));
        renderAllWorkspaces();
      },
    });
    const local = isLocal();
    const row = (w) =>
      el(
        "div",
        { class: "admin-row ws-row" + (local ? " local" : ""), role: "row" },
        local
          ? null
          : el("input", {
              type: "checkbox",
              class: "kv-check",
              "aria-label": `Select ${w.name}`,
              checked: W.selected.has(w.id),
              disabled: w.role !== "admin",
              title: w.role === "admin" ? "" : "Only a workspace admin can change this.",
              onchange: (e) => {
                if (e.target.checked) W.selected.add(w.id);
                else W.selected.delete(w.id);
                renderAllWorkspaces();
              },
            }),
        el("span", { title: w.name }, w.name),
        local ? null : el("span", { class: "status-pill " + (w.visibility === "public" ? "on" : "off") }, w.visibility === "public" ? "Public" : "Private"),
        el("span", { class: "muted" }, ROLE_NAMES[w.role] || "None"),
      );
    const table = el(
      "div",
      { class: "admin-table", role: "table" },
      el(
        "div",
        { class: "admin-row ws-row admin-head" + (local ? " local" : ""), role: "row" },
        local ? null : allBox,
        ...(local ? ["Workspace", "Your role"] : ["Workspace", "Visibility", "Your role"]).map((t) => el("span", { role: "columnheader" }, t)),
      ),
      ...shown.map(row),
      shown.length ? null : el("p", { class: "muted admin-empty" }, "No workspace matches."),
    );

    redrawKeepingScroll(page, () => [
      el(
        "div",
        { class: "env-page-head" },
        el("h2", {}, "All workspaces"),
        el("div", { class: "row-actions" }, el("button", { class: "btn-secondary btn-small", type: "button", title: `Close this tab (${fmtShortcut("Ctrl+W")})`, onclick: () => run(() => closeTab(ALL_WS_TAB)) }, "Close")),
      ),
      el(
        "div",
        { class: "admin-body" },
        el("p", { class: "muted" }, local ? "Your local workspaces on this computer." : "Make several workspaces public or private at once. You can change the ones where you are an admin."),
        el(
          "div",
          { class: "admin-toolbar" },
          search,
          local ? null : filter,
          local ? null : el("span", { class: "muted" }, `${publicCount} public of ${listed.length}`),
          el("span", { class: "grow-text" }),
          local ? null : bulk("public", "Make public"),
          local ? null : bulk("private", "Make private"),
        ),
        table,
      ),
    ]);
  }

  // ---------- Users and roles (admins only) ----------

  const ROLE_NAMES = { admin: "Admin", editor: "Editor", viewer: "Viewer", beta: "Beta tester" };
  const ROLE_HELP = {
    admin: "Manages users and can see every workspace shared with them.",
    editor: "Creates and edits workspaces, collections and requests.",
    viewer: "Reads what is shared with them; cannot edit.",
    beta: "Outside tester. Works only in workspaces of their own; never sees company workspaces or people.",
  };
  const AUDIT_TEXT = {
    "user.create": "created user",
    "user.update": "changed user",
    "user.delete": "deleted user",
    "user.reset_password": "reset the password of",
    "workspace.visibility": "changed visibility of",
    "workspace.rename": "renamed workspace to",
    "workspace.delete": "deleted workspace",
    "access.revoke_workspace": "removed workspace access of",
    "access.revoke_collection": "removed collection access of",
    "password.change": "changed their password",
    "password.wrong": "entered a wrong current password",
  };

  function isAdmin() {
    return !!(S.me && S.me.is_admin);
  }

  function whenText(value) {
    if (!value) return "Never";
    const date = new Date(value);
    const mins = Math.round((Date.now() - date.getTime()) / 60000);
    if (mins < 2) return "Just now";
    if (mins < 60) return `${mins} min ago`;
    if (mins < 60 * 24) return `${Math.round(mins / 60)} h ago`;
    return date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  }

  async function openAdminPage() {
    if (!isAdmin()) return toast("Only Dakiya admins can manage users.", "error");
    if (S.page === "request" && !(await leaveDraft())) return;
    S.page = "admin";
    S.admin = S.admin || { tab: "users", users: [], audit: [], query: "", loaded: false };
    renderAll();
    await reloadAdmin();
  }

  function closeAdminPage() {
    S.page = "request";
    renderAll();
  }

  async function reloadAdmin() {
    try {
      if (S.admin.tab === "audit") S.admin.audit = await api("GET", "/api/admin/audit/");
      else S.admin.users = await api("GET", "/api/admin/users/");
      S.admin.loaded = true;
      S.admin.error = null;
    } catch (err) {
      S.admin.error = errText(err);
    }
    renderAdminPage();
  }

  function adminAvatar(user, cls = "avatar-sm") {
    const node = el("span", { class: cls }, initials(user));
    node.style.setProperty("--avatar", avatarColour(user.username));
    return node;
  }

  function renderAdminPage() {
    const page = $("admin-page");
    if (S.page !== "admin") {
      page.replaceChildren();
      return;
    }
    const A = S.admin;
    const tab = (key, label) =>
      el(
        "button",
        {
          class: "tab" + (A.tab === key ? " active" : ""),
          type: "button",
          onclick: () => {
            if (A.tab === key) return;
            A.tab = key;
            renderAdminPage();
            run(reloadAdmin);
          },
        },
        label,
      );

    const head = el(
      "div",
      { class: "env-page-head" },
      el("h2", {}, "Users and roles"),
      el(
        "div",
        { class: "row-actions" },
        el("button", { class: "btn-secondary btn-small", type: "button", title: "Add many users from a CSV file", onclick: () => run(openImportUsers) }, "Import CSV…"),
        el("button", { class: "btn-primary btn-small", type: "button", onclick: () => run(openAddUser) }, "+ Add user"),
        el("button", { class: "btn-secondary btn-small", type: "button", onclick: closeAdminPage }, "Back to requests"),
      ),
    );

    let body;
    if (A.error) body = el("p", { class: "error-text" }, A.error);
    else if (!A.loaded) body = skeletonRows(["w90", "w90", "w90", "w90", "w90"], "tall");
    else body = A.tab === "audit" ? auditTable() : usersTable();

    page.replaceChildren(head, el("div", { class: "tabs" }, tab("users", "Users"), tab("audit", "Audit log")), body);
  }

  function usersTable() {
    const A = S.admin;
    const q = A.query.trim().toLowerCase();
    const rows = A.users.filter(
      (u) => !q || [u.username, u.display_name, u.email].some((v) => (v || "").toLowerCase().includes(q)),
    );
    const search = el("input", {
      class: "kv-input admin-search",
      type: "search",
      placeholder: "Search by name, username or email",
      value: A.query,
      spellcheck: false,
      oninput: (e) => {
        A.query = e.target.value;
        const pos = e.target.selectionStart;
        renderAdminPage();
        const again = $("admin-page").querySelector(".admin-search");
        again.focus();
        again.setSelectionRange(pos, pos);
      },
    });
    const active = A.users.filter((u) => u.active).length;
    const summary = el("span", { class: "muted" }, `${active} active, ${A.users.length - active} disabled`);

    const table = el(
      "div",
      { class: "admin-table", role: "table" },
      el(
        "div",
        { class: "admin-row admin-head", role: "row" },
        ...["User", "Role", "Status", "Access", "Last seen", ""].map((t) => el("span", { role: "columnheader" }, t)),
      ),
      ...rows.map(userRow),
      rows.length ? null : el("p", { class: "muted admin-empty" }, q ? "No user matches." : "No users yet."),
    );
    return el("div", { class: "admin-body" }, el("div", { class: "admin-toolbar" }, search, summary), table);
  }

  function userRow(u) {
    const self = S.me && u.username === S.me.username;
    const role = el(
      "select",
      {
        class: "select role-select",
        "aria-label": `Role of ${u.username}`,
        disabled: self,
        title: self ? "You cannot change your own role." : ROLE_HELP[u.role],
        onchange: (e) => run(() => changeRole(u, e.target.value, e.target)),
      },
      ...Object.entries(ROLE_NAMES).map(([value, label]) => el("option", { value, selected: value === u.role }, label)),
    );
    const more = el("button", { class: "icon-btn", type: "button", title: "More", "aria-label": `Actions for ${u.username}` }, "⋯");
    more.addEventListener("click", (e) => {
      e.stopPropagation();
      const r = more.getBoundingClientRect();
      showMenu(
        r.right - 200,
        r.bottom + 4,
        [
          { label: "Access and details…", action: () => run(() => openUserDetail(u.username)) },
          { label: "Reset password…", disabled: self, action: () => run(() => resetPassword(u)) },
          u.active
            ? { label: "Disable", disabled: self, action: () => run(() => setActive(u, false)) }
            : { label: "Enable", action: () => run(() => setActive(u, true)) },
          "-",
          { label: "Delete…", danger: true, disabled: self, action: () => run(() => deleteUser(u)) },
        ],
        more,
      );
    });
    const access = u.workspaces + u.collections;
    return el(
      "div",
      { class: "admin-row" + (u.active ? "" : " disabled-user"), role: "row" },
      el(
        "button",
        { class: "admin-user", type: "button", title: "Access and details", onclick: () => run(() => openUserDetail(u.username)) },
        adminAvatar(u),
        el(
          "span",
          { class: "admin-user-text" },
          el("strong", { class: "grow-text" }, u.display_name || u.username, self ? el("span", { class: "muted" }, " (you)") : null),
          el("span", { class: "muted grow-text" }, `${u.username} · ${u.email || "no email"}`),
        ),
      ),
      role,
      el("span", { class: "status-pill " + (u.active ? "on" : "off") }, u.active ? "Active" : "Disabled"),
      el("span", { class: "muted" }, access ? `${u.workspaces} ws · ${u.collections} col` : "None"),
      el("span", { class: "muted" }, whenText(u.last_seen_at)),
      more,
    );
  }

  function replaceUser(updated) {
    S.admin.users = S.admin.users.map((u) => (u.username === updated.username ? { ...u, ...updated, last_seen_at: updated.last_seen_at || u.last_seen_at } : u));
  }

  async function changeRole(u, role, select) {
    if (role === u.role) return;
    if (role === "admin" && !(await confirmAction(`Make ${u.display_name || u.username} an admin? Admins can add, change and delete every user.`, "Make admin"))) {
      select.value = u.role;
      return;
    }
    try {
      replaceUser(await api("PATCH", `/api/admin/users/${encodeURIComponent(u.username)}/`, { role }));
      toast(`${u.username} is now ${ROLE_NAMES[role].toLowerCase()}.`);
    } catch (err) {
      select.value = u.role;
      throw err;
    }
    renderAdminPage();
  }

  async function setActive(u, active) {
    if (!active) {
      const ok = await confirmAction(
        `Disable ${u.display_name || u.username}? They are signed out of Dakiya within a minute and cannot sign in until enabled again. Their work stays.`,
        "Disable",
      );
      if (!ok) return;
    }
    replaceUser(await api("PATCH", `/api/admin/users/${encodeURIComponent(u.username)}/`, { active }));
    toast(active ? `${u.username} is enabled.` : `${u.username} is disabled.`);
    renderAdminPage();
  }

  async function deleteUser(u) {
    const ok = await confirmAction(
      `Delete ${u.display_name || u.username} (${u.username}) from the directory? They lose sign-in at once. This cannot be undone; disabling is reversible. Their collections and requests stay.`,
      "Delete user",
    );
    if (!ok) return;
    await api("DELETE", `/api/admin/users/${encodeURIComponent(u.username)}/`);
    S.admin.users = S.admin.users.filter((x) => x.username !== u.username);
    toast(`${u.username} was deleted.`);
    renderAdminPage();
  }

  async function resetPassword(u) {
    const ok = await confirmAction(
      `Reset the password of ${u.display_name || u.username}? Their current password stops working. You get a temporary one to pass on.`,
      "Reset password",
    );
    if (!ok) return;
    const res = await api("POST", `/api/admin/users/${encodeURIComponent(u.username)}/reset-password/`, {});
    showTemporaryPassword(u.username, res.temporary_password, "Password reset");
  }

  // Shows a new password once. It is never stored by the app.
  function showTemporaryPassword(username, password, title) {
    const value = el("input", { class: "kv-input mono temp-password", value: password, readonly: true, spellcheck: false });
    const copy = el("button", { class: "btn-secondary", type: "button" }, "Copy");
    copy.addEventListener("click", () =>
      run(async () => {
        await navigator.clipboard.writeText(password);
        copy.textContent = "Copied";
      }),
    );
    const dlg = showDialog(
      title,
      el(
        "div",
        { class: "dialog-body" },
        el("p", {}, `Temporary password for ${username}. It is shown only now. Share it privately; they must choose their own password the first time they sign in.`),
        el("div", { class: "row-actions" }, value, copy),
        el(
          "div",
          { class: "dialog-actions" },
          el("button", { class: "btn-primary", type: "button", onclick: () => dlg.close() }, "Done"),
        ),
      ),
    );
    value.focus();
    value.select();
  }

  // ----- Add many users from a CSV -----

  const IMPORT_SAMPLE = "email,name,role\nmeera.k@company.com,Meera K,editor\nsam.roy@company.com,,viewer";

  function openImportUsers() {
    const text = el("textarea", { class: "kv-input mono import-text", rows: 7, spellcheck: false, placeholder: IMPORT_SAMPLE });
    const file = el("input", { type: "file", accept: ".csv,text/csv,text/plain", class: "hidden" });
    const choose = el("button", { class: "btn-secondary btn-small", type: "button", onclick: () => file.click() }, "Choose file…");
    const fileName = el("span", { class: "muted" });
    const preview = el("div", { class: "import-preview" });
    const error = el("p", { class: "error-text hidden" });
    const check = el("button", { class: "btn-secondary", type: "button" }, "Check");
    const submit = el("button", { class: "btn-primary", type: "submit", disabled: true }, "Add users");
    let checked = null; // the text the last good check was for
    let dlg;

    const fail = (msg) => {
      error.textContent = msg;
      error.classList.toggle("hidden", !msg);
    };
    const reset = () => {
      checked = null;
      submit.disabled = true;
      submit.textContent = "Add users";
      preview.replaceChildren();
      fail("");
    };
    text.addEventListener("input", reset);
    file.addEventListener("change", () => {
      const f = file.files && file.files[0];
      if (!f) return;
      if (f.size > 256 * 1024) return fail("The file is larger than 256 KB. Split it into smaller files.");
      f.text()
        .then((t) => {
          text.value = t;
          fileName.textContent = f.name;
          reset();
          return runCheck();
        })
        .catch((err) => fail(errText(err)));
      file.value = "";
    });

    const drawPreview = (rows, errors) => {
      const byLine = new Map(errors.map((e) => [e.line, e.messages]));
      preview.replaceChildren(
        el(
          "p",
          { class: errors.length ? "error-text" : "muted" },
          errors.length
            ? `${errors.length} of ${rows.length} row${rows.length === 1 ? " has" : "s have"} problems. Fix them and check again; nobody is added until every row is right.`
            : `${rows.length} user${rows.length === 1 ? "" : "s"} ready to add. Each gets a generated password and must choose their own at first sign-in.`,
        ),
        el(
          "div",
          { class: "import-table" },
          el("div", { class: "import-row import-head" }, el("span", {}, "Line"), el("span", {}, "Username"), el("span", {}, "Name"), el("span", {}, "Email"), el("span", {}, "Role")),
          ...rows.map((r) => {
            const problems = byLine.get(r.line);
            return el(
              "div",
              { class: "import-row" + (problems ? " bad" : "") },
              el("span", { class: "muted" }, String(r.line)),
              el("span", { class: "mono" }, r.username),
              el("span", {}, r.display_name),
              el("span", {}, r.email),
              el("span", {}, ROLE_NAMES[r.role] || r.role),
              problems ? el("span", { class: "import-problem" }, problems.join(" · ")) : null,
            );
          }),
        ),
      );
    };

    const runCheck = async () => {
      const csv = text.value;
      if (!csv.trim()) return fail("Choose a CSV file or paste its text.");
      fail("");
      check.disabled = true;
      try {
        const res = await api("POST", "/api/admin/users/import/", { csv, dry_run: true });
        drawPreview(res.rows, res.errors);
        if (!res.errors.length) {
          checked = csv;
          submit.disabled = false;
          submit.textContent = `Add ${res.rows.length} user${res.rows.length === 1 ? "" : "s"}`;
        }
      } catch (err) {
        preview.replaceChildren();
        fail(errText(err));
      } finally {
        check.disabled = false;
      }
    };
    check.addEventListener("click", () => run(runCheck));

    const form = el(
      "form",
      {
        class: "dialog-body",
        onsubmit: (e) => {
          e.preventDefault();
          if (checked === null || checked !== text.value) return run(runCheck);
          submit.disabled = true;
          fail("");
          api("POST", "/api/admin/users/import/", { csv: checked })
            .then((res) => {
              dlg.close();
              run(reloadAdmin);
              showImportedPasswords(res.created || [], res.failed || []);
            })
            .catch((err) => {
              fail(errText(err));
              submit.disabled = false;
            });
        },
      },
      el(
        "p",
        { class: "muted" },
        "First row names the columns: email (required), name, username, role. A blank name or username comes from the email; a blank role is Viewer. Roles: admin, editor, viewer, beta.",
      ),
      el("div", { class: "row-actions" }, choose, fileName, file),
      text,
      preview,
      error,
      el(
        "div",
        { class: "dialog-actions" },
        el("button", { class: "btn-secondary", type: "button", onclick: () => dlg.close() }, "Cancel"),
        check,
        submit,
      ),
    );
    dlg = showDialog("Import users from CSV", form);
    dlg.node && dlg.node.classList.add("dialog-wide");
    text.focus();
  }

  const csvCell = (v) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

  // The passwords are shown once: copy them or save them to a file, then hand them out privately.
  function showImportedPasswords(created, failed) {
    const lines = ["username,name,email,role,temporary_password", ...created.map((u) => [u.username, u.display_name, u.email, u.role, u.temporary_password].map(csvCell).join(","))];
    const csvText = lines.join("\r\n") + "\r\n";
    let saved = false;
    const save = el("button", { class: "btn-secondary", type: "button" }, "Save as CSV…");
    save.addEventListener("click", () =>
      run(async () => {
        const stamp = new Date().toISOString().slice(0, 10);
        if (await invoke("save_text_file", { name: `dakiya-new-users-${stamp}.csv`, contents: csvText })) {
          saved = true;
          toast("Saved. Delete the file once the passwords are handed out.", "ok");
        }
      }),
    );
    const copy = el("button", { class: "btn-secondary", type: "button" }, "Copy all");
    copy.addEventListener("click", () =>
      run(async () => {
        await navigator.clipboard.writeText(created.map((u) => `${u.username}\t${u.temporary_password}`).join("\n"));
        saved = true;
        toast("Copied to clipboard", "ok", 1600);
      }),
    );
    const body = el(
      "div",
      { class: "dialog-body" },
      created.length
        ? el("p", {}, `${created.length} user${created.length === 1 ? "" : "s"} added. These passwords are shown only now. Share each one privately; everyone must choose their own password the first time they sign in.`)
        : el("p", { class: "error-text" }, "Nobody was added."),
      failed.length
        ? el(
            "div",
            { class: "error-text" },
            el("p", {}, `${failed.length} not added:`),
            ...failed.map((f) => el("p", {}, `Line ${f.line}, ${f.username}: ${f.message}`)),
          )
        : null,
      created.length
        ? el(
            "div",
            { class: "import-table" },
            el("div", { class: "import-row pw import-head" }, el("span", {}, "Username"), el("span", {}, "Name"), el("span", {}, "Temporary password")),
            ...created.map((u) =>
              el("div", { class: "import-row pw" }, el("span", { class: "mono" }, u.username), el("span", {}, u.display_name), el("span", { class: "mono temp-password" }, u.temporary_password)),
            ),
          )
        : null,
      el(
        "div",
        { class: "dialog-actions" },
        created.length ? copy : null,
        created.length ? save : null,
        el(
          "button",
          {
            class: "btn-primary",
            type: "button",
            onclick: () =>
              run(async () => {
                if (created.length && !saved && !(await confirmAction("Close without copying or saving the passwords? They cannot be shown again; you would need to reset each one.", "Close"))) return;
                dlg.close();
              }),
          },
          "Done",
        ),
      ),
    );
    const dlg = showDialog("Users added", body, null, { sticky: true });
    dlg.node && dlg.node.classList.add("dialog-wide");
  }

  function openAddUser() {
    const username = el("input", { class: "kv-input", placeholder: "e.g. meera.k", spellcheck: false, autocomplete: "off" });
    const name = el("input", { class: "kv-input", placeholder: "Full name", spellcheck: false });
    const email = el("input", { class: "kv-input", type: "email", placeholder: "name@company.com", spellcheck: false });
    const role = el(
      "select",
      { class: "select" },
      ...Object.entries(ROLE_NAMES).map(([v, l]) => el("option", { value: v, selected: v === "editor" }, l)),
    );
    const help = el("span", { class: "muted field-help" }, ROLE_HELP.editor);
    role.addEventListener("change", () => (help.textContent = ROLE_HELP[role.value]));
    const error = el("p", { class: "error-text hidden" });
    const submit = el("button", { class: "btn-primary", type: "submit" }, "Add user");
    let dlg;
    const form = el(
      "form",
      {
        class: "dialog-body",
        onsubmit: (e) => {
          e.preventDefault();
          submit.disabled = true;
          error.classList.add("hidden");
          api("POST", "/api/admin/users/", {
            username: username.value.trim(),
            display_name: name.value.trim(),
            email: email.value.trim(),
            role: role.value,
          })
            .then((res) => {
              dlg.close();
              S.admin.users = [...S.admin.users, res.user].sort((a, b) => a.username.localeCompare(b.username));
              renderAdminPage();
              showTemporaryPassword(res.user.username, res.temporary_password, "User added");
            })
            .catch((err) => {
              error.textContent = errText(err);
              error.classList.remove("hidden");
              submit.disabled = false;
            });
        },
      },
      labelled("Username", username),
      el("span", { class: "muted field-help" }, "Lowercase letters, digits, dots, dashes or underscores. Used to sign in; cannot change later."),
      labelled("Display name", name),
      labelled("Email", email),
      labelled("Role", role),
      help,
      error,
      el(
        "div",
        { class: "dialog-actions" },
        el("button", { class: "btn-secondary", type: "button", onclick: () => dlg.close() }, "Cancel"),
        submit,
      ),
    );
    dlg = showDialog("Add user", form);
    username.focus();
  }

  async function openUserDetail(username) {
    const u = await api("GET", `/api/admin/users/${encodeURIComponent(username)}/`);
    const self = S.me && u.username === S.me.username;
    const name = el("input", { class: "kv-input", value: u.display_name, spellcheck: false });
    const email = el("input", { class: "kv-input", type: "email", value: u.email, spellcheck: false });
    const error = el("p", { class: "error-text hidden" });
    const save = el("button", { class: "btn-primary", type: "submit" }, "Save");
    let dlg;

    const accessList = el("div", { class: "access-list" });
    const drawAccess = () =>
      accessList.replaceChildren(
        ...(u.access.length
          ? u.access.map((a) =>
              el(
                "div",
                { class: "access-row" },
                el("span", { class: "access-kind" }, a.kind === "workspace" ? "Workspace" : "Collection"),
                el("span", { class: "grow-text", title: a.workspace ? `${a.workspace} / ${a.name}` : a.name }, a.workspace ? `${a.workspace} / ${a.name}` : a.name),
                el("span", { class: "role-tag" }, ROLE_NAMES[a.role] || a.role),
                el(
                  "button",
                  {
                    class: "danger-link btn-small",
                    type: "button",
                    onclick: () =>
                      run(async () => {
                        if (!(await confirmAction(`Remove ${u.username}'s access to "${a.name}"?`, "Remove access"))) return;
                        await api("DELETE", `/api/admin/users/${encodeURIComponent(u.username)}/access/${a.kind}/${a.id}/`);
                        u.access = u.access.filter((x) => !(x.kind === a.kind && x.id === a.id));
                        drawAccess();
                        run(reloadAdmin);
                      }),
                  },
                  "Remove",
                ),
              ),
            )
          : [el("p", { class: "muted" }, "Not a member of any workspace or collection.")]),
      );
    drawAccess();

    const form = el(
      "form",
      {
        class: "dialog-body",
        onsubmit: (e) => {
          e.preventDefault();
          const changes = {};
          if (name.value.trim() !== u.display_name) changes.display_name = name.value.trim();
          if (email.value.trim() !== u.email) changes.email = email.value.trim();
          if (!Object.keys(changes).length) return dlg.close();
          save.disabled = true;
          api("PATCH", `/api/admin/users/${encodeURIComponent(u.username)}/`, changes)
            .then((updated) => {
              replaceUser(updated);
              renderAdminPage();
              dlg.close();
              toast("Saved.");
            })
            .catch((err) => {
              error.textContent = errText(err);
              error.classList.remove("hidden");
              save.disabled = false;
            });
        },
      },
      el(
        "div",
        { class: "account-head" },
        adminAvatar(u, "avatar-lg"),
        el(
          "div",
          { class: "account-text" },
          el("strong", { class: "grow-text" }, u.username, self ? el("span", { class: "muted" }, " (you)") : null),
          el("span", { class: "muted" }, `${ROLE_NAMES[u.role]} · ${u.active ? "Active" : "Disabled"} · last seen ${whenText(u.last_seen_at).toLowerCase()}`),
        ),
      ),
      labelled("Display name", name),
      labelled("Email", email),
      el("strong", { class: "access-title" }, "Access"),
      accessList,
      error,
      el(
        "div",
        { class: "dialog-actions" },
        el("button", { class: "btn-secondary", type: "button", onclick: () => dlg.close() }, "Close"),
        save,
      ),
    );
    dlg = showDialog(u.display_name || u.username, form);
  }

  function auditTable() {
    const rows = S.admin.audit;
    if (!rows.length) return el("p", { class: "muted" }, "No changes yet.");
    const detail = (e) => {
      const d = e.details || {};
      if (e.action === "user.update")
        return Object.entries(d)
          .map(([k, v]) => `${k.replace("_", " ")}: ${v.from} → ${v.to}`)
          .join(", ");
      if (e.action === "user.create") return `${ROLE_NAMES[d.role] || d.role}, ${d.email}`;
      if (e.action.startsWith("access.")) return `${d.name} (${d.role})`;
      return "";
    };
    return el(
      "div",
      { class: "admin-body" },
      el(
        "div",
        { class: "audit-list" },
        ...rows.map((e) =>
          el(
            "div",
            { class: "audit-row" },
            el("span", { class: "muted audit-when", title: new Date(e.created_at).toLocaleString("en-IN") }, whenText(e.created_at)),
            el(
              "span",
              { class: "audit-text" },
              el("strong", {}, e.actor),
              ` ${AUDIT_TEXT[e.action] || e.action} `,
              e.action.startsWith("password.") ? null : el("strong", {}, e.target),
              detail(e) ? el("span", { class: "muted" }, ` · ${detail(e)}`) : null,
            ),
          ),
        ),
      ),
    );
  }

  // Any user: change their own password. Needs the current one.
  // A new user, or one whose password an admin reset, must choose their own before anything else.
  // Closing the dialog signs out. Returns true once the password is changed.
  function forcePasswordChange() {
    return new Promise((resolve) => {
      let done = false;
      openChangePassword({
        forced: true,
        onDone: () => {
          done = true;
          resolve(true);
        },
        onClose: () => {
          if (done) return;
          resolve(false);
          run(async () => {
            await invoke("logout");
            showLogin();
          });
        },
      });
    });
  }

  function openChangePassword({ forced = false, onDone = null, onClose = null } = {}) {
    const current = el("input", { class: "kv-input", type: "password", autocomplete: "current-password" });
    const next = el("input", { class: "kv-input", type: "password", autocomplete: "new-password" });
    const again = el("input", { class: "kv-input", type: "password", autocomplete: "new-password" });
    const error = el("p", { class: "error-text hidden" });
    const submit = el("button", { class: "btn-primary", type: "submit" }, "Change password");
    const fail = (text) => {
      error.textContent = text;
      error.classList.remove("hidden");
      submit.disabled = false;
    };
    let dlg;
    const form = el(
      "form",
      {
        class: "dialog-body",
        onsubmit: (e) => {
          e.preventDefault();
          if (next.value.length < 12) return fail("Use at least 12 characters.");
          if (next.value !== again.value) return fail("The new passwords do not match.");
          submit.disabled = true;
          error.classList.add("hidden");
          api("POST", "/api/me/password/", { current_password: current.value, new_password: next.value })
            .then(() => {
              if (onDone) onDone();
              dlg.close();
              toast(forced ? "Password changed. Welcome to Dakiya." : "Password changed. Use it the next time you sign in.", "ok");
            })
            .catch((err) => fail(errText(err)));
        },
      },
      forced
        ? el("p", {}, "Your account has a temporary password from an admin. Choose your own password to go on.")
        : null,
      labelled(forced ? "Temporary password" : "Current password", current),
      labelled("New password", next),
      el("span", { class: "muted field-help" }, "At least 12 characters."),
      labelled("Repeat new password", again),
      error,
      el(
        "div",
        { class: "dialog-actions" },
        el("button", { class: "btn-secondary", type: "button", onclick: () => dlg.close() }, forced ? "Sign out" : "Cancel"),
        submit,
      ),
    );
    dlg = showDialog(forced ? "Choose your password" : "Change password", form, onClose, { sticky: forced });
    current.focus();
  }

  // ---------- Feedback: tickets from users, answered by admins ----------

  // The list is one page tab; each ticket opens in its own tab (ids "fb-<n>"). Users see their own
  // tickets, admins see everyone's. Screenshots travel as base64 through the normal API bridge.
  const FB_KINDS = { feature: "Feature request", suggestion: "Suggestion", enhancement: "Enhancement", bug: "Bug" };
  const FB_MAX_IMAGES = 5;
  const FB_MAX_BYTES = 5 * 1024 * 1024;
  const FB_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

  const fbTabId = (id) => `fb-${id}`;
  const fbTicketOf = (tabId) => (typeof tabId === "string" && /^fb-\d+$/.test(tabId) ? Number(tabId.slice(3)) : null);

  function fbState() {
    S.fb = S.fb || {
      list: null,
      error: null,
      query: "",
      kind: "all",
      status: null, // chosen on first load: admins start on Open
      tickets: {}, // id -> ticket detail
      errors: {}, // id -> load error
      replies: {}, // id -> { text, items } reply being written
      openId: null,
      busy: false,
      images: {}, // image id -> Promise of a data URL
    };
    return S.fb;
  }

  const fbBadge = (kind) => el("span", { class: `fb-badge fb-${kind}` }, FB_KINDS[kind] || kind);

  async function openFeedbackList() {
    if (S.page === "request" && !(await leaveDraft())) return;
    const F = fbState();
    if (F.status === null) F.status = isAdmin() ? "open" : "all";
    ensurePageTab(FEEDBACK_TAB);
    S.page = "feedback";
    renderAll();
    await reloadFeedbackList();
  }

  async function reloadFeedbackList() {
    const F = fbState();
    try {
      const data = await api("GET", "/api/feedback/");
      F.list = data.results;
      F.error = null;
    } catch (err) {
      F.error = errText(err);
    }
    renderFeedbackList();
  }

  async function openFeedbackTicket(id) {
    if (S.page === "request" && !(await leaveDraft())) return;
    const F = fbState();
    F.openId = id;
    ensurePageTab(fbTabId(id));
    S.page = "fbticket";
    renderAll();
    await reloadFeedbackTicket(id);
  }

  async function reloadFeedbackTicket(id) {
    const F = fbState();
    try {
      F.tickets[id] = await api("GET", `/api/feedback/${id}/`);
      delete F.errors[id];
      renameTab(fbTabId(id), fbTabName(F.tickets[id]));
    } catch (err) {
      F.errors[id] = errText(err);
    }
    if (F.openId === id) renderFeedbackTicket();
    renderTabs();
  }

  const fbTabName = (t) => `#${t.id} ${t.title}`;

  function renameTab(id, name) {
    const tab = S.tabs.find((t) => t.id === id);
    if (tab) tab.name = name;
  }

  // ----- Images -----

  function readImage(file) {
    return new Promise((resolve, reject) => {
      if (!FB_TYPES.includes(file.type)) return reject(new Error("Only PNG, JPEG, GIF and WebP images can be attached."));
      if (file.size > FB_MAX_BYTES) return reject(new Error(`"${file.name || "Image"}" is over ${FB_MAX_BYTES / (1024 * 1024)} MB.`));
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Could not read the image."));
      reader.onload = () => {
        const url = String(reader.result);
        resolve({ name: file.name || "screenshot.png", data: url.slice(url.indexOf(",") + 1), url, size: file.size });
      };
      reader.readAsDataURL(file);
    });
  }

  // Attach buttons, paste and drag-and-drop for one composer. `state.items` holds the images.
  function attachments(state, textarea) {
    const strip = el("div", { class: "fb-attach-strip" });
    const draw = () => {
      strip.replaceChildren(
        ...state.items.map((item, i) =>
          el(
            "div",
            { class: "fb-attach", title: item.name },
            el("img", { src: item.url, alt: item.name }),
            el(
              "button",
              {
                class: "fb-attach-remove",
                type: "button",
                "aria-label": `Remove ${item.name}`,
                onclick: () => {
                  state.items.splice(i, 1);
                  draw();
                },
              },
              icon("close"),
            ),
          ),
        ),
      );
    };
    const add = async (files) => {
      for (const file of files) {
        if (state.items.length >= FB_MAX_IMAGES) return toast(`At most ${FB_MAX_IMAGES} images each time.`, "error");
        try {
          state.items.push(await readImage(file));
        } catch (err) {
          toast(errText(err), "error");
        }
      }
      draw();
    };
    const picker = el("input", {
      type: "file",
      accept: FB_TYPES.join(","),
      multiple: true,
      class: "hidden",
      onchange: () => {
        add([...picker.files]);
        picker.value = "";
      },
    });
    const button = el(
      "button",
      { class: "btn-secondary btn-small", type: "button", title: "Attach screenshots. You can also paste or drop them.", onclick: () => picker.click() },
      "Attach image",
    );
    textarea.addEventListener("paste", (e) => {
      const files = [...(e.clipboardData ? e.clipboardData.files : [])].filter((f) => f.type.startsWith("image/"));
      if (!files.length) return;
      e.preventDefault();
      add(files);
    });
    textarea.addEventListener("dragover", (e) => {
      if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) e.preventDefault();
    });
    textarea.addEventListener("drop", (e) => {
      const files = [...(e.dataTransfer ? e.dataTransfer.files : [])].filter((f) => f.type.startsWith("image/"));
      if (!files.length) return;
      e.preventDefault();
      add(files);
    });
    draw();
    return { strip, button, picker };
  }

  const imagePayload = (items) => items.map((i) => ({ name: i.name, data: i.data }));

  function loadFeedbackImage(id) {
    const F = fbState();
    if (!F.images[id]) {
      F.images[id] = api("GET", `/api/feedback/images/${id}/`)
        .then((r) => `data:${r.content_type};base64,${r.data}`)
        .catch((err) => {
          delete F.images[id];
          throw err;
        });
    }
    return F.images[id];
  }

  function feedbackThumb(image) {
    const img = el("img", { alt: image.name });
    const box = el("button", { class: "fb-thumb loading", type: "button", title: image.name, disabled: true }, img);
    loadFeedbackImage(image.id).then(
      (url) => {
        img.src = url;
        box.classList.remove("loading");
        box.disabled = false;
        box.onclick = () => showDialog(image.name, el("div", { class: "fb-lightbox" }, el("img", { src: url, alt: image.name })));
      },
      () => {
        box.classList.remove("loading");
        box.classList.add("failed");
        box.title = "Could not load the image.";
      },
    );
    return box;
  }

  // ----- New feedback -----

  function openNewFeedback() {
    let kind = "bug";
    const state = { items: [] };
    const title = el("input", { class: "kv-input", maxlength: 120, placeholder: "A short summary", spellcheck: true });
    const body = el("textarea", {
      class: "kv-input fb-text",
      rows: 7,
      maxlength: 5000,
      placeholder: "What happened, or what would you like? Steps help for bugs. Paste screenshots here.",
    });
    const files = attachments(state, body);
    const error = el("div", { class: "error-text" });
    const kinds = el("div", { class: "fb-kinds", role: "radiogroup", "aria-label": "Type" });
    const drawKinds = () =>
      kinds.replaceChildren(
        ...Object.entries(FB_KINDS).map(([key, label]) =>
          el(
            "button",
            {
              class: `fb-badge fb-${key} choice` + (kind === key ? " selected" : ""),
              type: "button",
              role: "radio",
              "aria-checked": String(kind === key),
              onclick: () => {
                kind = key;
                drawKinds();
              },
            },
            label,
          ),
        ),
      );
    drawKinds();
    const submit = el("button", { class: "btn-primary", type: "submit" }, "Send feedback");
    let dlg;
    const form = el(
      "form",
      {
        class: "dialog-body",
        onsubmit: async (e) => {
          e.preventDefault();
          error.textContent = "";
          if (!title.value.trim() || !body.value.trim()) {
            error.textContent = "Add a summary and a few words of description.";
            return;
          }
          submit.disabled = true;
          try {
            const ticket = await api("POST", "/api/feedback/", {
              kind,
              title: title.value.trim(),
              body: body.value.trim(),
              images: imagePayload(state.items),
            });
            dlg.close();
            toast("Thanks, your feedback was sent.", "ok");
            fbState().tickets[ticket.id] = ticket;
            await openFeedbackList();
            await openFeedbackTicket(ticket.id);
          } catch (err) {
            error.textContent = errText(err);
            submit.disabled = false;
          }
        },
      },
      el("div", { class: "field" }, el("span", { class: "field-label" }, "Type"), kinds),
      labelled("Summary", title),
      labelled("Details", body),
      el("div", { class: "row-actions" }, files.button, files.picker, el("span", { class: "muted field-help" }, `Up to ${FB_MAX_IMAGES} images, 5 MB each.`)),
      files.strip,
      error,
      el("div", { class: "dialog-actions" }, el("button", { class: "btn-secondary", type: "button", onclick: () => dlg.close() }, "Cancel"), submit),
    );
    dlg = showDialog("Send feedback", form, null, { sticky: true });
    title.focus();
  }

  // ----- List page -----

  function renderFeedbackList() {
    const page = $("fb-page");
    if (S.page !== "feedback") {
      page.replaceChildren();
      return;
    }
    const F = fbState();
    const admin = isAdmin();
    const head = el(
      "div",
      { class: "env-page-head" },
      el("h2", {}, admin ? "Feedback from everyone" : "My feedback"),
      el(
        "div",
        { class: "row-actions" },
        el("button", { class: "btn-secondary btn-small", type: "button", onclick: () => run(reloadFeedbackList) }, "Refresh"),
        el("button", { class: "btn-primary btn-small", type: "button", onclick: openNewFeedback }, "+ New feedback"),
        el("button", { class: "btn-secondary btn-small", type: "button", title: `Close this tab (${fmtShortcut("Ctrl+W")})`, onclick: () => run(() => closeTab(FEEDBACK_TAB)) }, "Close"),
      ),
    );

    let body;
    if (F.error) {
      body = el("p", { class: "error-text" }, F.error);
    } else if (F.list === null) {
      body = skeletonRows(["w90", "w90", "w90", "w90"], "tall");
    } else if (!F.list.length) {
      body = el(
        "div",
        { class: "fb-empty" },
        el("p", {}, admin ? "Nobody has sent feedback yet." : "Nothing here yet. Found a bug, or have an idea?"),
        el("button", { class: "btn-primary", type: "button", onclick: openNewFeedback }, "Send feedback"),
      );
    } else {
      const q = F.query.trim().toLowerCase();
      const rows = F.list.filter(
        (t) =>
          (F.kind === "all" || t.kind === F.kind) &&
          (F.status === "all" || t.status === F.status) &&
          (!q || `${t.title} ${t.author.display_name} ${t.author.username} #${t.id}`.toLowerCase().includes(q)),
      );
      const search = el("input", {
        class: "kv-input admin-search",
        type: "search",
        placeholder: admin ? "Search title or person" : "Search title",
        value: F.query,
        spellcheck: false,
        oninput: (e) => {
          F.query = e.target.value;
          const pos = e.target.selectionStart;
          renderFeedbackList();
          const again = $("fb-page").querySelector(".admin-search");
          again.focus();
          again.setSelectionRange(pos, pos);
        },
      });
      const select = (label, key, options) =>
        el(
          "select",
          {
            class: "select",
            "aria-label": label,
            onchange: (e) => {
              F[key] = e.target.value;
              renderFeedbackList();
            },
          },
          ...options.map(([v, l]) => el("option", { value: v, selected: F[key] === v }, l)),
        );
      const toolbar = el(
        "div",
        { class: "admin-toolbar" },
        search,
        select("Type", "kind", [["all", "All types"], ...Object.entries(FB_KINDS)]),
        select("Status", "status", [["all", "Open and closed"], ["open", "Open"], ["closed", "Closed"]]),
      );
      const state = (t) => {
        if (t.status === "closed") return el("span", { class: "status-pill off" }, "Closed");
        const waiting = admin ? t.last_by_admin === false : t.last_by_admin !== true;
        return el("span", { class: "status-pill " + (waiting ? "fb-wait" : "on") }, admin ? (waiting ? "Needs reply" : "Replied") : waiting ? "Awaiting reply" : "Replied");
      };
      const row = (t) =>
        el(
          "button",
          { class: "fb-row" + (admin ? " admin" : ""), type: "button", onclick: () => run(() => openFeedbackTicket(t.id)) },
          fbBadge(t.kind),
          el("span", { class: "fb-row-title", title: t.title }, t.title),
          admin ? el("span", { class: "muted", title: t.author.username }, t.author.display_name) : null,
          state(t),
          el("span", { class: "muted fb-row-when" }, whenText(t.updated_at)),
        );
      body = el(
        "div",
        { class: "admin-body" },
        toolbar,
        rows.length ? el("div", { class: "admin-table" }, ...rows.map(row)) : el("p", { class: "muted admin-empty" }, "Nothing matches."),
      );
    }
    page.replaceChildren(head, body);
  }

  // ----- Ticket page -----

  function renderFeedbackTicket() {
    const page = $("fbticket-page");
    if (S.page !== "fbticket") {
      page.replaceChildren();
      return;
    }
    const F = fbState();
    const id = F.openId;
    const ticket = F.tickets[id];
    const closeButton = el(
      "button",
      { class: "btn-secondary btn-small", type: "button", title: `Close this tab (${fmtShortcut("Ctrl+W")})`, onclick: () => run(() => closeTab(fbTabId(id))) },
      "Close tab",
    );
    if (!ticket) {
      const failed = F.errors[id];
      page.replaceChildren(
        el("div", { class: "env-page-head" }, el("h2", {}, `Feedback #${id}`), el("div", { class: "row-actions" }, closeButton)),
        failed ? el("p", { class: "error-text" }, failed) : skeletonCards(3),
      );
      return;
    }
    const admin = isAdmin();
    const patch = async (changes) => {
      F.tickets[id] = await api("PATCH", `/api/feedback/${id}/`, changes);
      F.list = null;
      renderFeedbackTicket();
    };

    const statusButton = admin
      ? el(
          "button",
          { class: "btn-secondary btn-small", type: "button", onclick: () => run(() => patch({ status: ticket.status === "open" ? "closed" : "open" })) },
          ticket.status === "open" ? "Close ticket" : "Reopen",
        )
      : null;
    const kindControl = admin
      ? el(
          "select",
          { class: "select", "aria-label": "Type", onchange: (e) => run(() => patch({ kind: e.target.value })) },
          ...Object.entries(FB_KINDS).map(([v, l]) => el("option", { value: v, selected: ticket.kind === v }, l)),
        )
      : fbBadge(ticket.kind);

    const head = el(
      "div",
      { class: "env-page-head" },
      el("h2", { class: "fb-title", title: ticket.title }, ticket.title),
      el(
        "div",
        { class: "row-actions" },
        el("button", { class: "btn-secondary btn-small", type: "button", onclick: () => run(() => reloadFeedbackTicket(id)) }, "Refresh"),
        statusButton,
        closeButton,
      ),
    );
    const meta = el(
      "div",
      { class: "fb-meta" },
      el("span", { class: "muted" }, `#${ticket.id}`),
      kindControl,
      el("span", { class: "status-pill " + (ticket.status === "open" ? "on" : "off") }, ticket.status === "open" ? "Open" : "Closed"),
      el("span", { class: "muted" }, `${ticket.author.display_name} · ${new Date(ticket.created_at).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" })}`),
    );

    const message = (m) =>
      el(
        "div",
        { class: "fb-msg" + (m.by_admin ? " staff" : "") },
        adminAvatar(m.author),
        el(
          "div",
          { class: "fb-msg-main" },
          el(
            "div",
            { class: "fb-msg-head" },
            el("strong", {}, m.author.display_name),
            m.by_admin ? el("span", { class: "fb-staff" }, "Admin") : null,
            el("span", { class: "muted", title: new Date(m.created_at).toLocaleString("en-IN") }, whenText(m.created_at)),
          ),
          m.body ? el("div", { class: "fb-msg-body" }, m.body) : null,
          m.images.length ? el("div", { class: "fb-thumbs" }, ...m.images.map(feedbackThumb)) : null,
        ),
      );

    const draft = (F.replies[id] = F.replies[id] || { text: "", items: [] });
    const text = el("textarea", {
      class: "kv-input fb-text",
      rows: 4,
      maxlength: 5000,
      placeholder: ticket.status === "closed" && !admin ? "Replying reopens this ticket." : "Write a reply. Paste screenshots here.",
      value: draft.text,
      oninput: (e) => {
        draft.text = e.target.value;
      },
      onkeydown: (e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          send.click();
        }
      },
    });
    const files = attachments(draft, text);
    const error = el("div", { class: "error-text" });
    const send = el(
      "button",
      {
        class: "btn-primary btn-small",
        type: "button",
        title: fmtShortcut("Ctrl+Enter"),
        onclick: async () => {
          error.textContent = "";
          if (!draft.text.trim() && !draft.items.length) return;
          send.disabled = true;
          try {
            F.tickets[id] = await api("POST", `/api/feedback/${id}/messages/`, { body: draft.text.trim(), images: imagePayload(draft.items) });
            delete F.replies[id];
            F.list = null;
            renderFeedbackTicket();
            const thread = $("fbticket-page").querySelector(".fb-thread");
            if (thread) thread.scrollTop = thread.scrollHeight;
          } catch (err) {
            error.textContent = errText(err);
            send.disabled = false;
          }
        },
      },
      "Send reply",
    );
    const composer = el(
      "div",
      { class: "fb-composer" },
      ticket.status === "closed" ? el("p", { class: "muted field-help" }, "This ticket is closed.") : null,
      text,
      files.strip,
      error,
      el("div", { class: "row-actions" }, files.button, files.picker, el("span", { class: "grow-text" }), send),
    );

    page.replaceChildren(head, meta, el("div", { class: "fb-thread" }, ...ticket.messages.map(message)), composer);
  }


  // ---------- Analytics (admins) ----------
  //
  // Reads /api/analytics/, which is built from hourly summary tables, so opening it is cheap and the
  // numbers are at most about an hour old. Charts are plain SVG; hover a bar or point for the value.

  const SVG_NS = "http://www.w3.org/2000/svg";
  function svgNode(tag, attrs = {}, ...kids) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    node.append(...kids.filter((k) => k !== null && k !== undefined));
    return node;
  }
  const num = (n) => Number(n || 0).toLocaleString("en-IN");
  const dayLabel = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

  async function openAnalytics() {
    if (!isAdmin()) return toast("Only Dakiya admins can see analytics.", "error");
    if (S.page === "request" && !(await leaveDraft())) return;
    S.an = S.an || { days: 30, data: null, error: null, loading: false };
    ensurePageTab(ANALYTICS_TAB);
    S.page = "analytics";
    renderAll();
    await reloadAnalytics();
  }

  async function reloadAnalytics() {
    const A = S.an;
    if (!A) return;
    A.loading = true;
    renderAnalytics();
    try {
      A.data = await api("GET", `/api/analytics/?days=${A.days}`);
      A.error = null;
    } catch (err) {
      A.error = errText(err);
    }
    A.loading = false;
    renderAnalytics();
  }

  // Round-number axis maximum, so the gridlines read naturally.
  function niceMax(value) {
    if (value <= 4) return 4;
    const pow = 10 ** Math.floor(Math.log10(value));
    for (const step of [1, 2, 2.5, 5, 10]) if (value <= step * pow) return step * pow;
    return 10 * pow;
  }

  // Shared frame for the two time charts: gridlines, y labels, a few date labels, hover columns.
  function timeChart({ days, valueOf, draw, tip, label }) {
    const W = 720;
    const H = 190;
    const pad = { l: 40, r: 8, t: 8, b: 22 };
    const pw = W - pad.l - pad.r;
    const ph = H - pad.t - pad.b;
    const max = niceMax(Math.max(...days.map(valueOf), 1));
    const x = (i) => pad.l + (pw * (i + 0.5)) / days.length;
    const y = (v) => pad.t + ph - (ph * v) / max;
    const svg = svgNode("svg", { class: "an-chart", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": label });
    for (let g = 0; g <= 4; g++) {
      const v = (max * g) / 4;
      svg.append(
        svgNode("line", { class: "an-grid", x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v) }),
        svgNode("text", { class: "an-axis", x: pad.l - 6, y: y(v) + 3.5, "text-anchor": "end" }, num(v)),
      );
    }
    const every = Math.max(1, Math.ceil(days.length / 6));
    days.forEach((d, i) => {
      if (i % every === 0 || i === days.length - 1) {
        if (i === days.length - 1 && i % every !== 0 && days.length - 1 - (i - (i % every)) < every / 2) return;
        svg.append(svgNode("text", { class: "an-axis", x: x(i), y: H - 6, "text-anchor": "middle" }, dayLabel(d.date)));
      }
    });
    draw(svg, { x, y, pad, pw, ph, n: days.length, baseline: pad.t + ph });
    // Hover columns, wider than the marks themselves.
    days.forEach((d, i) => {
      svg.append(svgNode("rect", { class: "an-hit", x: pad.l + (pw * i) / days.length, y: pad.t, width: pw / days.length, height: ph }, svgNode("title", {}, tip(d))));
    });
    return svg;
  }

  function requestsChart(days) {
    return timeChart({
      days,
      label: "Requests sent per day",
      valueOf: (d) => d.requests,
      tip: (d) => `${dayLabel(d.date)}: ${num(d.requests)} requests, ${num(d.errors)} with errors`,
      draw(svg, { x, y, pw, n, baseline }) {
        const slot = pw / n;
        const bar = Math.max(2, slot - 2); // 2px gap between bars
        days.forEach((d, i) => {
          const ok = d.requests - d.errors;
          const left = x(i) - bar / 2;
          if (ok > 0) svg.append(svgNode("rect", { class: "an-bar", x: left, y: y(ok), width: bar, height: baseline - y(ok), rx: Math.min(3, bar / 2) }));
          if (d.errors > 0) svg.append(svgNode("rect", { class: "an-bar err", x: left, y: y(d.requests), width: bar, height: Math.max(2, y(ok) - y(d.requests) - 1.5), rx: Math.min(3, bar / 2) }));
        });
      },
    });
  }

  function usersChart(days) {
    return timeChart({
      days,
      label: "Active users per day",
      valueOf: (d) => d.active_users,
      tip: (d) => `${dayLabel(d.date)}: ${num(d.active_users)} active ${d.active_users === 1 ? "person" : "people"}`,
      draw(svg, { x, y }) {
        const points = days.map((d, i) => `${x(i)},${y(d.active_users)}`).join(" ");
        svg.append(svgNode("polyline", { class: "an-line", points }));
        if (days.length <= 31) days.forEach((d, i) => svg.append(svgNode("circle", { class: "an-dot", cx: x(i), cy: y(d.active_users), r: 3.5 })));
      },
    });
  }

  // A ranked list with a bar behind each value, in one colour (the order carries the meaning).
  function rankList(title, rows, { name, sub, value, valueLabel, empty }) {
    const max = Math.max(...rows.map(value), 1);
    return el(
      "section",
      { class: "an-card" },
      el("h3", {}, title),
      rows.length
        ? el(
            "ol",
            { class: "an-rank" },
            rows.map((r) => {
              const fill = el("i", { class: "an-fill" });
              fill.style.setProperty("width", `${Math.max(2, (100 * value(r)) / max)}%`);
              return el(
                "li",
                { title: `${name(r)}${sub(r) ? ` · ${sub(r)}` : ""}` },
                el("div", { class: "an-rank-row" }, el("span", { class: "an-name" }, name(r)), el("span", { class: "an-val" }, valueLabel(r))),
                el("div", { class: "an-track" }, fill),
                sub(r) ? el("div", { class: "an-sub" }, sub(r)) : null,
              );
            }),
          )
        : el("p", { class: "muted" }, empty),
    );
  }

  function kpi(label, value, note) {
    return el("div", { class: "an-kpi" }, el("div", { class: "an-kpi-label" }, label), el("div", { class: "an-kpi-value" }, value), note ? el("div", { class: "an-kpi-note" }, note) : null);
  }

  function renderAnalytics() {
    const page = $("analytics-page");
    if (S.page !== "analytics" || !S.an) {
      page.replaceChildren();
      return;
    }
    const A = S.an;
    const d = A.data;
    const range = el(
      "select",
      {
        class: "select",
        "aria-label": "Period",
        onchange: (e) => {
          A.days = Number(e.target.value);
          run(reloadAnalytics);
        },
      },
      [7, 30, 90].map((n) => el("option", { value: n, selected: n === A.days }, `Last ${n} days`)),
    );
    const head = el(
      "div",
      { class: "env-page-head" },
      el("h2", {}, "Analytics"),
      el(
        "div",
        { class: "row-actions" },
        d && d.ready ? el("span", { class: "muted" }, `Updated ${whenText(d.updated_at)} · refreshes every hour`) : null,
        range,
        el("button", { class: "btn-secondary btn-small", type: "button", disabled: A.loading, onclick: () => run(reloadAnalytics) }, A.loading ? "Loading…" : "Reload"),
        el("button", { class: "btn-secondary btn-small", type: "button", title: `Close this tab (${fmtShortcut("Ctrl+W")})`, onclick: () => run(() => closeTab(ANALYTICS_TAB)) }, "Close"),
      ),
    );

    let body;
    if (A.error) body = el("div", { class: "error-text" }, A.error);
    else if (!d) body = el("div", { class: "an-skeleton" }, [1, 2, 3, 4].map(() => el("i", { class: "skel an-skel" })));
    else if (!d.ready) body = el("p", { class: "muted" }, "No numbers yet. The first summary is made within the hour after the job starts; until then there is nothing to show.");
    else {
      const rate = d.requests ? `${((100 * d.errors) / d.requests).toFixed(1)}%` : "–";
      const share = (n) => (d.totals.users ? `of ${num(d.totals.users)} people` : "");
      body = el(
        "div",
        { class: "an-body" },
        el(
          "div",
          { class: "an-kpis" },
          kpi("Active today", num(d.active_users.today), share()),
          kpi("Active, 7 days", num(d.active_users.week), share()),
          kpi("Active, 30 days", num(d.active_users.month), share()),
          kpi(`Requests sent`, num(d.requests), `last ${d.range_days} days`),
          kpi("With errors", rate, `${num(d.errors)} of ${num(d.requests)}; 4xx, 5xx or no reply`),
          kpi("Workspaces", num(d.totals.workspaces), `${num(d.totals.collections)} collections`),
          kpi("Saved requests", num(d.totals.saved_requests), "across all workspaces"),
        ),
        el(
          "section",
          { class: "an-card" },
          el("div", { class: "an-card-head" }, el("h3", {}, "Requests per day"), el("span", { class: "an-legend" }, el("i", { class: "an-key" }), "Sent", el("i", { class: "an-key err" }), "With errors")),
          requestsChart(d.daily),
        ),
        el("section", { class: "an-card" }, el("h3", {}, "People active per day"), el("p", { class: "muted an-note" }, "Counts anyone who sent a request or had a workspace open."), usersChart(d.daily)),
        el(
          "div",
          { class: "an-grid2" },
          rankList("Busiest workspaces", d.workspaces, {
            name: (r) => r.name,
            sub: (r) => `${num(r.active_users)} ${r.active_users === 1 ? "person" : "people"} · last active ${whenText(r.last_active)}`,
            value: (r) => r.requests,
            valueLabel: (r) => `${num(r.requests)} requests`,
            empty: "No activity in this period.",
          }),
          rankList("Busiest collections", d.collections, {
            name: (r) => r.name,
            sub: (r) => `${r.collection__workspace__name || ""} · ${num(r.active_users)} ${r.active_users === 1 ? "person" : "people"}`,
            value: (r) => r.requests,
            valueLabel: (r) => `${num(r.requests)} requests`,
            empty: "No requests sent in this period.",
          }),
          rankList("Most active people", d.users, {
            name: (r) => r.name,
            sub: (r) => `${r.username} · ${num(r.active_days)} ${r.active_days === 1 ? "day" : "days"} active`,
            value: (r) => r.requests,
            valueLabel: (r) => `${num(r.requests)} requests`,
            empty: "No activity in this period.",
          }),
          rankList(
            "Methods",
            Object.entries(d.methods)
              .map(([method, requests]) => ({ method, requests }))
              .sort((a, b) => b.requests - a.requests),
            { name: (r) => r.method, sub: () => "", value: (r) => r.requests, valueLabel: (r) => num(r.requests), empty: "No requests sent in this period." },
          ),
        ),
        el(
          "details",
          { class: "an-table" },
          el("summary", {}, "Show the daily numbers as a table"),
          el(
            "table",
            { class: "headers-table" },
            el("tr", {}, ...["Day", "Requests", "With errors", "People active"].map((t) => el("th", {}, t))),
            [...d.daily].reverse().map((r) => el("tr", {}, el("td", {}, dayLabel(r.date)), el("td", {}, num(r.requests)), el("td", {}, num(r.errors)), el("td", {}, num(r.active_users)))),
          ),
        ),
      );
    }
    redrawKeepingScroll(page, () => [head, el("div", { class: "admin-body" }, body)]);
  }

  function renderAll() {
    saveLastPlace();
    $("env-page").classList.toggle("hidden", S.page !== "env");
    $("admin-page").classList.toggle("hidden", S.page !== "admin");
    $("wsettings-page").classList.toggle("hidden", S.page !== "wsettings");
    $("allws-page").classList.toggle("hidden", S.page !== "allws");
    $("fb-page").classList.toggle("hidden", S.page !== "feedback");
    $("analytics-page").classList.toggle("hidden", S.page !== "analytics");
    $("fbticket-page").classList.toggle("hidden", S.page !== "fbticket");
    $("servers-page").classList.toggle("hidden", S.page !== "servers");
    $("request-view").classList.toggle("hidden", S.page !== "request");
    renderEnvPage();
    renderAdminPage();
    renderWorkspaceSettings();
    renderAllWorkspaces();
    renderFeedbackList();
    renderFeedbackTicket();
    renderAnalytics();
    renderServersTab();
    renderSidebar();
    renderTabs();
    renderSelectors();
    renderRequestBar();
    renderMcpConflictBanner();
    renderRequestPanel();
    renderResponse();
    renderSnippet();
    renderNotes();
    renderSaveState();
    renderTitlebar();
    renderMcpPill();
    syncPresence();
  }

  function indent(node, depth) {
    node.style.setProperty("--depth", String(depth));
    return node;
  }

  function byOrder(a, b) {
    return (a.position || 0) - (b.position || 0) || a.name.localeCompare(b.name) || a.id - b.id;
  }

  function folderPath(folder) {
    const names = [];
    let node = folder;
    while (node) {
      names.unshift(node.name);
      node = S.folders.find((f) => f.id === node.parent);
    }
    return names.join(" / ");
  }

  function renderSidebar() {
    const list = $("collection-list");
    if (S.booting) {
      list.replaceChildren(skeletonRows(["w75", "in1 w60", "in1 w75", "in1 w45", "in1 w60", "w60", "w45", "w75"], "pad"));
      return;
    }
    if (!S.workspace) {
      list.replaceChildren(el("p", { class: "muted pad" }, "No workspace yet. Open the workspace menu above and type a name."));
      return;
    }
    if (!S.collections.length) {
      list.replaceChildren(el("p", { class: "muted pad" }, "No collections yet. Create one with + New."));
      return;
    }
    const note = S.workspace.shared_only
      ? el("p", { class: "muted pad shared-note" }, "Only collections shared with you are shown.")
      : null;
    list.replaceChildren(...[note, ...S.collections.map(collectionNode)].filter(Boolean));
  }

  function collectionNode(c) {
    const current = !!S.collection && c.id === S.collection.id;
    const open = current && S.collectionOpen;
    const edit = canEditRole(c.role);
    const renaming = isRenaming("collection", c.id);
    const row = el(
      renaming ? "div" : "button",
      renaming ? { class: "tree-row collection-row renaming" + mcpPulseClass("collections", c.id), "data-mcp-res": "collections", "data-mcp-id": String(c.id) } : {
        class: "tree-row collection-row" + (current ? " current" : "") + mcpPulseClass("collections", c.id),
        "data-mcp-res": "collections",
        "data-mcp-id": String(c.id),
        onkeydown: (e) => {
          if (e.key === "F2" && edit) renameCollection(c);
        },
        type: "button",
        title: c.name,
        "aria-expanded": String(open),
        onclick: () => run(async () => {
          if (current) {
            S.collectionOpen = !S.collectionOpen;
            renderSidebar();
            return;
          }
          await selectCollection(c.id);
          renderAll();
        }),
        oncontextmenu: withMenu([
          { label: "Add request", disabled: !edit, action: () => newRequest(c.id) },
          { label: "Add folder", disabled: !edit, action: () => newFolder(c.id) },
          "-",
          isLocal() ? null : { label: "Share…", action: () => shareCollection(c) },
          { label: "Rename", disabled: !edit, action: () => renameCollection(c) },
          { label: "Delete", danger: true, disabled: c.role !== "admin", action: () => deleteCollection(c) },
        ]),
      },
      icon("chevron", "chev" + (open ? " open" : "")),
      icon("collection", "tree-icon"),
      nameLabel("collection", c.id, c.name),
      c.role === "viewer" ? el("span", { class: "role-tag" }, "read") : null,
    );
    // Dropping on the open collection moves an item to its root.
    if (current && edit) makeDropTarget(row, null);
    const nodes = [row];
    if (open) {
      const children = treeChildren(null, 1);
      nodes.push(...children);
      if (!children.length) {
        nodes.push(indent(el("p", { class: "muted tree-empty" }, "Empty. Right-click to add a request or folder."), 1));
      }
    }
    return el("div", { class: "collection-group" }, nodes);
  }

  function treeChildren(parentId, depth) {
    const nodes = [];
    for (const folder of S.folders.filter((f) => (f.parent || null) === parentId).sort(byOrder)) {
      nodes.push(...folderNodes(folder, depth));
    }
    for (const r of S.requests.filter((x) => (x.folder || null) === parentId).sort(byOrder)) {
      nodes.push(...requestNodes(r, depth));
    }
    return nodes;
  }

  function folderNodes(folder, depth) {
    const key = `f${folder.id}`;
    const open = S.expanded.has(key);
    const edit = canEditCol();
    const renaming = isRenaming("folder", folder.id);
    const row = el(
      renaming ? "div" : "button",
      renaming ? { class: "tree-row folder-row renaming" + mcpPulseClass("folders", folder.id), "data-mcp-res": "folders", "data-mcp-id": String(folder.id) } : {
        class: "tree-row folder-row" + mcpPulseClass("folders", folder.id),
        "data-mcp-res": "folders",
        "data-mcp-id": String(folder.id),
        onkeydown: (e) => {
          if (e.key === "F2" && edit) renameFolder(folder);
        },
        type: "button",
        title: folder.name,
        "aria-expanded": String(open),
        onclick: () => {
          setExpanded(key, !open);
          renderSidebar();
        },
        oncontextmenu: withMenu(() => [
          { label: "Add request", disabled: !edit, action: () => newRequest(S.collection.id, folder.id) },
          { label: "Add folder", disabled: !edit, action: () => newFolder(S.collection.id, folder.id) },
          "-",
          { label: "Move to collection root", disabled: !edit || !folder.parent, action: () => moveFolder(folder.id, null) },
          { label: "Rename", disabled: !edit, action: () => renameFolder(folder) },
          { label: "Delete", danger: true, disabled: !edit, action: () => deleteFolder(folder) },
        ]),
      },
      icon("chevron", "chev" + (open ? " open" : "")),
      icon(open ? "folderOpen" : "folder", "tree-icon folder-icon"),
      nameLabel("folder", folder.id, folder.name),
    );
    indent(row, depth);
    if (edit && !renaming) {
      makeDraggable(row, { type: "folder", id: folder.id });
      makeDropTarget(row, folder.id);
    }
    const nodes = [row];
    if (open) {
      const children = treeChildren(folder.id, depth + 1);
      nodes.push(...children);
      if (!children.length) nodes.push(indent(el("p", { class: "muted tree-empty" }, "Empty folder"), depth + 1));
    }
    return nodes;
  }

  function requestNodes(r, depth) {
    const key = `r${r.id}`;
    const saved = S.saved.filter((x) => x.request === r.id);
    const open = saved.length > 0 && S.expanded.has(key);
    const active = !!S.draft && S.draft.id === r.id && !S.savedView;
    const edit = canEditCol();
    const toggle = saved.length
      ? el(
          "button",
          {
            class: "chev-btn",
            type: "button",
            title: open ? "Hide saved responses" : "Show saved responses",
            "aria-label": open ? `Hide saved responses for ${r.name}` : `Show saved responses for ${r.name}`,
            "aria-expanded": String(open),
            onclick: (e) => {
              e.stopPropagation();
              setExpanded(key, !open);
              renderSidebar();
            },
          },
          icon("chevron", "chev" + (open ? " open" : "")),
        )
      : el("span", { class: "chev-spacer" });
    const renaming = isRenaming("request", r.id);
    const reqMenu = withMenu(() => [
      { label: "Open", action: () => goToRequest(r) },
      "-",
      { label: "Rename", disabled: !edit, action: () => renameRequest(r) },
      { label: "Duplicate", disabled: !edit, action: () => duplicateRequest(r) },
      { label: "Move to collection root", disabled: !edit || !r.folder, action: () => moveRequest(r.id, null) },
      { label: "Delete", danger: true, disabled: !edit, action: () => deleteRequest(r) },
    ]);
    const methodTag = el("span", { class: `method-tag m-${r.method}` }, r.method === "DELETE" ? "DEL" : r.method === "OPTIONS" ? "OPT" : r.method);
    const reqPulse = mcpPulseClass("requests", r.id);
    const row = renaming
      ? el("div", { class: "tree-row request-item renaming" + reqPulse, "data-mcp-res": "requests", "data-mcp-id": String(r.id) }, toggle, methodTag, nameLabel("request", r.id, r.name))
      : saved.length
        ? el(
            "div",
            {
              class: "tree-row request-item" + (active ? " active" : "") + reqPulse,
              "data-mcp-res": "requests",
              "data-mcp-id": String(r.id),
              title: r.name,
              oncontextmenu: reqMenu,
            },
            toggle,
            el(
              "button",
              {
                class: "tree-row-main",
                type: "button",
                onkeydown: (e) => {
                  if (e.key === "F2" && edit) renameRequest(r);
                },
                onclick: () => run(() => goToRequest(r)),
              },
              methodTag,
              nameLabel("request", r.id, r.name),
            ),
          )
        : el(
            "button",
            {
              class: "tree-row request-item" + (active ? " active" : "") + reqPulse,
              "data-mcp-res": "requests",
              "data-mcp-id": String(r.id),
              onkeydown: (e) => {
                if (e.key === "F2" && edit) renameRequest(r);
              },
              type: "button",
              title: r.name,
              onclick: () => run(() => goToRequest(r)),
              oncontextmenu: reqMenu,
            },
            toggle,
            methodTag,
            nameLabel("request", r.id, r.name),
          );
    indent(row, depth);
    if (edit && !renaming) {
      makeDraggable(row, { type: "request", id: r.id });
      // Dropping on a request puts the item next to it, in the same folder.
      makeDropTarget(row, r.folder || null);
    }
    const nodes = [row];
    if (open) {
      for (const x of saved) {
        const current = !!S.savedView && S.savedView.id === x.id;
        nodes.push(
          indent(
            el(
              isRenaming("saved", x.id) ? "div" : "button",
              isRenaming("saved", x.id) ? { class: "tree-row saved-item renaming" + mcpPulseClass("saved-responses", x.id), "data-mcp-res": "saved-responses", "data-mcp-id": String(x.id) } : {
                class: "tree-row saved-item" + (current ? " active" : "") + mcpPulseClass("saved-responses", x.id),
                "data-mcp-res": "saved-responses",
                "data-mcp-id": String(x.id),
                onkeydown: (e) => {
                  if (e.key === "F2" && edit) renameSaved(x);
                },
                type: "button",
                title: x.name,
                onclick: () => run(() => openSaved(x)),
                oncontextmenu: withMenu(() => [
                  { label: "Open", action: () => openSaved(x) },
                  { label: "New request from this", disabled: !edit, action: () => newRequestFromSaved(x) },
                  "-",
                  { label: "Rename", disabled: !edit, action: () => renameSaved(x) },
                  { label: "Delete", danger: true, disabled: !edit, action: () => deleteSaved(x) },
                ]),
              },
              el("span", { class: "chev-spacer" }),
              icon("saved", "tree-icon"),
              nameLabel("saved", x.id, x.name),
              el("span", { class: `status-chip ${statusClass(x.status)}` }, String(x.status)),
            ),
            depth + 1,
          ),
        );
      }
    }
    return nodes;
  }

  // ---------- Drag and drop in the sidebar ----------

  let dragging = null; // { type: "request" | "folder", id }

  function clearDropMarks() {
    document.querySelectorAll(".drop-target").forEach((n) => n.classList.remove("drop-target"));
  }

  function makeDraggable(node, item) {
    node.draggable = true;
    node.addEventListener("dragstart", (e) => {
      closePopover();
      dragging = item;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", `${item.type}:${item.id}`);
      node.classList.add("dragging");
    });
    node.addEventListener("dragend", () => {
      dragging = null;
      node.classList.remove("dragging");
      clearDropMarks();
    });
  }

  function canDrop(folderId) {
    if (!dragging) return false;
    if (dragging.type === "request") {
      const r = S.requests.find((x) => x.id === dragging.id);
      return !!r && (r.folder || null) !== folderId;
    }
    const f = S.folders.find((x) => x.id === dragging.id);
    if (!f || (f.parent || null) === folderId) return false;
    return !folderId || !folderSubtree(f.id).has(folderId);
  }

  function makeDropTarget(node, folderId) {
    node.addEventListener("dragover", (e) => {
      if (!canDrop(folderId)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (!node.classList.contains("drop-target")) {
        clearDropMarks();
        node.classList.add("drop-target");
      }
    });
    node.addEventListener("dragleave", (e) => {
      if (!node.contains(e.relatedTarget)) node.classList.remove("drop-target");
    });
    node.addEventListener("drop", (e) => {
      e.preventDefault();
      clearDropMarks();
      const item = dragging;
      if (!item || !canDrop(folderId)) return;
      dragging = null;
      run(() => (item.type === "request" ? moveRequest(item.id, folderId) : moveFolder(item.id, folderId)));
    });
  }

  // ---------- Main area ----------

  function renderSelectors() {
    $("workspace-name").replaceChildren(
      S.booting ? el("i", { class: "skel skel-text" }) : document.createTextNode(S.workspace ? S.workspace.name : "Choose or create a workspace"),
    );

    $("env-select").replaceChildren(
      el("option", { value: "", selected: !S.environment }, "No environment"),
      ...S.environments.map((e) => el("option", { value: e.id, selected: !!S.environment && e.id === S.environment.id }, e.name)),
    );
    $("env-select").disabled = !S.workspace;

    const d = activeDraft();
    $("folder-select").replaceChildren(
      el("option", { value: "", selected: !d || !d.folder }, "Collection root"),
      ...S.folders
        .map((f) => ({ f, path: folderPath(f) }))
        .sort((a, b) => a.path.localeCompare(b.path))
        .map(({ f, path }) => el("option", { value: f.id, selected: !!d && d.folder === f.id }, path)),
    );
  }

  function renderRequestBar() {
    const d = activeDraft();
    const ro = !d || viewRO();
    const editing = () => S.draft && !S.savedView;

    $("method").replaceChildren(...METHODS.map((m) => el("option", { value: m, selected: !!d && m === d.method }, m)));
    $("method").disabled = ro;
    $("method").onchange = (e) => {
      if (!editing()) return;
      S.draft.method = e.target.value;
      changed();
    };

    mountUrlField();
    $("url").value = d ? d.url : "";
    $("url").disabled = ro;
    $("url").paintVars();
    $("url").placeholder = d ? "https://api.example.com/resource or {{baseUrl}}/resource" : "Select or create a request";
    $("url").oninput = (e) => {
      if (!editing()) return;
      S.draft.url = e.target.value;
      changed();
    };
    $("url").onkeydown = (e) => {
      if (e.key === "Enter") run(send);
    };

    $("req-name").value = d ? d.name : "";
    $("req-name").disabled = ro;
    $("req-name").oninput = (e) => {
      if (!editing()) return;
      S.draft.name = e.target.value;
      changed();
    };

    $("folder-select").disabled = ro;
    $("folder-select").onchange = (e) => {
      if (!editing()) return;
      S.draft.folder = e.target.value ? Number(e.target.value) : null;
      if (S.draft.folder) revealFolder(S.draft.folder);
      changed();
    };

    $("delete-request").disabled = !S.draft || isRO() || !!S.savedView;
    $("new-btn").disabled = !S.me;
    $("vars-btn").disabled = !S.workspace;

    // While a request runs, Send becomes Cancel (slow APIs can take minutes).
    $("send").disabled = !S.sending && (!d || !!S.savedView);
    $("send").textContent = S.sending ? "Cancel" : "Send";
    $("send").classList.toggle("is-cancel", S.sending);
    $("send").title = S.sending ? "Stop waiting for this response" : `Send (${fmtShortcut("Ctrl+Enter")})`;

    const banner = $("saved-banner");
    if (S.savedView) {
      const v = S.savedView;
      const when = v.createdAt ? new Date(v.createdAt).toLocaleString("en-IN") : "";
      const row = S.saved.find((x) => x.id === v.id);
      banner.replaceChildren(
        icon("saved", "tree-icon"),
        el(
          "span",
          { class: "grow-text" },
          el("strong", {}, v.name),
          ` · saved${v.createdBy ? ` by ${v.createdBy}` : ""}${when ? ` on ${when}` : ""}. Read-only copy of the request as it was sent.`,
        ),
        el(
          "button",
          { class: "btn-secondary", type: "button", onclick: () => run(() => goToRequest(S.requests.find((r) => r.id === S.draft.id))) },
          "Back to request",
        ),
      );
      if (row && canEditCol()) {
        banner.append(
          el(
            "button",
            { class: "btn-secondary", type: "button", title: "Create a new request with these settings", onclick: () => run(() => newRequestFromSaved(row)) },
            "New request from this",
          ),
          el("button", { class: "danger-link", type: "button", onclick: () => run(() => deleteSaved(row)) }, "Delete"),
        );
      }
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
      banner.replaceChildren();
    }
  }

  function renderNotes() {
    const showRO = !!S.collection && isRO() && !S.savedView;
    $("readonly-note").classList.toggle("hidden", !showRO);
    $("readonly-note").textContent = showRO ? "You have read-only access to this collection." : "";
  }

  function renderRequestPanel() {
    $("request-tabs").replaceChildren(
      ...REQUEST_TABS.map((t) =>
        el(
          "button",
          {
            class: "tab" + (t === S.reqTab ? " active" : ""),
            type: "button",
            role: "tab",
            "aria-selected": String(t === S.reqTab),
            onclick: () => {
              S.reqTab = t;
              renderRequestPanel();
            },
          },
          t,
        ),
      ),
    );

    if (!activeDraft()) {
      $("request-body").replaceChildren(el("p", { class: "muted" }, "Select a request, or create one with + New."));
      document.querySelector(".request-panel").classList.remove("tall");
      return;
    }
    const d = activeDraft();
    const views = {
      Params: () => kvTable(d.params, "Add param"),
      Headers: () => kvTable(d.headers, "Add header"),
      Body: bodyPanel,
      Auth: authPanel,
    };
    $("request-body").replaceChildren(views[S.reqTab]());
    // The raw body editor fills a fixed share of the height instead of scrolling the panel.
    document.querySelector(".request-panel").classList.toggle("tall", S.reqTab === "Body" && d.bodyType === "raw");
  }

  // ---------- Copy and paste of table rows (params, headers, body fields, variables) ----------
  //
  // Rows are selected with the handle at the left (Ctrl or Shift for more). Copy puts them on
  // the clipboard as "key<Tab>value" lines (a disabled row starts with "// "), which pastes into
  // any other table, a spreadsheet or Postman's bulk edit. Paste with Ctrl+V on a selected row,
  // the Paste button, or by pasting several lines into a key or value field.

  const ROWSEL = { scope: null, set: new Set(), anchor: null };
  // The rows last copied here, with what plain text loses (secret flag, file fields).
  let ROWCLIP = null;

  function rowSelection(scope) {
    if (ROWSEL.scope !== scope) {
      ROWSEL.scope = scope;
      ROWSEL.set = new Set();
      ROWSEL.anchor = null;
    }
    return ROWSEL.set;
  }

  function clearRowSelection() {
    ROWSEL.scope = null;
    ROWSEL.set = new Set();
    ROWSEL.anchor = null;
  }

  // ids: every row id in order. Plain click selects one row (or clears it), Ctrl toggles, Shift extends.
  function selectRow(scope, ids, id, e) {
    const set = rowSelection(scope);
    if (e.shiftKey && ROWSEL.anchor !== null && ids.includes(ROWSEL.anchor)) {
      const [a, b] = [ids.indexOf(ROWSEL.anchor), ids.indexOf(id)].sort((x, y) => x - y);
      if (!e.ctrlKey && !e.metaKey) set.clear();
      ids.slice(a, b + 1).forEach((x) => set.add(x));
    } else if (e.ctrlKey || e.metaKey) {
      if (set.has(id)) set.delete(id);
      else set.add(id);
      ROWSEL.anchor = id;
    } else {
      const only = set.size === 1 && set.has(id);
      set.clear();
      if (!only) set.add(id);
      ROWSEL.anchor = id;
    }
  }

  // Text from the clipboard as rows; the rows copied here keep their extra fields.
  function clipRows(text) {
    if (ROWCLIP && ROWCLIP.text === text) return clone(ROWCLIP.rows);
    return textToRows(text);
  }

  async function copyRows(rows) {
    if (!rows.length) return toast("Nothing to copy.");
    const text = rowsToText(rows);
    ROWCLIP = { text, rows: clone(rows) };
    await copyText(text);
    toast(`Copied ${rows.length} row${rows.length === 1 ? "" : "s"} to clipboard`, "ok", 1600);
  }

  // The Paste button. Reading the clipboard can be refused; rows copied here still paste.
  async function readClipRows() {
    let text = null;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      text = null;
    }
    if (text !== null && text !== undefined) return clipRows(text);
    if (ROWCLIP) return clone(ROWCLIP.rows);
    throw new Error(`Could not read the clipboard. Select a row and press ${fmtShortcut("Ctrl+V")} instead.`);
  }

  // Ctrl+V on a selected row (the focus is on its handle, not in a field) pastes rows.
  document.addEventListener("paste", (e) => {
    const active = document.activeElement;
    const host = active && active.closest && active.closest("[data-rowtable]");
    if (!host || isTextField(active) || !host.pasteRows) return;
    const text = e.clipboardData ? e.clipboardData.getData("text/plain") : "";
    const rows = clipRows(text);
    if (!rows.length) return;
    e.preventDefault();
    host.pasteRows(rows, null);
  });

  // Several lines (or a tab) pasted into a key or value field become rows instead.
  function rowPasteHandler(host, rowIndexOf) {
    return (e) => {
      const text = e.clipboardData ? e.clipboardData.getData("text/plain") : "";
      if (!/[\n\t]/.test(text.replace(/\r?\n$/, "")) || !host.pasteRows) return;
      const rows = clipRows(text);
      if (!rows.length) return;
      e.preventDefault();
      host.pasteRows(rows, rowIndexOf(e.target));
    };
  }

  function rowKeys(host, { onCopy, onDelete, onSelectAll }) {
    host.addEventListener("keydown", (e) => {
      if (isTextField(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "c") {
        e.preventDefault();
        run(onCopy);
      } else if (mod && e.key.toLowerCase() === "a") {
        e.preventDefault();
        onSelectAll();
      } else if ((e.key === "Delete" || e.key === "Backspace") && onDelete) {
        e.preventDefault();
        run(onDelete);
      }
    });
  }

  function rowGrip(selected, onSelect, label) {
    return el(
      "button",
      {
        class: "row-grip" + (selected ? " on" : ""),
        type: "button",
        title: IS_MAC ? "Select. ⌘ or ⇧ to select more; ⌘C to copy, ⌘V to paste." : "Select. Ctrl or Shift to select more; Ctrl+C to copy, Ctrl+V to paste.",
        "aria-label": label,
        "aria-pressed": String(selected),
        onclick: onSelect,
      },
      el("span", { "aria-hidden": "true" }, "⋮⋮"),
    );
  }

  function kvTable(rows, addLabel, opts = {}) {
    const ro = viewRO();
    const d = activeDraft();
    const scope = `kv:${S.savedView ? `s${S.savedView.id}` : d.id}:${addLabel}`;
    const sel = rowSelection(scope);
    // Selection is by row object, so it survives re-renders until rows are added or removed.
    for (const r of [...sel]) if (!rows.includes(r)) sel.delete(r);
    const table = el("div", { class: "kv", "data-rowtable": "1" });
    const redraw = (focusRow) => {
      renderRequestPanel();
      if (focusRow) {
        const i = rows.indexOf(focusRow);
        const grip = $("request-body").querySelectorAll(".kv .row-grip")[i];
        if (grip) grip.focus();
      }
    };
    const picked = () => rows.filter((r) => sel.has(r));
    const toCopy = () => (sel.size ? picked() : rows).map((r) => ({ ...r }));
    const plainRow = (r) => {
      const row = { key: r.key, value: r.value || "", enabled: r.enabled !== false };
      // File fields only go where file fields exist.
      if (!opts.files) return r.type === "file" ? null : row;
      if (r.type === "file") return { ...row, value: "", type: "file", src: r.src || "" };
      return { ...row, type: "text" };
    };
    table.pasteRows = (incoming, atRow) => {
      if (ro) return toast("You have read-only access here.", "error");
      const add = incoming.map(plainRow).filter(Boolean);
      if (!add.length) return;
      let at = rows.length;
      if (atRow && rows.includes(atRow)) {
        at = rows.indexOf(atRow);
        // Pasting into an empty row replaces it.
        if (!(atRow.key || "").trim() && !(atRow.value || "").trim() && !atRow.src) rows.splice(at, 1);
        else at += 1;
      } else if (sel.size) {
        at = Math.max(...picked().map((r) => rows.indexOf(r))) + 1;
      }
      rows.splice(at, 0, ...add);
      sel.clear();
      add.forEach((r) => sel.add(r));
      changed();
      redraw(add[0]);
      toast(`Pasted ${add.length} row${add.length === 1 ? "" : "s"}`, "ok");
    };
    rowKeys(table, {
      onCopy: () => copyRows(toCopy()),
      onSelectAll: () => {
        rows.forEach((r) => sel.add(r));
        redraw(rows[0]);
      },
      onDelete: ro
        ? null
        : () => {
            if (!sel.size) return;
            const keep = rows.filter((r) => !sel.has(r));
            rows.splice(0, rows.length, ...keep);
            sel.clear();
            changed();
            redraw();
          },
    });
    const onPaste = rowPasteHandler(table, (input) => rows[[...table.querySelectorAll(".kv-row")].indexOf(input.closest(".kv-row"))]);

    rows.forEach((row, index) => {
      const isFile = opts.files && row.type === "file";
      const typeSelect = opts.files
        ? el(
            "select",
            {
              class: "select kv-type",
              title: "Field type",
              disabled: ro,
              onchange: (e) => {
                row.type = e.target.value;
                if (row.type === "file") row.value = "";
                else delete row.src;
                renderRequestPanel();
                changed();
              },
            },
            el("option", { value: "text", selected: !isFile }, "Text"),
            el("option", { value: "file", selected: isFile }, "File"),
          )
        : null;
      const valueCell = isFile
        ? fileButton(row, ro)
        : varField(el("input", {
            class: "kv-input",
            placeholder: "Value",
            value: row.value || "",
            spellcheck: false,
            autocomplete: "off",
            disabled: ro,
            onpaste: onPaste,
            oninput: (e) => {
              row.value = e.target.value;
              changed();
            },
          }));
      table.append(
        el(
          "div",
          { class: (opts.files ? "kv-row kv-row-form" : "kv-row") + (sel.has(row) ? " selected" : "") },
          rowGrip(sel.has(row), (e) => {
            selectRow(scope, rows, row, e);
            redraw(row);
          }, `Select row ${index + 1}`),
          el("input", {
            type: "checkbox",
            class: "kv-check",
            title: "Enable",
            checked: row.enabled !== false,
            disabled: ro,
            onchange: (e) => {
              row.enabled = e.target.checked;
              changed();
            },
          }),
          varField(el("input", {
            class: "kv-input",
            placeholder: "Key",
            value: row.key || "",
            spellcheck: false,
            autocomplete: "off",
            disabled: ro,
            onpaste: onPaste,
            oninput: (e) => {
              row.key = e.target.value;
              changed();
            },
          })),
          typeSelect,
          valueCell,
          el(
            "button",
            {
              class: "icon-btn",
              type: "button",
              title: "Remove",
              disabled: ro,
              onclick: () => {
                rows.splice(index, 1);
                sel.delete(row);
                renderRequestPanel();
                changed();
              },
            },
            "×",
          ),
        ),
      );
    });

    const count = sel.size;
    const tools = el(
      "div",
      { class: "kv-tools" },
      ro
        ? null
        : el(
            "button",
            {
              class: "add-row",
              type: "button",
              onclick: () => {
                rows.push(opts.files ? { key: "", value: "", enabled: true, type: "text" } : { key: "", value: "", enabled: true });
                renderRequestPanel();
                changed();
              },
            },
            `+ ${addLabel}`,
          ),
      el("span", { class: "grow" }),
      rows.length
        ? el(
            "button",
            { class: "add-row", type: "button", title: `Copy rows to paste into another request (${fmtShortcut("Ctrl+C")})`, onclick: () => run(() => copyRows(toCopy())) },
            count ? `Copy ${count} selected` : "Copy all",
          )
        : null,
      ro
        ? null
        : el(
            "button",
            {
              class: "add-row",
              type: "button",
              title: `Paste rows copied from another request (${fmtShortcut("Ctrl+V")})`,
              onclick: () => run(async () => table.pasteRows(await readClipRows(), null)),
            },
            "Paste",
          ),
      !ro && count
        ? el(
            "button",
            {
              class: "add-row danger-text",
              type: "button",
              onclick: () => {
                const keep = rows.filter((r) => !sel.has(r));
                rows.splice(0, rows.length, ...keep);
                sel.clear();
                changed();
                redraw();
              },
            },
            `Delete ${count}`,
          )
        : null,
    );
    if (ro && !rows.length) table.append(el("p", { class: "muted" }, "None."));
    table.append(tools);
    return table;
  }

  function fileName(path) {
    return (path || "").split(/[\\/]/).pop();
  }

  // Files are chosen in the system dialog: the Rust side only sends files picked on this computer.
  function fileButton(row, ro) {
    const name = fileName(row.src);
    return el(
      "button",
      {
        class: `kv-file${name ? "" : " empty"}`,
        type: "button",
        title: row.src ? `${row.src}\nClick to choose another file.` : "Choose a file",
        disabled: ro,
        onclick: async () => {
          try {
            const picked = await invoke("pick_file");
            if (!picked) return;
            row.src = picked.path;
            row.value = "";
            renderRequestPanel();
            changed();
          } catch (err) {
            toast(errText(err), "error");
          }
        },
      },
      icon("file"),
      el("span", { class: "kv-file-name" }, name || "Choose file…"),
    );
  }

  function bodyPanel() {
    const d = activeDraft();
    const ro = viewRO();
    const select = el(
      "select",
      {
        class: "select",
        "aria-label": "Body type",
        disabled: ro,
        onchange: (e) => {
          d.bodyType = e.target.value;
          renderRequestPanel();
          changed();
        },
      },
      Object.entries(BODY_TYPES).map(([value, label]) => el("option", { value, selected: value === d.bodyType }, label)),
    );

    let editor;
    let formatSelect = null;
    if (d.bodyType === "raw") {
      formatSelect = el(
        "select",
        {
          class: "select",
          "aria-label": "Raw body format",
          title: "Sets the Content-Type header",
          disabled: ro,
          onchange: (e) => {
            setRawFormat(d, e.target.value);
            renderRequestPanel();
            changed();
          },
        },
        Object.entries(RAW_FORMATS).map(([value, [label]]) => el("option", { value, selected: value === rawFormat(d) }, label)),
      );
      editor = createCodeEditor({
        value: d.bodyRaw,
        readOnly: ro,
        placeholder: rawFormat(d) === "xml" ? '<?xml version="1.0"?>\n<root>\n  <item>value</item>\n</root>' : '{ "key": "value" }',
        mode: () => rawFormat(d),
        // Checked as JSON when the Content-Type is JSON or not set (JSON is the default).
        lint: () => {
          const type = d.headers.filter((h) => h.enabled !== false && (h.key || "").trim().toLowerCase() === "content-type").pop();
          return !type || window.DakiyaSnippets.isJsonType(type.value);
        },
        onChange: (text) => {
          d.bodyRaw = text;
          changed();
        },
      });
    } else if (d.bodyType === "x-www-form-urlencoded") {
      editor = kvTable(d.bodyFields, "Add field");
    } else if (d.bodyType === "form-data") {
      editor = kvTable(d.bodyFields, "Add field", { files: true });
    } else if (d.bodyType === "binary") {
      // One file row, kept in bodyFields like a form-data file.
      if (!d.bodyFields.length || d.bodyFields[0].type !== "file") {
        d.bodyFields = [{ key: "file", value: "", enabled: true, type: "file", src: "" }];
      }
      editor = el(
        "div",
        { class: "binary-body" },
        fileButton(d.bodyFields[0], ro),
        el("p", { class: "muted" }, "The file is sent as the whole body. Content-Type is set from the file type unless you add the header yourself."),
      );
    } else {
      editor = el("p", { class: "muted" }, "This request has no body.");
    }
    return el("div", { class: "body-panel" }, formatSelect ? el("div", { class: "body-bar" }, select, formatSelect) : select, editor);
  }

  // Raw bodies: the format is the Content-Type header, so there is nothing new to store.
  const RAW_FORMATS = {
    json: ["JSON", "application/json"],
    xml: ["XML", "application/xml"],
    html: ["HTML", "text/html"],
    text: ["Text", "text/plain"],
  };

  function contentTypeRow(d) {
    return d.headers.filter((h) => (h.key || "").trim().toLowerCase() === "content-type" && h.enabled !== false).pop();
  }

  // No Content-Type means JSON, as when sending.
  function rawFormat(d) {
    const row = contentTypeRow(d);
    if (!row) return "json";
    const v = row.value || "";
    if (window.DakiyaSnippets.isJsonType(v)) return "json";
    if (window.DakiyaXml.isXmlType(v)) return "xml";
    if (/^\s*(text\/html|application\/xhtml)/i.test(v)) return "html";
    return "text";
  }

  function setRawFormat(d, format) {
    const value = RAW_FORMATS[format][1];
    const row = contentTypeRow(d);
    if (row) row.value = value;
    else d.headers.push({ key: "Content-Type", value, enabled: true });
  }

  function authPanel() {
    const d = activeDraft();
    const auth = d.auth;
    const ro = viewRO();
    const select = el(
      "select",
      {
        class: "select",
        "aria-label": "Auth type",
        disabled: ro,
        onchange: (e) => {
          d.authType = e.target.value;
          renderRequestPanel();
          changed();
        },
      },
      Object.entries(AUTH_TYPES).map(([value, label]) => el("option", { value, selected: value === d.authType }, label)),
    );

    if (S.savedView) {
      const note = d.authType === "none"
        ? "Sent without credentials."
        : "Credentials are not stored with saved responses.";
      return el("div", {}, select, el("p", { class: "muted" }, note));
    }

    const input = (key, type = "text") =>
      varField(el("input", {
        class: "kv-input",
        type,
        autocomplete: "off",
        spellcheck: false,
        value: auth[key],
        disabled: ro,
        oninput: (e) => {
          auth[key] = e.target.value;
          changed();
        },
      }));

    let fields = el("p", { class: "muted" }, "Requests are sent without credentials.");
    if (d.authType === "bearer") {
      fields = labelled("Token", input("token", "password"));
    } else if (d.authType === "basic") {
      fields = el("div", {}, labelled("Username", input("username")), labelled("Password", input("password", "password")));
    }
    return el("div", {}, select, fields);
  }

  function renderResponse() {
    const shown = S.savedView ? S.savedView.response : S.response;
    const tabNames = RESPONSE_TABS.filter((t) => t !== "Visualize" || (shown && !shown.error && canVisualize(shown)));
    const tab = tabNames.includes(S.resTab) ? S.resTab : "Body";
    $("response-tabs").replaceChildren(
      ...tabNames.map((t) =>
        el(
          "button",
          {
            class: "tab" + (t === tab ? " active" : ""),
            type: "button",
            role: "tab",
            "aria-selected": String(t === tab),
            onclick: () => {
              S.resTab = t;
              renderResponse();
            },
          },
          t,
        ),
      ),
    );

    const meta = $("response-meta");
    const body = $("response-body");
    const r = S.savedView ? S.savedView.response : S.response;

    if (S.sending && !S.savedView && S.draft && S.draft === S.sendingDraft) {
      const secs = Math.floor((Date.now() - S.sendStarted) / 1000);
      meta.replaceChildren(el("span", { class: "muted" }, `${secs} s`));
      body.classList.remove("code-host");
      body.replaceChildren(
        el(
          "p",
          { class: "placeholder" },
          secs < 5 ? "Waiting for the response…" : `Waiting for the response… ${secs} s. Slow APIs are given as long as they keep sending data; press Cancel to stop.`,
        ),
      );
      return;
    }

    if (!r) {
      meta.replaceChildren();
      body.classList.remove("code-host");
      body.replaceChildren(el("p", { class: "placeholder" }, "Send a request to see the response."));
      return;
    }
    if (r.error) {
      const f = r.failure || {};
      meta.replaceChildren(el("span", { class: "status s-err" }, f.kind === "Cancelled" ? "Cancelled" : f.kind ? `${f.kind} error` : "Error"));
      body.classList.remove("code-host");
      body.replaceChildren(
        el(
          "div",
          { class: "send-error" },
          el("div", { class: "error-text" }, r.error),
          f.hint ? el("p", { class: "muted" }, f.hint) : null,
          el(
            "div",
            { class: "send-error-actions" },
            f.kind === "TLS" && f.sent && hostOf(f.sent.url) && !tlsIgnored(f.sent.url)
              ? el(
                  "button",
                  { class: "btn-secondary", type: "button", onclick: () => run(() => ignoreTlsFor(hostOf(f.sent.url))) },
                  `Ignore certificate errors for ${hostOf(f.sent.url)}`,
                )
              : null,
            el("button", { class: "btn-link", type: "button", onclick: () => toggleConsole(true, "network") }, "Show details in the console"),
          ),
        ),
      );
      return;
    }

    const canSave = !S.savedView && !!S.lastSent && !!S.draft && canEditCol();
    meta.replaceChildren(...[
      el("span", { class: `status ${statusClass(r.status)}` }, `${r.status} ${r.statusText}`.trim()),
      el("span", {}, `${r.durationMs} ms`),
      el("span", {}, formatBytes(r.sizeBytes)),
      r.tlsUnverified
        ? el("span", { class: "tls-off", title: "Certificate errors are ignored for this host. Menu: Certificate exceptions." }, "Certificate not checked")
        : null,
    ].filter(Boolean));
    const copyLabel = tab === "Headers" ? "Copy headers" : "Copy response body";
    const copyBtn = el("button", { class: "icon-btn copy-btn", type: "button", title: copyLabel, "aria-label": copyLabel }, icon("copy"));
    copyBtn.addEventListener("click", () =>
      run(async () => {
        const text = tab === "Headers" ? r.headers.map((h) => `${h.key}: ${h.value}`).join("\n") : r.body.length > RESPONSE_VIEW_LIMIT ? r.body : responseText(r);
        await copyText(text);
        copyBtn.replaceChildren(icon("check"));
        setTimeout(() => copyBtn.replaceChildren(icon("copy")), 1200);
        toast(tab === "Headers" ? "Headers copied" : "Response copied", "ok");
      }),
    );
    // A binary response has no text to copy.
    if (!(r.binary && tab !== "Headers")) meta.append(copyBtn);
    if (canSave && !r.binary) {
      const tooBig = r.body.length > SAVE_RESPONSE_LIMIT;
      meta.append(
        el(
          "button",
          {
            class: "btn-secondary btn-small",
            type: "button",
            disabled: tooBig,
            title: tooBig ? `Too large to keep in Dakiya (over ${formatBytes(SAVE_RESPONSE_LIMIT)}). Use "Save to file".` : "Keep this response with the request",
            onclick: () => run(saveResponse),
          },
          "Save response",
        ),
      );
    }

    body.classList.toggle("code-host", tab === "Body" && !!r.body);
    if (tab === "Visualize") {
      body.replaceChildren(visualizeView(r));
    } else if (tab === "Headers") {
      body.replaceChildren(
        el(
          "table",
          { class: "headers-table" },
          r.headers.map((h) => el("tr", {}, el("th", {}, h.key), el("td", {}, h.value))),
        ),
      );
    } else if (r.binary) {
      body.replaceChildren(binaryNote(r));
    } else if (!r.body) {
      body.replaceChildren(el("p", { class: "placeholder" }, "(empty body)"));
    } else {
      // Kept while the same response is shown, so scroll, caret and search survive re-renders.
      if (!responseView || responseView.r !== r) {
        const kind = responseKind(r);
        const editor = createCodeEditor({
          value: responseText(r),
          readOnly: true,
          label: "Response body",
          vars: false,
          mode: () => (kind === "xml" || kind === "svg" ? "xml" : kind === "html" ? "html" : "json"),
        });
        const node =
          r.body.length > RESPONSE_VIEW_LIMIT
            ? el(
                "div",
                { class: "big-response" },
                el(
                  "div",
                  { class: "big-response-note" },
                  el("span", {}, `Large response (${formatBytes(r.sizeBytes || r.body.length)}). Showing the first ${formatBytes(RESPONSE_VIEW_LIMIT)}, not formatted.`),
                  el("button", { class: "btn-secondary btn-small", type: "button", onclick: () => run(() => saveResponseToFile(r)) }, "Save to file…"),
                ),
                editor,
              )
            : editor;
        responseView = { r, node };
      }
      if (body.firstChild !== responseView.node) body.replaceChildren(responseView.node);
    }
  }

  let responseView = null;

  // JSON is re-indented without parsing values, so large numbers stay exact.
  // Responses over this size are shown cut short (the window stays responsive); the whole body
  // can still be copied or saved to a file.
  const RESPONSE_VIEW_LIMIT = 2 * 1024 * 1024; // about 1.5 s to lay out the first time
  // Saved responses must fit within the backend's MAX_SAVED_BODY limit (5 MB).
  const SAVE_RESPONSE_LIMIT = 5 * 1024 * 1024;

  function responseText(r) {
    if (r.prettyBody === undefined) {
      if (r.body.length > RESPONSE_VIEW_LIMIT) {
        r.prettyBody = r.body.slice(0, RESPONSE_VIEW_LIMIT);
      } else {
        try {
          r.prettyBody = responseKind(r) === "xml" || responseKind(r) === "svg" ? window.DakiyaXml.beautifyXml(r.body) : beautifyJson(r.body);
        } catch {
          r.prettyBody = r.body;
        }
      }
    }
    return r.prettyBody;
  }

  // What kind of response this is: json, xml, svg, html, pdf, image, binary or text. Decided from
  // the Content-Type, or from the first characters when the server does not say.
  function responseType(r) {
    const h = (r.headers || []).find((x) => x.key.toLowerCase() === "content-type");
    return ((h && h.value) || "").split(";")[0].trim().toLowerCase();
  }

  function responseKind(r) {
    if (r.kind) return r.kind;
    const type = responseType(r);
    let kind = "text";
    if (r.binary) kind = type === "application/pdf" ? "pdf" : type.startsWith("image/") ? "image" : "binary";
    else if (/json/.test(type)) kind = "json";
    else if (type === "image/svg+xml") kind = "svg";
    else if (window.DakiyaXml.isXmlType(type)) kind = "xml";
    else if (type === "text/html" || type === "application/xhtml+xml") kind = "html";
    else if (!type || type === "text/plain") {
      const head = String(r.body || "").slice(0, 300).trimStart();
      if (/^<\?xml\b/i.test(head)) kind = "xml";
      else if (/^<!doctype html|^<html[\s>]/i.test(head)) kind = "html";
    }
    r.kind = kind;
    return kind;
  }

  const canVisualize = (r) => ["html", "svg", "pdf", "image"].includes(responseKind(r));

  const BINARY_EXT = { "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/bmp": "bmp", "image/avif": "avif", "image/x-icon": "ico", "image/vnd.microsoft.icon": "ico" };

  function binaryNote(r) {
    const type = responseType(r) || "unknown type";
    const kept = !!r.bodyBase64;
    return el(
      "div",
      { class: "binary-note" },
      el("p", {}, `Binary response (${type}, ${formatBytes(r.sizeBytes)}).`),
      kept
        ? el("p", { class: "muted" }, canVisualize(r) ? "Open the Visualize tab to see it, or save it to a file." : "It cannot be shown as text. Save it to a file.")
        : el("p", { class: "muted" }, `Over ${formatBytes(25 * 1024 * 1024)}: Dakiya does not keep binary responses this large.`),
      kept ? el("button", { class: "btn-secondary btn-small", type: "button", onclick: () => run(() => saveResponseToFile(r)) }, "Save to file…") : null,
    );
  }

  // Blob URLs are used only when the app is opened in a plain browser (tests); in the desktop app
  // the page comes from the dkpreview protocol, which carries its own security policy.
  async function previewUrl(r, { fresh = false } = {}) {
    if (fresh && r.previewUrl) {
      if (!window.__TAURI__ && String(r.previewUrl).startsWith("blob:")) URL.revokeObjectURL(r.previewUrl);
      r.previewUrl = null;
    }
    if (r.previewUrl) return r.previewUrl;
    const type = responseType(r) || (responseKind(r) === "html" ? "text/html" : "");
    if (window.__TAURI__) {
      r.previewUrl = await invoke("preview_store", {
        body: r.binary ? null : r.body,
        bodyBase64: r.binary ? r.bodyBase64 || null : null,
        contentType: type,
        baseUrl: (r.finalUrl || "").trim(),
      });
    } else {
      const bytes = r.binary ? Uint8Array.from(atob(r.bodyBase64 || ""), (c) => c.charCodeAt(0)) : new TextEncoder().encode(r.body);
      r.previewUrl = URL.createObjectURL(new Blob([bytes], { type }));
    }
    return r.previewUrl;
  }

  // The Visualize tab. HTML runs in a frame with no scripts and no forms; images load as pictures
  // (scripts inside an SVG do not run); a PDF opens in the system's PDF viewer. Kept per response so
  // a re-draw does not reload it.
  const visuals = new WeakMap(); // response -> its Visualize node
  function visualizeView(r) {
    if (visuals.has(r)) return visuals.get(r);
    const kind = responseKind(r);
    const holder = el("div", { class: "visualize" }, el("p", { class: "placeholder" }, "Loading preview…"));
    visuals.set(r, holder);
    if (r.binary && !r.bodyBase64) {
      holder.replaceChildren(binaryNote(r));
      return holder;
    }
    const load = (retried) => {
      previewUrl(r, { fresh: retried }).then(
        (url) => {
          const retry = () => {
            if (retried) return;
            load(true);
          };
          if (kind === "image" || kind === "svg") {
            holder.classList.add("visualize-image");
            const img = el("img", { src: url, alt: "Response image" });
            img.addEventListener("error", retry, { once: true });
            holder.replaceChildren(img);
          } else if (kind === "pdf") {
            const frame = el("iframe", { class: "visual-frame", src: url, title: "PDF response" });
            frame.addEventListener("error", retry, { once: true });
            holder.replaceChildren(frame);
          } else {
            const frame = el("iframe", { class: "visual-frame html", src: url, title: "HTML response", sandbox: "", referrerpolicy: "no-referrer" });
            frame.addEventListener("error", retry, { once: true });
            holder.replaceChildren(
              el("div", { class: "visual-note" }, "Shown without scripts. Links, forms and scripts do not work here."),
              frame,
            );
          }
        },
        (err) => holder.replaceChildren(el("p", { class: "placeholder" }, `Could not show the preview: ${errText(err)}`)),
      );
    };
    load(false);
    return holder;
  }

  function responseFileExt(r) {
    if (r.binary) return BINARY_EXT[responseType(r)] || "bin";
    if (responseKind(r) === "svg") return "svg";
    const type = ((r.headers || []).find((h) => h.key.toLowerCase() === "content-type") || {}).value || "";
    if (/json/i.test(type)) return "json";
    if (/xml/i.test(type)) return "xml";
    if (/html/i.test(type)) return "html";
    if (/csv/i.test(type)) return "csv";
    return "txt";
  }

  async function saveResponseToFile(r) {
    const ext = responseFileExt(r);
    const name = `${(S.draft && S.draft.name.trim()) || "response"}.${ext}`;
    const saved = r.binary
      ? await invoke("save_binary_file", { name, base64: r.bodyBase64, ext })
      : await invoke("save_text_file", { name, contents: r.body, ext });
    if (saved) toast("Response saved", "ok");
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = el("textarea", { class: "offscreen", value: text });
      document.body.append(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      if (!ok) throw new Error("Could not copy to the clipboard.");
    }
  }

  // ---------- Sending ----------

  // A failure from send_request is an object (kind, hint, causes, what was sent); anything
  // else (for example a missing variable) becomes the same shape.
  function asFailure(err, kind = "Error") {
    if (err && typeof err === "object" && typeof err.message === "string" && err.kind) return err;
    return { message: errText(err), kind, hint: null, causes: [], sent: null, redirects: [], durationMs: 0 };
  }

  // ---------- Certificate exceptions ----------
  // Hosts whose certificate errors are ignored, as Postman's "SSL certificate verification" off,
  // but per host. Kept on this computer only, so a shared request cannot turn checks off.

  const TLS_KEY = "dk.tls.ignoreHosts";

  function tlsIgnoredHosts() {
    try {
      const list = JSON.parse(localStorage.getItem(TLS_KEY) || "[]");
      return Array.isArray(list) ? list.filter((h) => typeof h === "string") : [];
    } catch {
      return [];
    }
  }

  function setTlsIgnoredHosts(list) {
    localStorage.setItem(TLS_KEY, JSON.stringify([...new Set(list)].sort()));
  }

  function hostOf(url) {
    try {
      return new URL(url).host.toLowerCase();
    } catch {
      return "";
    }
  }

  const tlsIgnored = (url) => !!hostOf(url) && tlsIgnoredHosts().includes(hostOf(url));

  async function ignoreTlsFor(host) {
    const ok = await confirmAction(
      `Ignore certificate errors for ${host}? Requests to it will not check who the server is, so use this only for test servers you trust. You can undo it from the menu: Certificate exceptions.`,
      "Ignore and resend",
    );
    if (!ok) return;
    setTlsIgnoredHosts([...tlsIgnoredHosts(), host]);
    send();
  }

  function openTlsExceptions() {
    openSettings("tls");
  }

  async function send() {
    if (!S.draft || S.sending || S.savedView) return;
    const entry = { id: ++CON.seq, at: new Date(), name: S.draft.name, method: S.draft.method, url: S.draft.url };
    let request;
    try {
      request = buildRequest(resolveDraft(S.draft));
    } catch (err) {
      entry.error = asFailure(err, "Setup");
      S.response = { error: entry.error.message, failure: entry.error };
      S.resTab = "Body";
      logConsole(entry);
      renderResponse();
      return;
    }
    entry.method = request.method;
    entry.url = request.url;
    request.ignoreTls = tlsIgnored(request.url);
    entry.ignoreTls = request.ignoreTls;
    entry.requestBody = request.form
      ? request.form.map((f) => (f.kind === "file" ? `${f.key}: [file] ${fileName(f.src)}` : `${f.key}: ${f.value}`)).join("\n")
      : request.body || "";

    S.lastSent = snapshotOf(S.draft);
    S.sending = true;
    const draft = S.draft;
    const workspace = S.workspace;
    S.sendingDraft = draft;
    S.sendStarted = Date.now();
    // A ticking "Waiting… 12 s" so a slow API does not look like a hung app.
    const ticker = setInterval(() => S.draft === draft && renderResponse(), 1000);
    // The person may switch tabs while waiting: the response goes to the tab that sent it.
    const deliver = (res) => {
      // A picture or PDF has no text, so it opens on Visualize.
      const first = !res.error && res.binary && canVisualize(res) ? "Visualize" : "Body";
      if (S.draft === draft) {
        S.response = res;
        if (first === "Visualize") S.resTab = first;
      } else {
        const tab = S.tabs.find((t) => t.state && t.state.draft === draft);
        if (tab) {
          tab.state.response = res;
          tab.state.resTab = first;
        }
      }
    };
    renderRequestBar();
    try {
      // Sent by the Rust side without Dakiya's session, so the API under test never sees it.
      const res = await invoke("send_request", { input: request });
      entry.response = res;
      deliver(res);
      reportUsage(workspace, draft, request.method, res.status);
    } catch (err) {
      entry.error = asFailure(err);
      deliver({ error: entry.error.message, failure: entry.error });
      reportUsage(workspace, draft, request.method, 0);
    } finally {
      clearInterval(ticker);
      S.sending = false;
      S.sendingDraft = null;
      logConsole(entry);
      renderRequestBar();
      renderResponse();
    }
  }

  // Tells the backend a request was sent, for the admin analytics. Ids, method and status class only:
  // never the URL, headers or body. Fire and forget: a failure here must never touch sending.
  function reportUsage(workspace, draft, method, status) {
    if (!workspace) return;
    const row = S.requests.find((r) => r.id === draft.id);
    const body = { method, status: Number.isInteger(status) ? status : 0 };
    if (row && row.collection) body.collection = row.collection;
    else body.workspace = workspace.id;
    api("POST", "/api/usage/send/", body).catch(() => {});
  }

  // ---------- Code snippets ----------
  //
  // A sidebar with the current request as cURL, Node.js, Python or Bash (snippets.js). It is built
  // from the same request the Send button builds, so it matches what goes out. Secret variables and
  // Auth credentials show as YOUR_... placeholders unless "Include secret values" is ticked; that
  // choice is not remembered, so it is off again the next time the app starts.

  const SNIP = {
    open: localStorage.getItem("dk.snip.open") === "1",
    lang: localStorage.getItem("dk.snip.lang") || "curl",
    secrets: false,
    mounted: false,
    code: "",
    codeBox: null,
    note: null,
  };

  const placeholder = (name) => `YOUR_${String(name).replace(/[^A-Za-z0-9]+/g, "_").toUpperCase()}`;

  function snippetRequest(d) {
    const hide = !SNIP.secrets;
    const map = {};
    for (const [key, v] of Object.entries(varLookup())) {
      map[key] = v.value === MASK || (hide && v.secret) ? placeholder(key) : v.value;
    }
    const resolved = resolveDraft(d, map);
    if (hide) {
      const mask = (value, name) => (value ? placeholder(name) : "");
      resolved.auth = {
        token: mask(d.auth.token, "token"),
        username: mask(d.auth.username, "username"),
        password: mask(d.auth.password, "password"),
      };
    }
    const request = buildRequest(resolved);
    if (hide && d.authType === "basic") {
      const i = request.headers.map((h) => h.key).lastIndexOf("Authorization");
      if (i >= 0) request.headers[i].value = "Basic YOUR_BASE64_CREDENTIALS";
    }
    return request;
  }

  function mountSnippet() {
    if (SNIP.mounted) return;
    SNIP.mounted = true;
    const langs = window.DakiyaSnippets.LANGUAGES;
    if (!langs.some((l) => l.id === SNIP.lang)) SNIP.lang = langs[0].id;
    SNIP.codeBox = el("div", { class: "snip-code" });
    SNIP.note = el("p", { class: "muted snip-note" });
    const select = el(
      "select",
      {
        class: "select",
        "aria-label": "Language",
        onchange: (e) => {
          SNIP.lang = e.target.value;
          localStorage.setItem("dk.snip.lang", SNIP.lang);
          renderSnippet();
        },
      },
      langs.map((l) => el("option", { value: l.id, selected: l.id === SNIP.lang }, l.label)),
    );
    const copy = el(
      "button",
      {
        class: "snip-close snip-copy",
        type: "button",
        title: "Copy to clipboard",
        "aria-label": "Copy the snippet to the clipboard",
        onclick: () => {
          if (!SNIP.code) return;
          copyText(SNIP.code)
            .then(() => toast("Copied to clipboard", "ok", 1600))
            .catch((err) => toast(errText(err), "error"));
        },
      },
      icon("copy"),
    );
    const close = el("button", { class: "snip-close", type: "button", title: "Close", "aria-label": "Close code snippet", onclick: () => setSnippetOpen(false) }, icon("close"));
    const secrets = el("input", {
      type: "checkbox",
      checked: SNIP.secrets,
      onchange: (e) => {
        SNIP.secrets = e.target.checked;
        renderSnippet();
      },
    });
    $("snippet-panel").replaceChildren(
      el("div", { class: "snip-head" }, el("strong", { class: "grow-text" }, "Code snippet"), copy, close),
      el("div", { class: "snip-tools" }, select),
      SNIP.codeBox,
      el("label", { class: "secret-toggle snip-secrets" }, secrets, "Include secret values"),
      SNIP.note,
    );
  }

  function setSnippetOpen(open) {
    SNIP.open = open;
    localStorage.setItem("dk.snip.open", open ? "1" : "0");
    renderSnippet();
  }

  function renderSnippet() {
    const draft = S.page === "request" ? activeDraft() : null;
    const show = SNIP.open && !!draft;
    $("code-btn").setAttribute("aria-pressed", String(SNIP.open));
    $("code-btn").classList.toggle("on", SNIP.open);
    $("snippet-panel").classList.toggle("hidden", !show);
    $("snippet-resize").classList.toggle("hidden", !show);
    if (!show) return;
    mountSnippet();

    let code = "";
    let problem = "";
    try {
      code = window.DakiyaSnippets.generate(SNIP.lang, snippetRequest(draft));
    } catch (err) {
      problem = errText(err);
    }
    SNIP.code = code;
    // Coloured tokens, split into numbered lines (a token such as a body string can span lines).
    const lines = [[]];
    if (code) {
      for (const t of window.DakiyaSnippets.highlight(SNIP.lang, code.replace(/\n$/, ""))) {
        t.text.split("\n").forEach((part, k) => {
          if (k) lines.push([]);
          if (part) lines[lines.length - 1].push(t.cls ? el("span", { class: t.cls }, part) : part);
        });
      }
    }
    SNIP.codeBox.replaceChildren(
      ...(problem
        ? [el("p", { class: "muted" }, problem)]
        : code
          ? lines.map((parts, i) => el("div", { class: "snip-line", "data-n": String(i + 1) }, el("span", {}, ...(parts.length ? parts : [" "]))))
          : []),
    );
    SNIP.note.textContent = SNIP.secrets
      ? "Contains secret values. Do not paste it into chats or tickets."
      : "Secret variables and Auth credentials are shown as YOUR_... placeholders.";
    SNIP.note.classList.toggle("warn", SNIP.secrets);
  }

  // ---------- Console: a log of every request sent from this window ----------
  //
  // Kept in memory only, never saved or sent anywhere, and cleared when the account changes.
  // Credentials in headers are masked until clicked.

  const CONSOLE_MAX = 300;
  const CONSOLE_BODY_PREVIEW = 20000;
  const SENSITIVE_HEADERS = new Set(["authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key", "api-key", "x-auth-token"]);
  const CON = {
    entries: [],
    open: false,
    view: "network", // "network" | "mcp"
    filter: "",
    errorsOnly: false,
    expanded: new Set(),
    revealed: new Set(),
    unseen: 0,
    seq: 0,
    height: Math.min(Math.max(Number(localStorage.getItem("dk.console.height")) || 260, 120), 800),
  };

  // ---------- MCP live activity, status pill, sync & conflict protection ----------

  const MCP_MAX = 200;
  const MCP_PULSE_MS = 2300;
  const MCP_PILL_PULSE_MS = 4000;
  const MCP_SYNC_DEBOUNCE_MS = 150;
  const MCP = {
    status: null,
    running: false,
    stopping: false,
    events: [],
    expanded: new Set(),
    seq: 0,
    activityPulse: false,
    pulseTimer: null,
    pulsing: new Map(), // "resource:id" -> timeout id
    syncTimer: null,
    syncInFlight: false,
    pendingResources: new Set(),
    pendingPulses: [],
    pendingOpenReqPatch: null,
    conflict: null, // { requestId, request, fields, ts }
    lastStatusCheck: 0,
  };

  function normalizeMcpResource(res) {
    const r = String(res || "").toLowerCase().trim().replace(/_/g, "-");
    if (r === "workspace" || r === "workspaces") return "workspaces";
    if (r === "collection" || r === "collections") return "collections";
    if (r === "folder" || r === "folders") return "folders";
    if (r === "request" || r === "requests") return "requests";
    if (r === "environment" || r === "environments") return "environments";
    if (r === "variable" || r === "variables") return "variables";
    if (r === "saved-response" || r === "saved-responses" || r === "saved") return "saved-responses";
    return r;
  }

  function mcpPulseClass(resource, id) {
    const key = `${resource}:${id}`;
    return MCP.pulsing.has(key) ? " mcp-pulse" : "";
  }

  function triggerMcpPulse(resource, id) {
    const norm = normalizeMcpResource(resource);
    if (!norm || id === null || id === undefined || id === "") return;
    const sid = String(id);
    const key = `${norm}:${sid}`;
    const prev = MCP.pulsing.get(key);
    if (prev) clearTimeout(prev);

    const nodes = document.querySelectorAll(`[data-mcp-res="${CSS.escape(norm)}"][data-mcp-id="${CSS.escape(sid)}"]`);
    for (const n of nodes) {
      n.classList.remove("mcp-pulse");
      // Force reflow so rapid consecutive updates restart the pulse animation cleanly.
      void n.offsetWidth;
      n.classList.add("mcp-pulse");
    }

    const timer = setTimeout(() => {
      MCP.pulsing.delete(key);
      const stale = document.querySelectorAll(`[data-mcp-res="${CSS.escape(norm)}"][data-mcp-id="${CSS.escape(sid)}"]`);
      for (const n of stale) n.classList.remove("mcp-pulse");
    }, MCP_PULSE_MS);
    MCP.pulsing.set(key, timer);
  }

  function applyMcpStatus(st) {
    if (!st || typeof st !== "object") return;
    MCP.status = st;
    MCP.running = !!st.running;
    if (!MCP.running) {
      MCP.activityPulse = false;
      clearTimeout(MCP.pulseTimer);
      MCP.pulseTimer = null;
    }
    renderMcpPill();
  }

  async function refreshMcpStatus(force = false) {
    const now = Date.now();
    if (!force && now - MCP.lastStatusCheck < 5000) return;
    MCP.lastStatusCheck = now;
    try {
      const st = await invoke("mcp_status");
      applyMcpStatus(st);
    } catch {
      // Ignore quietly outside Tauri or if unavailable.
    }
  }

  async function stopMcpServer() {
    if (MCP.stopping) return;
    MCP.stopping = true;
    renderMcpPill();
    try {
      const res = await invoke("mcp_stop");
      if (res && typeof res === "object" && "running" in res) {
        applyMcpStatus(res);
      } else {
        MCP.running = false;
        MCP.activityPulse = false;
        clearTimeout(MCP.pulseTimer);
        MCP.pulseTimer = null;
        if (MCP.status) MCP.status = { ...MCP.status, running: false, enabled: false };
      }
      toast("MCP server stopped", "ok", 2200);
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      MCP.stopping = false;
      renderMcpPill();
    }
  }

  function clearMcpActivity() {
    MCP.events = [];
    MCP.expanded.clear();
    renderMcpPill();
    renderConsole();
  }

  function resetMcpState() {
    MCP.events = [];
    MCP.expanded.clear();
    MCP.conflict = null;
    MCP.activityPulse = false;
    clearTimeout(MCP.pulseTimer);
    MCP.pulseTimer = null;
    clearTimeout(MCP.syncTimer);
    MCP.syncTimer = null;
    MCP.pendingResources.clear();
    MCP.pendingPulses = [];
    MCP.pendingOpenReqPatch = null;
    for (const timer of MCP.pulsing.values()) clearTimeout(timer);
    MCP.pulsing.clear();
    renderMcpPill();
    renderMcpConflictBanner();
  }

  function renderMcpPill() {
    const pill = $("mcp-pill");
    const badge = $("mcp-badge");
    const stopBtn = $("mcp-stop-btn");
    if (!pill || !badge || !stopBtn) return;

    const count = MCP.events.length;
    pill.classList.toggle("on", MCP.running);
    pill.classList.toggle("active-pulse", MCP.running && MCP.activityPulse);
    pill.setAttribute("aria-pressed", String(CON.open && CON.view === "mcp"));
    pill.title = MCP.running
      ? "MCP server running — click to view activity"
      : "MCP server stopped — click to configure";

    badge.textContent = count > 99 ? "99+" : String(count);
    badge.classList.toggle("hidden", count === 0);

    stopBtn.classList.toggle("hidden", !MCP.running);
    stopBtn.disabled = MCP.stopping;
    stopBtn.textContent = MCP.stopping ? "Stopping…" : "Stop";
  }

  function renderMcpConflictBanner() {
    const banner = $("mcp-conflict-banner");
    if (!banner) return;
    const c = MCP.conflict;
    if (!c || !S.draft || String(S.draft.id) !== String(c.requestId) || S.savedView || S.page !== "request") {
      banner.classList.add("hidden");
      banner.replaceChildren();
      return;
    }

    const fields = Array.isArray(c.fields) ? c.fields.filter(Boolean).slice(0, 6) : [];
    const loadBtn = el(
      "button",
      {
        class: "btn-secondary btn-small",
        type: "button",
        onclick: () => {
          if (!MCP.conflict || !S.draft) return;
          const fresh = MCP.conflict.request;
          clearTimeout(saveTimer);
          S.dirty = false;
          S.saveError = false;
          S.draft = fromApi(fresh);
          upsertRequest(fresh);
          const tab = S.tabs.find((t) => t.id === fresh.id);
          if (tab) {
            tab.name = fresh.name;
            tab.method = fresh.method;
          }
          MCP.conflict = null;
          renderMcpConflictBanner();
          renderRequestBar();
          renderRequestPanel();
          renderSidebar();
          renderTabs();
          renderSnippet();
          renderSaveState();
          toast("Loaded agent's version", "ok", 2200);
        },
      },
      "Load agent's version",
    );
    const keepBtn = el(
      "button",
      {
        class: "btn-secondary btn-small",
        type: "button",
        onclick: () => {
          MCP.conflict = null;
          renderMcpConflictBanner();
        },
      },
      "Keep mine",
    );

    banner.replaceChildren(
      el("span", { class: "mcp-conflict-dot", "aria-hidden": "true" }),
      el("span", {}, "MCP updated this request"),
      fields.length
        ? el(
            "span",
            { class: "mcp-conflict-fields" },
            ...fields.map((f) => el("span", { class: "mcp-field-chip" }, String(f))),
          )
        : null,
      el("span", { class: "mcp-conflict-actions" }, loadBtn, keepBtn),
    );
    banner.classList.remove("hidden");
  }

  function mcpEventDate(ts) {
    if (ts instanceof Date) return ts;
    if (typeof ts === "number" && Number.isFinite(ts)) {
      return new Date(ts < 1e12 ? ts * 1000 : ts);
    }
    if (typeof ts === "string" && ts) {
      const parsed = new Date(ts);
      if (!Number.isNaN(parsed.getTime())) return parsed;
    }
    return new Date();
  }

  function onMcpActivity(payload) {
    if (!payload || typeof payload !== "object") return;
    if (!S.me) return;

    if (!MCP.running) MCP.running = true;
    MCP.activityPulse = true;
    clearTimeout(MCP.pulseTimer);
    MCP.pulseTimer = setTimeout(() => {
      MCP.activityPulse = false;
      renderMcpPill();
    }, MCP_PILL_PULSE_MS);

    MCP.seq += 1;
    const ev = {
      id: payload.id !== undefined && payload.id !== null ? String(payload.id) : `mcp-${MCP.seq}`,
      ts: payload.ts,
      kind: String(payload.kind || "read").toLowerCase(),
      method: String(payload.method || "").toUpperCase(),
      target: String(payload.target || ""),
      resource: payload.resource ? String(payload.resource) : "",
      resource_id: payload.resource_id !== undefined && payload.resource_id !== null ? payload.resource_id : null,
      status: payload.status,
      ok: payload.ok !== false,
      duration_ms: payload.duration_ms,
      fields: Array.isArray(payload.fields) ? payload.fields.map(String) : [],
      summary: String(payload.summary || ""),
      detail: payload.detail,
    };

    MCP.events.push(ev);
    if (MCP.events.length > MCP_MAX) {
      const dropped = MCP.events.splice(0, MCP.events.length - MCP_MAX);
      for (const d of dropped) MCP.expanded.delete(d.id);
    }

    renderMcpPill();
    if (CON.open && CON.view === "mcp") renderConsole();

    if (ev.kind === "write" && ev.ok === true) {
      queueMcpSync(ev);
    }
  }

  function queueMcpSync(ev) {
    const resource = normalizeMcpResource(ev.resource);
    if (resource) MCP.pendingResources.add(resource);
    if (resource && ev.resource_id !== null && ev.resource_id !== undefined && ev.resource_id !== "") {
      MCP.pendingPulses.push({ resource, id: ev.resource_id });
    }
    if (
      resource === "requests" &&
      ev.method === "PATCH" &&
      S.draft &&
      S.draft.id !== null &&
      S.draft.id !== undefined &&
      ev.resource_id !== null &&
      String(S.draft.id) === String(ev.resource_id)
    ) {
      const mergedFields = MCP.pendingOpenReqPatch
        ? [...new Set([...(MCP.pendingOpenReqPatch.fields || []), ...(ev.fields || [])])]
        : [...(ev.fields || [])];
      MCP.pendingOpenReqPatch = { id: S.draft.id, fields: mergedFields, ts: ev.ts || new Date().toISOString() };
    }

    clearTimeout(MCP.syncTimer);
    MCP.syncTimer = setTimeout(() => {
      flushMcpSync().catch(() => {});
    }, MCP_SYNC_DEBOUNCE_MS);
  }

  async function flushMcpSync() {
    if (!S.me) return;
    if (MCP.syncInFlight) return;
    if (!MCP.pendingResources.size && !MCP.pendingOpenReqPatch && !MCP.pendingPulses.length) return;

    MCP.syncInFlight = true;
    const resources = new Set(MCP.pendingResources);
    const pulses = MCP.pendingPulses.splice(0);
    const openReqPatch = MCP.pendingOpenReqPatch;
    MCP.pendingResources.clear();
    MCP.pendingOpenReqPatch = null;

    let sidebarDirty = false;
    let selectorsDirty = false;
    let tabsDirty = false;
    let envPageDirty = false;
    let allWsDirty = false;

    try {
      if (resources.has("workspaces")) {
        const list = await api("GET", "/api/workspaces/");
        if (!S.me) return;
        S.workspaces = list;
        if (S.workspace) {
          const fresh = list.find((w) => w.id === S.workspace.id);
          if (!fresh) {
            const oldName = S.workspace.name;
            clearTimeout(saveTimer);
            S.workspace = null;
            S.collections = [];
            S.collection = null;
            S.folders = [];
            S.requests = [];
            S.saved = [];
            S.draft = null;
            S.savedView = null;
            S.response = null;
            S.lastSent = null;
            S.environments = [];
            S.environment = null;
            S.envVars = [];
            S.collVars = [];
            S.tabs = [];
            S.dirty = false;
            S.saveError = false;
            MCP.conflict = null;
            S.page = "request";
            toast(`Workspace "${oldName}" was removed by MCP.`, "info");
          } else {
            S.workspace = fresh;
          }
        }
        sidebarDirty = true;
        selectorsDirty = true;
        if (S.page === "allws") allWsDirty = true;
      }

      if (resources.has("collections") && S.workspace) {
        const wsId = S.workspace.id;
        await refreshCollections();
        if (!S.me || !S.workspace || S.workspace.id !== wsId) return;
        S.tabs = S.tabs.filter((t) => t.kind === "page" || S.collections.some((c) => c.id === t.collectionId));
        if (!S.collection) {
          S.folders = [];
          S.requests = [];
          S.saved = [];
          if (!S.dirty) {
            S.draft = null;
            S.savedView = null;
            S.response = null;
            S.lastSent = null;
            MCP.conflict = null;
          }
        }
        sidebarDirty = true;
        selectorsDirty = true;
        tabsDirty = true;
      }

      if (resources.has("folders") && S.collection) {
        const colId = S.collection.id;
        const folders = await api("GET", `/api/folders/?collection=${colId}`);
        if (!S.me || !S.collection || S.collection.id !== colId) return;
        S.folders = folders;
        sidebarDirty = true;
        selectorsDirty = true;
      }

      if (resources.has("requests") && S.collection) {
        const colId = S.collection.id;
        const requests = await api("GET", `/api/requests/?collection=${colId}`);
        if (!S.me || !S.collection || S.collection.id !== colId) return;
        const activeId = S.draft && S.draft.id;
        const keepActiveLocal = activeId && (S.dirty || S.saving);
        const prevActiveRow = keepActiveLocal ? S.requests.find((r) => r.id === activeId) : null;
        S.requests = requests;
        if (keepActiveLocal && prevActiveRow) {
          const freshActive = S.requests.find((r) => r.id === activeId);
          if (freshActive) {
            freshActive.name = prevActiveRow.name;
            freshActive.method = prevActiveRow.method;
            freshActive.folder = prevActiveRow.folder;
          }
        }
        for (const tab of S.tabs) {
          if (tab.kind === "page") continue;
          if (keepActiveLocal && tab.id === activeId) continue;
          const row = S.requests.find((r) => r.id === tab.id);
          if (row) {
            tab.name = row.name;
            tab.method = row.method;
          }
        }
        if (activeId && !openReqPatch && !S.requests.some((r) => r.id === activeId)) {
          if (!S.dirty && !S.saving && !S.savedView) {
            S.draft = null;
            S.response = null;
            S.lastSent = null;
            MCP.conflict = null;
            S.tabs = S.tabs.filter((t) => t.id !== activeId);
            renderRequestBar();
            renderRequestPanel();
            renderResponse();
            renderSnippet();
            renderSaveState();
            toast("Current request was deleted by MCP", "info", 2800);
          } else {
            toast("Current request was deleted by MCP — your unsaved edits remain open.", "info", 4000);
          }
        }
        sidebarDirty = true;
        tabsDirty = true;
      }

      if (openReqPatch && S.draft && String(S.draft.id) === String(openReqPatch.id)) {
        const reqId = openReqPatch.id;
        const fresh = await api("GET", `/api/requests/${reqId}/`);
        if (!S.me || !S.draft || String(S.draft.id) !== String(reqId)) return;
        if (!S.dirty && !S.saving) {
          MCP.conflict = null;
          S.draft = fromApi(fresh);
          upsertRequest(fresh);
          const tab = S.tabs.find((t) => t.id === fresh.id);
          if (tab) {
            tab.name = fresh.name;
            tab.method = fresh.method;
          }
          renderMcpConflictBanner();
          renderRequestBar();
          renderRequestPanel();
          renderSnippet();
          renderSaveState();
          sidebarDirty = true;
          tabsDirty = true;
          toast("Updated by MCP", "info", 2400);
        } else {
          MCP.conflict = {
            requestId: fresh.id,
            request: fresh,
            fields: openReqPatch.fields,
            ts: openReqPatch.ts,
          };
          renderMcpConflictBanner();
        }
      }

      if (resources.has("environments") && S.workspace) {
        const wsId = S.workspace.id;
        await refreshEnvironments();
        if (!S.me || !S.workspace || S.workspace.id !== wsId) return;
        selectorsDirty = true;
        if (S.page === "env") {
          if (!envScopeValid(S.envScope)) S.envScope = defaultEnvScope();
          if (varTimers.size === 0) {
            await loadEnvPageVars();
            if (!S.me) return;
          }
          envPageDirty = true;
        }
      }

      if (resources.has("variables")) {
        if (S.environment) await loadEnvVars();
        if (!S.me) return;
        if (S.collection) await loadCollVars();
        if (!S.me) return;
        if (S.page === "env" && varTimers.size === 0) {
          await loadEnvPageVars();
          if (!S.me) return;
          envPageDirty = true;
        }
        const urlEl = $("url");
        if (urlEl && urlEl.paintVars) urlEl.paintVars();
      }

      if (resources.has("saved-responses") && S.collection) {
        const colId = S.collection.id;
        const saved = await api("GET", `/api/saved-responses/?collection=${colId}`);
        if (!S.me || !S.collection || S.collection.id !== colId) return;
        S.saved = saved;
        sidebarDirty = true;
      }

      if (sidebarDirty) renderSidebar();
      if (selectorsDirty) renderSelectors();
      if (tabsDirty) renderTabs();
      if (envPageDirty) renderEnvPage();
      if (allWsDirty) renderAllWorkspaces();
      renderMcpConflictBanner();

      for (const p of pulses) triggerMcpPulse(p.resource, p.id);
    } catch {
      // Avoid noisy background toasts if a transient read fails during rapid MCP bursts.
    } finally {
      MCP.syncInFlight = false;
      if (MCP.pendingResources.size || MCP.pendingOpenReqPatch || MCP.pendingPulses.length) {
        clearTimeout(MCP.syncTimer);
        MCP.syncTimer = setTimeout(() => {
          flushMcpSync().catch(() => {});
        }, MCP_SYNC_DEBOUNCE_MS);
      }
    }
  }

  function entryFailed(e) {
    return !!e.error || (e.response && e.response.status >= 400);
  }

  function logConsole(entry) {
    CON.entries.push(entry);
    if (CON.entries.length > CONSOLE_MAX) {
      const dropped = CON.entries.splice(0, CON.entries.length - CONSOLE_MAX);
      for (const d of dropped) {
        CON.expanded.delete(d.id);
        CON.revealed.delete(d.id);
      }
    }
    if (!CON.open && entry.error) CON.unseen += 1;
    // Failures open their details straight away.
    if (entry.error) CON.expanded.add(entry.id);
    renderConsole();
  }

  function clearConsole() {
    CON.entries = [];
    CON.expanded.clear();
    CON.revealed.clear();
    CON.unseen = 0;
    renderConsole();
  }

  function toggleConsole(force, view) {
    if (view === "network" || view === "mcp") CON.view = view;
    CON.open = typeof force === "boolean" ? force : !CON.open;
    if (CON.open && CON.view === "network") CON.unseen = 0;
    renderMcpPill();
    renderConsole();
    if (CON.open) {
      const last = $("console-panel").querySelector(".con-list");
      if (last) last.scrollTop = last.scrollHeight;
    }
  }

  function clockText(date) {
    const pad = (n, w = 2) => String(n).padStart(w, "0");
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
  }

  function maskedValue(entry, key, value) {
    if (!SENSITIVE_HEADERS.has(key.toLowerCase()) || CON.revealed.has(entry.id)) return value;
    const space = value.indexOf(" ");
    // Keep the scheme ("Bearer", "Basic") so the header is still recognisable.
    return (space > 0 && space < 12 ? value.slice(0, space + 1) : "") + "••••••••";
  }

  function consoleKv(entry, rows) {
    if (!rows || !rows.length) return el("p", { class: "muted con-none" }, "None");
    return el(
      "div",
      { class: "con-kv" },
      ...rows.flatMap((h) => {
        const sensitive = SENSITIVE_HEADERS.has(h.key.toLowerCase());
        const value = el("span", { class: "con-val" + (sensitive ? " sensitive" : "") }, maskedValue(entry, h.key, h.value));
        if (sensitive) {
          value.title = CON.revealed.has(entry.id) ? "Click to hide" : "Click to show";
          value.addEventListener("click", () => {
            if (CON.revealed.has(entry.id)) CON.revealed.delete(entry.id);
            else CON.revealed.add(entry.id);
            renderConsole();
          });
        }
        return [el("span", { class: "con-key" }, h.key), value];
      }),
    );
  }

  function consoleBody(text) {
    if (!text) return el("p", { class: "muted con-none" }, "Empty");
    const shown = text.length > CONSOLE_BODY_PREVIEW ? text.slice(0, CONSOLE_BODY_PREVIEW) : text;
    return el(
      "div",
      {},
      el("pre", { class: "con-pre" }, shown),
      text.length > shown.length
        ? el("p", { class: "muted con-none" }, `Showing the first ${formatBytes(shown.length)} of ${formatBytes(text.length)}.`)
        : null,
    );
  }

  function consoleSection(title, ...content) {
    return el("div", { class: "con-section" }, el("div", { class: "con-title" }, title), ...content);
  }

  // Plain text of one entry, for the clipboard. Masked values stay masked unless shown.
  function consoleEntryText(e) {
    const lines = [`${e.method} ${e.url}`, `Time: ${e.at.toLocaleString("en-IN")}`];
    if (e.error) {
      lines.push(`Error (${e.error.kind}): ${e.error.message}`);
      if (e.error.hint) lines.push(`Hint: ${e.error.hint}`);
      for (const c of e.error.causes || []) lines.push(`  caused by: ${c}`);
    }
    const r = e.response;
    if (r) lines.push(`Status: ${r.status} ${r.statusText}`, `Duration: ${r.durationMs} ms`, `Size: ${formatBytes(r.sizeBytes)}`);
    const sent = (r && r.sent) || (e.error && e.error.sent);
    if (sent) {
      lines.push("", "Request headers:");
      for (const h of sent.headers) lines.push(`  ${h.key}: ${maskedValue(e, h.key, h.value)}`);
    }
    if (e.requestBody) lines.push("", "Request body:", e.requestBody);
    if (r) {
      lines.push("", "Response headers:");
      for (const h of r.headers) lines.push(`  ${h.key}: ${maskedValue(e, h.key, h.value)}`);
      lines.push("", "Response body:", r.body);
    }
    return lines.join("\n");
  }

  function consoleDetails(e) {
    const r = e.response;
    const err = e.error;
    const sent = (r && r.sent) || (err && err.sent);
    const redirects = (r && r.redirects) || (err && err.redirects) || [];
    const general = [
      { key: "Request", value: e.name || "—" },
      { key: "URL", value: sent ? sent.url : e.url },
    ];
    if (r && r.finalUrl && sent && r.finalUrl !== sent.url) general.push({ key: "Final URL", value: r.finalUrl });
    if (r) {
      general.push(
        { key: "Status", value: `${r.status} ${r.statusText}`.trim() },
        { key: "Duration", value: `${r.durationMs} ms` },
        { key: "Size", value: formatBytes(r.sizeBytes) },
      );
      if (r.httpVersion) general.push({ key: "HTTP version", value: r.httpVersion });
      if (r.remoteAddr) general.push({ key: "Server address", value: r.remoteAddr });
      if (r.tlsUnverified) general.push({ key: "Certificate", value: "Not checked (host exception on this computer)" });
    } else if (err && err.durationMs) {
      general.push({ key: "Failed after", value: `${err.durationMs} ms` });
    }

    const copy = el("button", { class: "btn-secondary btn-small", type: "button" }, "Copy");
    copy.addEventListener("click", () =>
      run(async () => {
        await copyText(consoleEntryText(e));
        toast("Log entry copied", "ok");
      }),
    );

    return el(
      "div",
      { class: "con-details" },
      err
        ? el(
            "div",
            { class: "con-error" },
            el("strong", {}, err.kind === "Cancelled" ? "Cancelled" : `${err.kind} error`),
            el("div", {}, err.message),
            err.hint ? el("div", { class: "con-hint" }, err.hint) : null,
            (err.causes || []).length > 1
              ? el("ol", { class: "con-causes" }, ...err.causes.map((c) => el("li", {}, c)))
              : null,
          )
        : null,
      consoleSection("General", consoleKv(e, general)),
      redirects.length
        ? consoleSection(
            "Redirects",
            consoleKv(e, redirects.map((x, i) => ({ key: `${i + 1}. ${x.status}`, value: `${x.from} → ${x.to}` }))),
          )
        : null,
      consoleSection("Request headers", sent ? consoleKv(e, sent.headers) : el("p", { class: "muted con-none" }, "Not sent")),
      e.requestBody ? consoleSection("Request body", consoleBody(e.requestBody)) : null,
      r ? consoleSection("Response headers", consoleKv(e, r.headers)) : null,
      r ? consoleSection("Response body", consoleBody(r.body)) : null,
      el("div", { class: "con-actions" }, copy),
    );
  }

  function consoleRow(e) {
    const open = CON.expanded.has(e.id);
    const r = e.response;
    const outcome = e.error
      ? el("span", { class: "status s-err" }, e.error.kind)
      : el("span", { class: `status ${statusClass(r.status)}` }, String(r.status));
    const head = el(
      "button",
      {
        class: "con-row" + (open ? " open" : "") + (entryFailed(e) ? " failed" : ""),
        type: "button",
        "aria-expanded": String(open),
        onclick: () => {
          if (CON.expanded.has(e.id)) CON.expanded.delete(e.id);
          else CON.expanded.add(e.id);
          renderConsole();
        },
      },
      icon("chevron", "chev" + (open ? " open" : "")),
      el("span", { class: "con-time" }, clockText(e.at)),
      el("span", { class: `method-tag m-${e.method}` }, e.method),
      el("span", { class: "con-url", title: e.url }, e.url),
      outcome,
      el("span", { class: "con-num" }, r ? `${r.durationMs} ms` : e.error && e.error.durationMs ? `${e.error.durationMs} ms` : ""),
      el("span", { class: "con-num" }, r ? formatBytes(r.sizeBytes) : ""),
    );
    return el("div", { class: "con-entry" }, head, open ? consoleDetails(e) : null);
  }

  function mcpActivityDetails(ev) {
    const detailText =
      ev.detail === undefined || ev.detail === null
        ? null
        : typeof ev.detail === "string"
          ? ev.detail
          : JSON.stringify(ev.detail, null, 2);
    const meta = [];
    if (ev.method) meta.push(el("span", {}, "method ", el("strong", {}, ev.method)));
    if (ev.target) meta.push(el("span", {}, "target ", el("strong", {}, ev.target)));
    if (ev.resource) {
      meta.push(
        el(
          "span",
          {},
          "resource ",
          el("strong", {}, ev.resource_id !== null ? `${ev.resource} #${ev.resource_id}` : ev.resource),
        ),
      );
    }
    if (ev.status !== undefined && ev.status !== null && ev.status !== "") {
      meta.push(el("span", {}, "status ", el("strong", {}, String(ev.status))));
    }
    if (ev.duration_ms !== undefined && ev.duration_ms !== null) {
      meta.push(el("span", {}, "duration ", el("strong", {}, `${ev.duration_ms} ms`)));
    }
    const copy = el(
      "button",
      {
        class: "btn-secondary btn-small",
        type: "button",
        onclick: () =>
          run(async () => {
            await copyText(detailText !== null ? detailText : JSON.stringify(ev, null, 2));
            toast("MCP event copied", "ok");
          }),
      },
      "Copy",
    );
    return el(
      "div",
      { class: "con-details" },
      meta.length ? el("div", { class: "mcp-act-meta" }, ...meta) : null,
      detailText !== null
        ? consoleSection("Detail", el("pre", { class: "con-pre" }, detailText))
        : el("p", { class: "muted con-none" }, "No additional detail."),
      el("div", { class: "con-actions" }, copy),
    );
  }

  function mcpActivityRow(ev) {
    const open = MCP.expanded.has(ev.id);
    const kind = ev.kind === "write" || ev.kind === "send" ? ev.kind : "read";
    const statusLabel =
      ev.status !== undefined && ev.status !== null && ev.status !== ""
        ? String(ev.status)
        : ev.ok
          ? "ok"
          : "err";
    const statusCls =
      !ev.ok
        ? "s-err"
        : typeof ev.status === "number"
          ? statusClass(ev.status)
          : "s-ok";
    const headline = ev.summary || ev.target || ev.resource || "MCP event";
    const shownFields = ev.fields.slice(0, 4);
    const moreFields = ev.fields.length - shownFields.length;

    const head = el(
      "button",
      {
        class: "con-row mcp-act-row" + (open ? " open" : "") + (!ev.ok ? " failed" : ""),
        type: "button",
        "aria-expanded": String(open),
        onclick: () => {
          if (MCP.expanded.has(ev.id)) MCP.expanded.delete(ev.id);
          else MCP.expanded.add(ev.id);
          renderConsole();
        },
      },
      icon("chevron", "chev" + (open ? " open" : "")),
      el("span", { class: "con-time" }, clockText(mcpEventDate(ev.ts))),
      el("span", { class: `mcp-kind k-${kind}` }, kind.toUpperCase()),
      el(
        "span",
        { class: "mcp-act-main", title: [ev.method, ev.target, ev.summary].filter(Boolean).join(" ") },
        ev.method ? el("span", { class: "mcp-act-method" }, ev.method) : null,
        el("span", { class: "mcp-act-summary" }, headline),
        shownFields.length
          ? el(
              "span",
              { class: "mcp-act-fields", title: ev.fields.join(", ") },
              ...shownFields.map((f) => el("span", { class: "mcp-field-chip" }, f)),
              moreFields > 0 ? el("span", { class: "mcp-field-chip" }, `+${moreFields}`) : null,
            )
          : null,
      ),
      el("span", { class: `status ${statusCls}` }, statusLabel),
      el("span", { class: "con-num" }, ev.duration_ms !== undefined && ev.duration_ms !== null ? `${ev.duration_ms} ms` : ""),
    );
    return el("div", { class: "con-entry" }, head, open ? mcpActivityDetails(ev) : null);
  }

  function renderConsole() {
    const panel = $("console-panel");
    const btn = $("console-btn");
    const badge = $("console-badge");
    btn.classList.toggle("on", CON.open && CON.view === "network");
    btn.setAttribute("aria-pressed", String(CON.open && CON.view === "network"));
    badge.textContent = CON.unseen > 99 ? "99+" : String(CON.unseen);
    badge.classList.toggle("hidden", !CON.unseen);
    panel.classList.toggle("hidden", !CON.open);
    if (!CON.open) {
      panel.replaceChildren();
      renderMcpPill();
      return;
    }
    panel.style.setProperty("--console-h", `${CON.height}px`);

    const list = panel.querySelector(".con-list");
    const keepScroll = list ? list.scrollTop : null;
    const atBottom = list ? list.scrollTop + list.clientHeight >= list.scrollHeight - 4 : true;

    const handle = el("div", { class: "con-resize", title: "Drag to resize", "aria-hidden": "true" });
    handle.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      const startY = ev.clientY;
      const startH = CON.height;
      const move = (m) => {
        CON.height = Math.min(Math.max(startH + (startY - m.clientY), 120), window.innerHeight - 200);
        panel.style.setProperty("--console-h", `${CON.height}px`);
      };
      const up = () => {
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
        localStorage.setItem("dk.console.height", String(Math.round(CON.height)));
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    });

    const tabs = el(
      "div",
      { class: "con-tabs", role: "tablist", "aria-label": "Console view" },
      el(
        "button",
        {
          class: "con-tab" + (CON.view === "network" ? " active" : ""),
          type: "button",
          role: "tab",
          "aria-selected": String(CON.view === "network"),
          onclick: () => {
            CON.view = "network";
            CON.unseen = 0;
            renderMcpPill();
            renderConsole();
          },
        },
        "Network",
        CON.unseen > 0 ? el("span", { class: "con-tab-badge err" }, CON.unseen > 99 ? "99+" : String(CON.unseen)) : null,
      ),
      el(
        "button",
        {
          class: "con-tab" + (CON.view === "mcp" ? " active" : ""),
          type: "button",
          role: "tab",
          "aria-selected": String(CON.view === "mcp"),
          onclick: () => {
            CON.view = "mcp";
            renderMcpPill();
            renderConsole();
          },
        },
        "MCP Activity",
        MCP.events.length > 0 ? el("span", { class: "con-tab-badge" }, MCP.events.length > 99 ? "99+" : String(MCP.events.length)) : null,
      ),
    );

    if (CON.view === "mcp") {
      const newList = el(
        "div",
        { class: "con-list" },
        ...(MCP.events.length
          ? MCP.events.map(mcpActivityRow)
          : [el("p", { class: "muted con-empty" }, "Live MCP tool reads, writes, and sends appear here.")]),
      );
      panel.replaceChildren(
        handle,
        el(
          "div",
          { class: "con-head" },
          tabs,
          el("span", { class: "muted con-count" }, `${MCP.events.length} event${MCP.events.length === 1 ? "" : "s"}`),
          el("span", { class: "grow" }),
          el("button", { class: "btn-secondary btn-small", type: "button", disabled: !MCP.events.length, onclick: clearMcpActivity }, "Clear"),
          el("button", { class: "btn-secondary btn-small", type: "button", onclick: openMcpDialog }, "Settings…"),
          el("button", { class: "icon-btn", type: "button", title: `Close (${fmtShortcut("Ctrl+Alt+C")})`, "aria-label": "Close console", onclick: () => toggleConsole(false) }, "×"),
        ),
        newList,
      );
      newList.scrollTop = atBottom ? newList.scrollHeight : keepScroll || 0;
      renderMcpPill();
      return;
    }

    const q = CON.filter.trim().toLowerCase();
    const rows = CON.entries.filter(
      (e) =>
        (!CON.errorsOnly || entryFailed(e)) &&
        (!q || `${e.method} ${e.url} ${e.name || ""} ${e.error ? e.error.message : ""}`.toLowerCase().includes(q)),
    );

    const filter = el("input", {
      class: "kv-input con-filter",
      type: "search",
      placeholder: "Filter by URL, method or error",
      value: CON.filter,
      spellcheck: false,
      oninput: (ev) => {
        CON.filter = ev.target.value;
        const pos = ev.target.selectionStart;
        renderConsole();
        const again = $("console-panel").querySelector(".con-filter");
        again.focus();
        again.setSelectionRange(pos, pos);
      },
    });
    const errorsOnly = el(
      "label",
      { class: "con-toggle" },
      el("input", {
        type: "checkbox",
        checked: CON.errorsOnly,
        onchange: (ev) => {
          CON.errorsOnly = ev.target.checked;
          renderConsole();
        },
      }),
      "Errors only",
    );

    const newList = el(
      "div",
      { class: "con-list" },
      ...(rows.length
        ? rows.map(consoleRow)
        : [el("p", { class: "muted con-empty" }, CON.entries.length ? "No entry matches." : "Requests you send from this window appear here.")]),
    );
    panel.replaceChildren(
      handle,
      el(
        "div",
        { class: "con-head" },
        tabs,
        filter,
        errorsOnly,
        el("span", { class: "muted con-count" }, `${CON.entries.length} request${CON.entries.length === 1 ? "" : "s"}`),
        el("span", { class: "grow" }),
        el("button", { class: "btn-secondary btn-small", type: "button", disabled: !CON.entries.length, onclick: clearConsole }, "Clear"),
        el("button", { class: "icon-btn", type: "button", title: `Close (${fmtShortcut("Ctrl+Alt+C")})`, "aria-label": "Close console", onclick: () => toggleConsole(false) }, "×"),
      ),
      newList,
    );
    newList.scrollTop = atBottom ? newList.scrollHeight : keepScroll || 0;
    renderMcpPill();
  }



  // ---------- Helpers ----------

  function statusClass(status) {
    if (status >= 500) return "s-err";
    if (status >= 400) return "s-warn";
    if (status >= 300) return "s-info";
    return "s-ok";
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }


  // ---------- Titlebar and account menu ----------

  // ---------- Hide or show the left sidebar (Ctrl+B), kept on this computer ----------

  function applySidebar() {
    const hidden = localStorage.getItem("dk.sidebar.hidden") === "1";
    $("app-view").classList.toggle("sidebar-hidden", hidden);
    const btn = $("sidebar-btn");
    btn.setAttribute("aria-pressed", String(!hidden));
    btn.title = hidden ? `Show sidebar (${fmtShortcut("Ctrl+B")})` : `Hide sidebar (${fmtShortcut("Ctrl+B")})`;
    btn.setAttribute("aria-label", btn.title);
    btn.replaceChildren(icon("sidebar"));
  }

  function toggleSidebar() {
    const hidden = localStorage.getItem("dk.sidebar.hidden") === "1";
    localStorage.setItem("dk.sidebar.hidden", hidden ? "0" : "1");
    closePopover();
    applySidebar();
  }

  // ---------- Resizable panes ----------
  //
  // The sidebar, the code snippet and the body/response split can be dragged a little either way
  // (limits below). Sizes are kept on this computer; double-click a handle to reset it.

  const PANES = {
    sidebar: { handle: "sidebar-resize", box: "app-view", prop: "--sidebar-w", min: 200, max: 420, unit: "px" },
    snippet: { handle: "snippet-resize", box: "work-area", prop: "--snip-w", min: 300, max: 640, unit: "px" },
    split: { handle: "split-resize", box: "work-main", prop: "--req-h", min: 25, max: 70, unit: "%" },
  };

  function paneLimit(name) {
    const p = PANES[name];
    let max = p.max;
    // Always leave room for the request area.
    if (name === "sidebar") max = Math.min(max, Math.max(p.min, window.innerWidth * 0.35));
    if (name === "snippet") max = Math.min(max, Math.max(p.min, $("work-area").clientWidth - 380));
    return [p.min, max];
  }

  function setPane(name, value, save = true) {
    const p = PANES[name];
    const box = $(p.box);
    if (value === null) {
      box.style.removeProperty(p.prop);
      localStorage.removeItem(`dk.pane.${name}`);
      return;
    }
    const [min, max] = paneLimit(name);
    const v = Math.round(Math.min(Math.max(value, min), max) * 10) / 10;
    box.style.setProperty(p.prop, `${v}${p.unit}`);
    if (save) localStorage.setItem(`dk.pane.${name}`, String(v));
  }

  function initPanes() {
    for (const name of Object.keys(PANES)) {
      const p = PANES[name];
      const saved = Number(localStorage.getItem(`dk.pane.${name}`));
      if (saved) $(p.box).style.setProperty(p.prop, `${Math.min(Math.max(saved, p.min), p.max)}${p.unit}`);
      const handle = $(p.handle);
      handle.addEventListener("dblclick", () => setPane(name, null));
      handle.addEventListener("mousedown", (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        const box = $(p.box);
        const startX = ev.clientX;
        const startW = name === "sidebar" ? $("sidebar").getBoundingClientRect().width : $("snippet-panel").getBoundingClientRect().width;
        const axis = name === "split" ? "y" : "x";
        document.body.classList.add("resizing", `resizing-${axis}`);
        handle.classList.add("dragging");
        const move = (m) => {
          if (name === "sidebar") setPane(name, startW + (m.clientX - startX), false);
          else if (name === "snippet") setPane(name, startW - (m.clientX - startX), false);
          else {
            const rect = box.getBoundingClientRect();
            setPane(name, ((m.clientY - rect.top - 6) / rect.height) * 100, false);
          }
        };
        const up = () => {
          document.removeEventListener("mousemove", move);
          document.removeEventListener("mouseup", up);
          document.body.classList.remove("resizing", `resizing-${axis}`);
          handle.classList.remove("dragging");
          const value = parseFloat(box.style.getPropertyValue(p.prop));
          if (value) localStorage.setItem(`dk.pane.${name}`, String(value));
        };
        document.addEventListener("mousemove", move);
        document.addEventListener("mouseup", up);
      });
    }
  }

  // Theme preference: "light", "dark" or "system" (follows Windows). Kept on this machine.
  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

  function themePref() {
    const value = localStorage.getItem("dk.theme");
    return ["light", "dark", "system"].includes(value) ? value : "system";
  }

  // Colour palettes, one chosen for light mode and one for dark mode (Warm paper first = default). Colours live in styles.css;
  // these swatches only preview them: [background, sidebar, text, accent].
  const PALETTES = {
    light: [
      { id: "paper", name: "Warm paper", sw: ["#fbf8f1", "#f3eee2", "#3b3426", "#b0601a"] },
      { id: "default", name: "Default", sw: ["#ffffff", "#f7f6f3", "#37352f", "#2383e2"] },
    ],
    dark: [
      { id: "paper", name: "Warm paper", sw: ["#1f1b16", "#26211b", "#e9e1d2", "#e0904a"] },
      { id: "black", name: "Pure black", sw: ["#000000", "#0a0a0a", "#e6e6e6", "#2e8ae6"] },
    ],
  };

  function paletteFor(mode) {
    const id = localStorage.getItem(`dk.palette.${mode}`);
    // The first palette of each mode (Warm paper) is the default; removed palettes fall back to it.
    return PALETTES[mode].some((p) => p.id === id) ? id : PALETTES[mode][0].id;
  }

  const paint = (node, styles) => {
    Object.assign(node.style, styles);
    return node;
  };

  function openThemePicker() {
    openSettings("appearance");
  }

  function applyTheme() {
    const pref = themePref();
    const dark = pref === "dark" || (pref === "system" && darkQuery.matches);
    const mode = dark ? "dark" : "light";
    document.documentElement.dataset.theme = mode;
    const palette = paletteFor(mode);
    if (palette === "default") delete document.documentElement.dataset.palette;
    else document.documentElement.dataset.palette = palette;
    const button = $("theme-btn");
    if (button) {
      button.replaceChildren(icon(dark ? "sun" : "moon"));
      button.title = dark ? "Switch to light mode" : "Switch to dark mode";
    }
    if (SETTINGS_MODAL && SETTINGS_MODAL.section === "appearance") {
      renderSettingsContent();
    }
  }

  function setTheme(pref) {
    localStorage.setItem("dk.theme", pref);
    applyTheme();
  }

  function toggleTheme() {
    setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
  }

  // ---------- Central Settings modal ----------

  const SETTINGS_SECTIONS = [
    { id: "appearance", label: "Appearance", icon: "palette" },
    { id: "servers", label: "Servers", icon: "server" },
    { id: "mcp", label: "MCP server", icon: "plug" },
    { id: "tls", label: "Certificates", icon: "shield" },
    { id: "updates", label: "Updates", icon: "download" },
    { id: "about", label: "About", icon: "info" },
  ];
  const DEFAULT_RELEASES_URL = "https://github.com/aria-dev/dakiya/releases/latest";
  const GITHUB_REPO_URL = "https://github.com/aria-dev/dakiya";
  let SETTINGS_MODAL = null;

  function formatVersion(v) {
    const s = String(v || "").trim();
    if (!s) return "";
    return s.startsWith("v") ? s : `v${s}`;
  }

  function formatCheckedTime(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  async function openExternalUrl(url) {
    try {
      await invoke("open_external_url", { url });
    } catch (err) {
      toast(errText(err), "error");
    }
  }

  function makeBrandMark(cls = "workspace-icon big brand-mark") {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 512 512");
    svg.setAttribute("width", "100%");
    svg.setAttribute("height", "100%");
    const rect = document.createElementNS(NS, "rect");
    rect.setAttribute("width", "512");
    rect.setAttribute("height", "512");
    rect.setAttribute("rx", "112");
    rect.setAttribute("fill", "#241e19");
    svg.append(rect);
    const polys = [
      ["96,232 412,118 196,276", "#f0a854"],
      ["254,318 412,118 314,398", "#c96b20"],
      ["196,276 412,118 226,296 206,372", "#f7efe3"],
      ["226,296 412,118 254,318", "#8a4212"],
      ["206,372 226,296 254,318", "#5c2a09"],
    ];
    for (const [points, fill] of polys) {
      const p = document.createElementNS(NS, "polygon");
      p.setAttribute("points", points);
      p.setAttribute("fill", fill);
      svg.append(p);
    }
    return el("div", { class: cls, "aria-hidden": "true" }, svg);
  }

  function settingsPaneHead(title, desc) {
    return el(
      "div",
      { class: "settings-pane-head" },
      el("h2", {}, title),
      desc ? el("p", { class: "muted" }, desc) : null,
    );
  }

  function makeSettingsToggle({ title, desc, checked, disabled, onChange }) {
    const input = el("input", {
      class: "mcp-switch",
      type: "checkbox",
      checked: !!checked,
      disabled: !!disabled,
      onchange: () => onChange(input.checked),
    });
    return el(
      "label",
      { class: "mcp-toggle" + (disabled ? " disabled" : "") },
      el(
        "span",
        { class: "mcp-toggle-text" },
        el("span", { class: "mcp-toggle-title" }, title),
        desc ? el("span", { class: "mcp-toggle-desc" }, desc) : null,
      ),
      input,
    );
  }

  function closeSettingsModal() {
    if (SETTINGS_MODAL && SETTINGS_MODAL.dlg) {
      const dlg = SETTINGS_MODAL.dlg;
      SETTINGS_MODAL = null;
      dlg.close();
    } else {
      SETTINGS_MODAL = null;
    }
  }

  function openSettings(section = "appearance") {
    closePopover();
    const valid = SETTINGS_SECTIONS.some((s) => s.id === section) ? section : "appearance";
    if (SETTINGS_MODAL) {
      if (SETTINGS_MODAL.section !== valid) {
        SETTINGS_MODAL.section = valid;
        SETTINGS_MODAL.content.scrollTop = 0;
        renderSettingsNav();
        renderSettingsContent();
        activateSettingsSection(valid);
      } else {
        activateSettingsSection(valid);
      }
      return SETTINGS_MODAL.dlg;
    }

    const nav = el("nav", { class: "settings-nav", "aria-label": "Settings categories" });
    const content = el("div", { class: "settings-content" });
    let dlg = null;
    const closeBtn = el(
      "button",
      {
        class: "icon-btn settings-close-btn",
        type: "button",
        title: "Close",
        "aria-label": "Close settings",
        onclick: () => dlg && dlg.close(),
      },
      "×",
    );
    const shell = el("div", { class: "dialog-body settings-shell" }, nav, content, closeBtn);
    dlg = showDialog("Settings", shell, () => {
      SETTINGS_MODAL = null;
    });
    dlg.node.classList.add("settings-modal");

    SETTINGS_MODAL = {
      dlg,
      nav,
      content,
      section: valid,
      mcp: createMcpSettingsState(),
    };

    renderSettingsNav();
    renderSettingsContent();
    activateSettingsSection(valid);
    return dlg;
  }

  function activateSettingsSection(section) {
    if (!SETTINGS_MODAL) return;
    if (section === "servers") {
      run(() => loadServers({ render: true }));
    } else if (section === "mcp") {
      run(() => loadMcpSettings(SETTINGS_MODAL.mcp));
    } else if (section === "updates") {
      run(loadUpdaterStatus);
    } else if (section === "about") {
      if (!SRV.data) run(() => loadServers({ render: true }));
      if (!UPD.status) run(loadUpdaterStatus);
    }
  }

  function renderSettingsNav() {
    if (!SETTINGS_MODAL) return;
    const active = SETTINGS_MODAL.section;
    SETTINGS_MODAL.nav.replaceChildren(
      el("div", { class: "settings-nav-title" }, "Settings"),
      ...SETTINGS_SECTIONS.map((s) =>
        el(
          "button",
          {
            class: "settings-nav-item" + (s.id === active ? " active" : ""),
            type: "button",
            "aria-current": s.id === active ? "page" : null,
            onclick: () => {
              if (!SETTINGS_MODAL || SETTINGS_MODAL.section === s.id) return;
              SETTINGS_MODAL.section = s.id;
              SETTINGS_MODAL.content.scrollTop = 0;
              renderSettingsNav();
              renderSettingsContent();
              activateSettingsSection(s.id);
            },
          },
          icon(s.icon),
          el("span", {}, s.label),
        ),
      ),
    );
  }

  function renderSettingsContent() {
    if (!SETTINGS_MODAL) return;
    const container = SETTINGS_MODAL.content;
    const scrollTop = container.scrollTop;
    const section = SETTINGS_MODAL.section;
    if (section === "appearance") renderAppearancePane(container);
    else if (section === "servers") renderServersView(container, { inModal: true });
    else if (section === "mcp") renderMcpPane(container, SETTINGS_MODAL.mcp);
    else if (section === "tls") renderTlsPane(container);
    else if (section === "updates") renderUpdatesPane(container);
    else if (section === "about") renderAboutPane(container);
    container.scrollTop = scrollTop;
  }

  function renderAppearancePane(container) {
    const pref = themePref();
    const current = document.documentElement.dataset.theme;
    const modeOptions = [
      { id: "light", label: "Light" },
      { id: "dark", label: "Dark" },
      { id: "system", label: "System" },
    ];
    const paletteGroup = (mode, title) =>
      el(
        "section",
        { class: "theme-group" },
        el("h3", {}, title),
        el(
          "div",
          { class: "theme-grid" },
          PALETTES[mode].map((p) => {
            const on = paletteFor(mode) === p.id;
            return el(
              "button",
              {
                class: "theme-card" + (on ? " on" : ""),
                type: "button",
                "aria-pressed": String(on),
                onclick: () => {
                  localStorage.setItem(`dk.palette.${mode}`, p.id);
                  if (current !== mode) setTheme(mode);
                  else applyTheme();
                },
              },
              paint(
                el(
                  "span",
                  { class: "theme-swatch" },
                  paint(el("span"), { background: p.sw[1] }),
                  el(
                    "span",
                    {},
                    paint(el("i"), { background: p.sw[2], width: "80%" }),
                    paint(el("i"), { background: p.sw[2], opacity: "0.45", width: "60%" }),
                    paint(el("i"), { background: p.sw[3], width: "40%" }),
                  ),
                ),
                { background: p.sw[0] },
              ),
              el("span", { class: "theme-name" }, on ? "✓ " : "", p.name),
            );
          }),
        ),
      );

    container.replaceChildren(
      settingsPaneHead("Appearance", "Choose your theme mode and colour palette. Saved on this computer."),
      el(
        "div",
        { class: "settings-section" },
        el("h3", {}, "Theme mode"),
        el(
          "div",
          { class: "settings-mode-row", role: "group", "aria-label": "Theme mode" },
          modeOptions.map((m) =>
            el(
              "button",
              {
                class: "settings-mode-btn" + (pref === m.id ? " active" : ""),
                type: "button",
                "aria-pressed": String(pref === m.id),
                onclick: () => setTheme(m.id),
              },
              m.label,
            ),
          ),
        ),
        el("p", { class: "muted" }, "System follows your operating system appearance automatically."),
      ),
      el(
        "div",
        { class: "settings-section" },
        el("h3", {}, "Colour themes"),
        paletteGroup("light", "Light mode"),
        paletteGroup("dark", "Dark mode"),
        el("p", { class: "muted" }, "The sun and moon button in the titlebar switches between your light and dark choice."),
      ),
    );
  }

  function renderTlsPane(container) {
    const hosts = tlsIgnoredHosts();
    container.replaceChildren(
      settingsPaneHead(
        "Certificates",
        "Certificate errors are ignored for these hosts on this computer. Add an exception from a request's TLS error.",
      ),
      el(
        "div",
        { class: "settings-section" },
        hosts.length
          ? el(
              "div",
              { class: "share-list" },
              hosts.map((h) =>
                el(
                  "div",
                  { class: "share-row" },
                  el("span", { class: "grow-text mono" }, h),
                  el(
                    "button",
                    {
                      class: "btn-danger-quiet btn-small",
                      type: "button",
                      onclick: () => {
                        setTlsIgnoredHosts(tlsIgnoredHosts().filter((x) => x !== h));
                        renderSettingsContent();
                      },
                    },
                    "Remove",
                  ),
                ),
              ),
            )
          : el("p", { class: "muted" }, "None. Every certificate is checked."),
      ),
    );
  }

  function renderUpdatesPane(container) {
    const st = UPD.status;
    const rawVer = (st && st.currentVersion) || appVersion || "";
    const verLabel = formatVersion(rawVer) || "Unknown";

    let badge = null;
    if (st) {
      if (st.debugBuild) badge = el("span", { class: "server-badge warn" }, "Dev build");
      else if (st.configured) badge = el("span", { class: "server-badge ok" }, "Auto-update ready");
      else badge = el("span", { class: "server-badge" }, "Manual only");
    }

    let statusText = "Ready to check for updates.";
    let statusClass = "settings-update-status";
    if (UPD.phase === "checking") {
      statusText = "Checking for updates…";
    } else if (UPD.phase === "up_to_date") {
      statusText = "You're up to date.";
      statusClass += " ok";
    } else if (UPD.phase === "available" && UPD.info) {
      statusText = `Dakiya ${UPD.info.version} is available!`;
      statusClass += " avail";
    } else if (UPD.phase === "installing") {
      statusText = "Downloading and installing update…";
    } else if (UPD.phase === "error") {
      statusText = UPD.error || "Could not check for updates.";
      statusClass += " err";
    } else if (st && st.debugBuild) {
      statusText = "Development builds do not auto-update.";
    } else if (st && !st.configured) {
      statusText = "In-app auto-update is not configured for this build. Download releases manually from GitHub.";
    }

    const checkedLabel = UPD.checkedAt ? `Last checked at ${formatCheckedTime(UPD.checkedAt)}` : "";
    const busy = UPD.phase === "checking" || UPD.phase === "installing";
    const releasesUrl = (st && st.releasesUrl) || DEFAULT_RELEASES_URL;

    container.replaceChildren(
      settingsPaneHead("Updates", "Keep Dakiya up to date with signed releases or download the latest installer manually."),
      el(
        "div",
        { class: "settings-update-card" },
        el(
          "div",
          { class: "settings-update-top" },
          el(
            "div",
            { class: "settings-update-version" },
            el("span", { class: "settings-update-name" }, "Dakiya ", el("span", { class: "mono" }, verLabel)),
            badge,
          ),
          checkedLabel ? el("span", { class: "settings-update-checked" }, checkedLabel) : null,
        ),
        el("div", { class: statusClass, role: "status", "aria-live": "polite" }, statusText),
        UPD.phase === "available" && UPD.info && UPD.info.notes
          ? el("pre", { class: "settings-notes" }, UPD.info.notes)
          : null,
        el(
          "div",
          { class: "settings-update-actions" },
          UPD.phase === "available" && UPD.info
            ? el(
                "button",
                {
                  class: "btn-primary",
                  type: "button",
                  disabled: busy,
                  onclick: () => run(installUpdate),
                },
                "Update and restart",
              )
            : null,
          el(
            "button",
            {
              class: UPD.phase === "available" && UPD.info ? "btn-secondary" : "btn-primary",
              type: "button",
              disabled: busy,
              onclick: () => run(() => checkForUpdates(true)),
            },
            UPD.phase === "checking" ? "Checking…" : "Check for updates",
          ),
          el(
            "button",
            {
              class: "btn-secondary",
              type: "button",
              onclick: () => run(() => openExternalUrl(releasesUrl)),
            },
            "Download latest release…",
          ),
        ),
      ),
      el(
        "div",
        { class: "settings-section" },
        makeSettingsToggle({
          title: "Automatically check for updates on startup",
          desc: "Checks quietly in the background when you open Dakiya.",
          checked: isAutoUpdateCheckEnabled(),
          disabled: false,
          onChange: (on) => {
            setAutoUpdateCheckEnabled(on);
          },
        }),
      ),
    );
  }

  function renderAboutPane(container) {
    const rawVer = (UPD.status && UPD.status.currentVersion) || appVersion || "";
    const verLabel = formatVersion(rawVer) || "—";
    const modeLabel = !S.me ? "Signed out" : isLocal() ? "Local" : "Team";
    const active = SRV.data && SRV.data.active;
    const serverName = active ? serverLabelOf(active) : "Built-in default";
    const serverUrl = active && active.api_url ? active.api_url : "";

    const metaRow = (label, valueNode) =>
      el(
        "div",
        { class: "settings-about-row" },
        el("span", { class: "settings-about-label" }, label),
        el("div", { class: "settings-about-val" }, valueNode),
      );

    container.replaceChildren(
      settingsPaneHead("About", "API client for individuals and teams."),
      el(
        "div",
        { class: "settings-about-head" },
        makeBrandMark("workspace-icon big brand-mark"),
        el(
          "div",
          { class: "settings-about-title" },
          el("strong", {}, "Dakiya"),
          el("span", { class: "muted mono" }, verLabel),
        ),
      ),
      el(
        "div",
        { class: "settings-about-meta" },
        metaRow("Mode", modeLabel),
        metaRow(
          "Active server",
          el(
            "div",
            { class: "settings-about-server" },
            el("span", {}, serverName),
            serverUrl ? el("span", { class: "muted mono" }, serverUrl) : null,
          ),
        ),
        metaRow(
          "Local data",
          "Stored in your OS application data directory (servers, preferences, local workspaces, and cached session).",
        ),
        metaRow("License", "MIT License"),
      ),
      el(
        "div",
        { class: "settings-update-actions" },
        el(
          "button",
          {
            class: "btn-secondary",
            type: "button",
            onclick: () => run(() => openExternalUrl(GITHUB_REPO_URL)),
          },
          "View on GitHub",
        ),
      ),
    );
  }

  // ---------- MCP settings renderer ----------

  function createMcpSettingsState() {
    return {
      status: null,
      loading: true,
      busy: false,
      error: null,
      portDraft: "47891",
      showToken: false,
    };
  }

  const mcpUrlOf = (st) => (st && st.url) || `http://127.0.0.1:${(st && st.port) || 47891}/mcp`;

  const buildMcpSnippet = (st, masked) => {
    const token = (st && st.token) || "";
    const tokenVal = token ? (masked ? "••••••••••••" : token) : "<YOUR_TOKEN>";
    return JSON.stringify(
      {
        mcpServers: {
          dakiya: {
            url: mcpUrlOf(st),
            headers: {
              Authorization: `Bearer ${tokenVal}`,
            },
          },
        },
      },
      null,
      2,
    );
  };

  function redrawMcpIfOpen(state) {
    if (SETTINGS_MODAL && SETTINGS_MODAL.section === "mcp" && SETTINGS_MODAL.mcp === state) {
      renderSettingsContent();
    }
  }

  async function loadMcpSettings(state) {
    state.loading = true;
    state.error = null;
    redrawMcpIfOpen(state);
    try {
      const next = await invoke("mcp_status");
      state.status = next;
      applyMcpStatus(next);
      state.portDraft = String(next.port || 47891);
      state.error = next.error || null;
    } catch (err) {
      state.status = null;
      state.error = errText(err);
    } finally {
      state.loading = false;
      redrawMcpIfOpen(state);
    }
  }

  function renderMcpPane(container, state) {
    const parsedPort = () => {
      const raw = String(state.portDraft || "").trim();
      if (!/^\d+$/.test(raw)) return null;
      const n = Number(raw);
      return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : null;
    };

    const copyWithToast = async (text, label) => {
      await copyText(text);
      toast(`${label} copied`, "ok");
    };

    const saveConfig = async (overrides = {}) => {
      if (!state.status || state.busy) return;
      const st = state.status;
      const portFromInput = parsedPort();
      const port = overrides.port !== undefined ? overrides.port : st.port ?? 47891;
      if (overrides.port !== undefined && portFromInput === null) {
        state.error = "Port must be a number between 1024 and 65535.";
        redrawMcpIfOpen(state);
        return;
      }
      state.busy = true;
      state.error = null;
      redrawMcpIfOpen(state);
      try {
        const next = await invoke("mcp_update_config", {
          enabled: overrides.enabled !== undefined ? overrides.enabled : !!st.enabled,
          port,
          allowWrite: overrides.allowWrite !== undefined ? overrides.allowWrite : !!st.allow_write,
          allowSend: overrides.allowSend !== undefined ? overrides.allowSend : !!st.allow_send,
        });
        state.status = next;
        applyMcpStatus(next);
        state.portDraft = String(next.port || port);
        state.error = next.error || null;
      } catch (err) {
        state.error = errText(err);
      } finally {
        state.busy = false;
        redrawMcpIfOpen(state);
      }
    };

    const rotateToken = async () => {
      if (!state.status || state.busy) return;
      const ok = await confirmAction(
        "Rotate the MCP bearer token? Connected AI clients will stop working until updated with the new token.",
        "Rotate token",
      );
      if (!ok) return;
      state.busy = true;
      state.error = null;
      redrawMcpIfOpen(state);
      try {
        const next = await invoke("mcp_rotate_token");
        state.status = next;
        applyMcpStatus(next);
        state.portDraft = String(next.port || state.portDraft);
        state.error = next.error || null;
        toast("Token rotated", "ok");
      } catch (err) {
        state.error = errText(err);
      } finally {
        state.busy = false;
        redrawMcpIfOpen(state);
      }
    };

    const head = settingsPaneHead(
      "MCP server",
      "Expose Dakiya over localhost (127.0.0.1) so AI clients can inspect, edit, or run requests.",
    );

    if (state.loading) {
      container.replaceChildren(head, el("p", { class: "muted" }, "Loading MCP server status…"));
      return;
    }

    const st = state.status;
    const running = !!(st && st.running);
    const url = mcpUrlOf(st);
    const token = (st && st.token) || "";
    const hasToken = !!token;
    const portValid = parsedPort();
    const portDirty = !!st && String(st.port) !== String(state.portDraft).trim();
    const errorMsg = state.error || (st && st.error) || null;
    const disabled = state.busy || !st;

    const portInput = el("input", {
      class: "kv-input mcp-port-input" + (portValid === null ? " invalid" : ""),
      type: "number",
      min: "1024",
      max: "65535",
      step: "1",
      value: state.portDraft,
      disabled,
      "aria-label": "MCP server port",
      oninput: (e) => {
        state.portDraft = e.target.value;
        const valid = parsedPort();
        portInput.classList.toggle("invalid", valid === null);
        savePortBtn.disabled = disabled || valid === null || String(st.port) === String(state.portDraft).trim();
      },
      onkeydown: (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          const valid = parsedPort();
          if (valid !== null && !disabled) run(() => saveConfig({ port: valid }));
        }
      },
    });
    const savePortBtn = el(
      "button",
      {
        class: "btn-secondary btn-small",
        type: "button",
        disabled: disabled || portValid === null || !portDirty,
        onclick: () => run(() => saveConfig({ port: parsedPort() })),
      },
      "Save",
    );

    const tokenInput = el("input", {
      class: "kv-input mcp-token-input",
      type: state.showToken ? "text" : "password",
      readonly: true,
      value: token,
      placeholder: hasToken ? "" : "Generated when server is enabled",
      "aria-label": "Bearer token",
    });

    container.replaceChildren(
      head,
      el(
        "div",
        { class: "mcp-body" },
        el(
          "div",
          { class: "mcp-status-card" },
          el(
            "span",
            { class: `mcp-pill ${running ? "on" : "off"}` },
            el("span", { class: "mcp-dot", "aria-hidden": "true" }),
            running ? "Running" : "Stopped",
          ),
          el("span", { class: "mcp-url", title: url }, url),
          el(
            "button",
            {
              class: "btn-secondary btn-small",
              type: "button",
              onclick: () => run(() => copyWithToast(url, "Endpoint URL")),
            },
            "Copy",
          ),
        ),
        errorMsg ? el("div", { class: "mcp-error", role: "alert" }, errorMsg) : null,
        st
          ? el(
              "div",
              { class: "mcp-section" },
              makeSettingsToggle({
                title: "Enable local MCP server",
                desc: "Serves Streamable HTTP on 127.0.0.1 only for local AI clients.",
                checked: !!st.enabled,
                disabled,
                onChange: (enabled) => run(() => saveConfig({ enabled })),
              }),
              el(
                "div",
                { class: "mcp-port-row" },
                el("span", { class: "field-label" }, "Port"),
                portInput,
                savePortBtn,
                el("span", { class: "mcp-hint" }, "1024–65535"),
              ),
            )
          : null,
        st
          ? el(
              "div",
              { class: "mcp-section" },
              el("div", { class: "mcp-section-head" }, el("h3", {}, "Bearer token")),
              el(
                "div",
                { class: "mcp-token-row" },
                tokenInput,
                el(
                  "button",
                  {
                    class: "btn-secondary btn-small",
                    type: "button",
                    disabled: !hasToken,
                    onclick: () => {
                      state.showToken = !state.showToken;
                      redrawMcpIfOpen(state);
                    },
                  },
                  state.showToken ? "Hide" : "Show",
                ),
                el(
                  "button",
                  {
                    class: "btn-secondary btn-small",
                    type: "button",
                    disabled: !hasToken,
                    onclick: () => run(() => copyWithToast(token, "Bearer token")),
                  },
                  "Copy",
                ),
                el(
                  "button",
                  {
                    class: "btn-secondary btn-small",
                    type: "button",
                    disabled,
                    onclick: () => run(rotateToken),
                  },
                  "Rotate token",
                ),
              ),
            )
          : null,
        st
          ? el(
              "div",
              { class: "mcp-section" },
              el("div", { class: "mcp-section-head" }, el("h3", {}, "Permissions")),
              makeSettingsToggle({
                title: "Allow creating, editing, and deleting items",
                desc: "Lets MCP clients modify collections, folders, requests, and environments.",
                checked: !!st.allow_write,
                disabled,
                onChange: (allowWrite) => run(() => saveConfig({ allowWrite })),
              }),
              makeSettingsToggle({
                title: "Allow sending live HTTP requests",
                desc: "Lets MCP clients execute requests from your workspaces.",
                checked: !!st.allow_send,
                disabled,
                onChange: (allowSend) => run(() => saveConfig({ allowSend })),
              }),
              el("p", { class: "mcp-note" }, "Read-only by default. Secret variables and auth credentials are always masked."),
            )
          : null,
        st
          ? el(
              "div",
              { class: "mcp-section" },
              el(
                "div",
                { class: "mcp-section-head" },
                el("h3", {}, "Client configuration"),
                el(
                  "div",
                  { class: "row-actions" },
                  hasToken && !state.showToken ? el("span", { class: "mcp-hint" }, "Copy includes live token") : null,
                  el(
                    "button",
                    {
                      class: "btn-secondary btn-small",
                      type: "button",
                      onclick: () => run(() => copyWithToast(buildMcpSnippet(st, false), "Client configuration")),
                    },
                    "Copy",
                  ),
                ),
              ),
              el("pre", { class: "mcp-snippet" }, buildMcpSnippet(st, !state.showToken)),
            )
          : null,
        !st
          ? el(
              "div",
              { class: "dialog-actions" },
              el(
                "button",
                {
                  class: "btn-secondary",
                  type: "button",
                  onclick: () => run(() => loadMcpSettings(state)),
                },
                "Retry",
              ),
            )
          : null,
      ),
    );
  }

  function openMcpDialog() {
    openSettings("mcp");
  }

  function openAppMenu() {
    const anchor = $("app-menu-btn");
    if (activePopover && activePopover.anchor === anchor) return closePopover();
    const signedIn = !!S.me;
    const pref = themePref();
    const rect = anchor.getBoundingClientRect();
    showMenu(
      rect.left,
      rect.bottom + 4,
      [
        { label: "Settings…", hint: fmtShortcut("Ctrl+,"), action: () => openSettings("appearance") },
        "-",
        { label: "New…", hint: fmtShortcut("Ctrl+N"), disabled: !signedIn || !S.workspace, action: openNewDialog },
        { label: "Environments and variables", disabled: !signedIn || !S.workspace, action: openEnvironmentsPage },
        isLocal() ? null : { label: "Share workspace…", disabled: !signedIn || !S.workspace || S.workspace.shared_only, action: () => openShare("workspace") },
        { label: "Workspace settings", disabled: !signedIn || !S.workspace || S.workspace.shared_only, action: openWorkspaceSettings },
        { label: "All workspaces", disabled: !signedIn, action: openAllWorkspaces },
        { label: "Console", hint: fmtShortcut("Ctrl+Alt+C"), disabled: !signedIn, action: () => toggleConsole() },
        { label: "Servers…", action: () => openSettings("servers") },
        { label: "Certificate exceptions…", action: () => openSettings("tls") },
        { label: "MCP server…", action: () => openSettings("mcp") },
        signedIn && S.me.is_admin ? { label: "Users and roles", action: openAdminPage } : null,
        signedIn && S.me.is_admin ? { label: "Analytics", action: openAnalytics } : null,
        {
          label: "Check for updates…",
          action: () => {
            openSettings("updates");
            run(() => checkForUpdates(true));
          },
        },
        { label: appVersion ? `Dakiya ${appVersion}` : "Dakiya", disabled: true },
        "-",
        { label: "Light theme", checked: pref === "light", action: () => setTheme("light") },
        { label: "Dark theme", checked: pref === "dark", action: () => setTheme("dark") },
        { label: "Use system theme", checked: pref === "system", action: () => setTheme("system") },
        { label: "Colour themes…", action: () => openSettings("appearance") },
        "-",
        { label: isLocal() ? "Exit local mode" : "Sign out", disabled: !signedIn, action: signOut },
        { label: "Exit", hint: fmtShortcut("Alt+F4"), action: closeWindow },
      ],
      anchor,
    );
  }

  function appWindow() {
    const api = window.__TAURI__ && window.__TAURI__.window;
    return api ? api.getCurrentWindow() : null;
  }

  async function signOut() {
    if (!(await leaveDraft())) return;
    closeDraft();
    await invoke("logout");
    showLogin();
  }

  // Saves the open request before the window closes, so autosave never loses the last edit.
  async function closeWindow() {
    const win = appWindow();
    if (S.me && !(await leaveDraft())) return;
    if (win) await win.close();
  }

  async function syncMaximised() {
    const win = appWindow();
    const max = win ? await win.isMaximized() : false;
    $("win-max").replaceChildren(icon(max ? "restore" : "maximize"));
    $("win-max").title = max ? "Restore" : "Maximise";
    $("win-max").setAttribute("aria-label", max ? "Restore" : "Maximise");
  }

  function initials(me) {
    const source = (me.username || me.email || "?").replace(/[^A-Za-z0-9._-]/g, "");
    const parts = source.split(/[._-]+/).filter(Boolean);
    const text = parts.length > 1 ? parts[0][0] + parts[1][0] : source.slice(0, 2);
    return text.toUpperCase() || "?";
  }

  // A stable, muted colour per user, so the same person always looks the same.
  const AVATAR_COLOURS = ["#2383e2", "#0f7b6c", "#d9730d", "#9065b0", "#c14c8a", "#64473a", "#448361", "#337ea9"];
  // ---------- Who else is online ----------
  // A heartbeat every 30 s tells the backend which workspace this window has open; the answer
  // is the other people in it right now. Only members get the list (not collection guests).

  const PRESENCE_MS = 30000;
  const PRESENCE_SHOWN = 4;
  const PRES = { wsId: null, user: null, timer: null, list: [] };

  function syncPresence() {
    const wsId = S.me && S.workspace ? S.workspace.id : null;
    const user = S.me ? S.me.username : null;
    if (wsId === PRES.wsId && user === PRES.user) return;
    // Left the previous workspace (switched, or signed out). Best effort.
    if (PRES.wsId && PRES.user === user) api("DELETE", `/api/workspaces/${PRES.wsId}/presence/`).catch(() => {});
    clearInterval(PRES.timer);
    PRES.timer = null;
    PRES.wsId = wsId;
    PRES.user = user;
    PRES.list = [];
    renderPresence();
    if (!wsId) return;
    heartbeat();
    PRES.timer = setInterval(heartbeat, PRESENCE_MS);
  }

  async function heartbeat() {
    const wsId = PRES.wsId;
    if (!wsId) return;
    try {
      const list = await api("POST", `/api/workspaces/${wsId}/presence/`, {});
      if (wsId !== PRES.wsId) return;
      PRES.list = Array.isArray(list) ? list : [];
    } catch {
      // Offline or signed out: show nobody rather than stale faces.
      PRES.list = [];
    }
    renderPresence();
  }

  window.addEventListener("focus", () => {
    if (PRES.wsId) heartbeat();
  });

  function nameInitials(name) {
    const parts = String(name).trim().split(/\s+/).filter(Boolean);
    const text = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : String(name).slice(0, 2);
    return text.toUpperCase() || "?";
  }

  const PRESENCE_ROLES = { admin: "Admin", editor: "Editor", viewer: "Viewer", guest: "Collection guest" };

  function presenceTip(node, lines) {
    node.addEventListener("mouseenter", () => showPresenceTip(node, lines));
    node.addEventListener("focus", () => showPresenceTip(node, lines));
    node.addEventListener("mouseleave", hidePresenceTip);
    node.addEventListener("blur", hidePresenceTip);
  }

  function showPresenceTip(node, lines) {
    hidePresenceTip();
    const tip = el(
      "div",
      { class: "presence-tip", id: "presence-tip", role: "tooltip" },
      lines.map((l, i) => el("div", { class: i % 2 ? "muted" : "presence-tip-name" }, l)),
    );
    document.body.append(tip);
    const r = node.getBoundingClientRect();
    const w = tip.offsetWidth;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
    tip.style.setProperty("left", `${left}px`);
    tip.style.setProperty("top", `${r.bottom + 8}px`);
  }

  function hidePresenceTip() {
    const tip = document.getElementById("presence-tip");
    if (tip) tip.remove();
  }

  function renderPresence() {
    const box = $("presence");
    hidePresenceTip();
    const list = PRES.list;
    box.classList.toggle("hidden", !list.length);
    box.setAttribute("aria-label", `${list.length} other ${list.length === 1 ? "person" : "people"} online`);
    const shown = list.length > PRESENCE_SHOWN + 1 ? list.slice(0, PRESENCE_SHOWN) : list;
    const rest = list.slice(shown.length);
    const nodes = shown.map((p) => {
      const node = el("span", { class: "presence-avatar", tabindex: "0", "aria-label": `${p.display_name}, ${PRESENCE_ROLES[p.role] || p.role}` }, nameInitials(p.display_name));
      node.style.setProperty("--avatar", avatarColour(p.username));
      presenceTip(node, [p.display_name, `${p.username} · ${PRESENCE_ROLES[p.role] || p.role}`]);
      return node;
    });
    if (rest.length) {
      const more = el("span", { class: "presence-avatar presence-more", tabindex: "0", "aria-label": `${rest.length} more online` }, `+${rest.length}`);
      presenceTip(more, rest.flatMap((p) => [p.display_name, `${p.username} · ${PRESENCE_ROLES[p.role] || p.role}`]));
      nodes.push(more);
    }
    box.replaceChildren(...nodes);
  }

  function avatarColour(name) {
    let hash = 0;
    for (const ch of String(name)) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    return AVATAR_COLOURS[hash % AVATAR_COLOURS.length];
  }

  function roleLabel(me) {
    if (me.is_local) return "Local";
    const groups = me.groups || [];
    if (me.is_beta) return "Beta tester";
    if (me.is_admin) return "Admin";
    if (groups.includes("dakiya-editors")) return "Editor";
    if (groups.includes("dakiya-viewers")) return "Viewer";
    return "Member";
  }

  function renderTitlebar() {
    const bulb = $("feedback-btn");
    bulb.classList.toggle("hidden", !S.me || isLocal());
    bulb.classList.toggle("active", S.page === "feedback" || S.page === "fbticket");
    const chart = $("analytics-btn");
    chart.classList.toggle("hidden", !(S.me && S.me.is_admin && !isLocal()));
    chart.classList.toggle("active", S.page === "analytics");
    const button = $("avatar-btn");
    if (!S.me) {
      button.classList.add("hidden");
      return;
    }
    button.classList.remove("hidden");
    button.textContent = initials(S.me);
    button.style.setProperty("--avatar", avatarColour(S.me.username));
    button.title = S.me.username;
  }

  // The account menu. New profile and account features get their own item here.
  function openAccountMenu() {
    const anchor = $("avatar-btn");
    if (activePopover && activePopover.anchor === anchor) return closePopover();
    const me = S.me;
    if (!me) return;
    const item = (label, action, opts = {}) =>
      el(
        "button",
        {
          class: "menu-item" + (opts.danger ? " danger" : ""),
          type: "button",
          role: "menuitem",
          disabled: !!opts.disabled,
          title: opts.title || "",
          onclick: () => {
            closePopover();
            run(action);
          },
        },
        label,
        opts.hint ? el("span", { class: "menu-hint" }, opts.hint) : null,
      );
    const avatar = el("span", { class: "avatar-lg" }, initials(me));
    avatar.style.setProperty("--avatar", avatarColour(me.username));
    const menu = el(
      "div",
      { class: "menu account-menu", role: "menu" },
      el(
        "div",
        { class: "account-head" },
        avatar,
        el(
          "div",
          { class: "account-text" },
          el("strong", { class: "grow-text" }, me.display_name || me.username),
          el("span", { class: "muted grow-text" }, me.email ? `${me.username} · ${me.email}` : me.username),
          el("span", { class: "role-tag" }, roleLabel(me)),
        ),
      ),
      el("div", { class: "menu-sep" }),
      item("Settings…", () => openSettings("appearance"), { hint: fmtShortcut("Ctrl+,") }),
      item("Switch account…", switchAccount),
      item("Switch server…", () => openSettings("servers")),
      me.is_local ? null : item("Change password…", openChangePassword),
      me.is_admin ? item("Users and roles", openAdminPage) : null,
      me.is_admin ? item("Analytics", openAnalytics) : null,
      item("Profile", () => {}, { disabled: true, hint: "Soon" }),
      el("div", { class: "menu-sep" }),
      item(me.is_local ? "Exit local mode" : "Sign out", signOut, { danger: true }),
    );
    const rect = anchor.getBoundingClientRect();
    openPopover(menu, rect.right - 260, rect.bottom + 6, anchor);
    const first = menu.querySelector(".menu-item:not(:disabled)");
    if (first) first.focus();
  }

  function initTitlebar() {
    $("app-menu-btn").append(icon("menu"));
    $("app-menu-btn").onclick = openAppMenu;
    $("theme-btn").onclick = toggleTheme;
    $("analytics-btn").append(icon("chart"));
    $("analytics-btn").onclick = () => run(openAnalytics);
    $("feedback-btn").append(icon("bulb"));
    $("feedback-btn").onclick = () => run(openFeedbackList);
    applyTheme();
    darkQuery.addEventListener("change", applyTheme);
    $("win-min").append(icon("minimize"));
    $("win-close").append(icon("close"));
    $("win-min").onclick = () => run(() => appWindow() && appWindow().minimize());
    $("win-max").onclick = () => run(async () => {
      const win = appWindow();
      if (win) await win.toggleMaximize();
      await syncMaximised();
    });
    $("win-close").onclick = () => run(closeWindow);
    $("avatar-btn").onclick = openAccountMenu;
    run(syncMaximised);
    const win = appWindow();
    if (win) {
      win.onResized(() => run(syncMaximised));
      if (win.onCloseRequested) {
        let allowClose = false;
        win.onCloseRequested(async (event) => {
          if (allowClose || !S.me || (!S.dirty && !S.saving)) return;
          event.preventDefault();
          if (await leaveDraft()) {
            allowClose = true;
            try {
              await win.close();
            } finally {
              allowClose = false;
            }
          }
        });
      }
    }
  }

  // ---------- Accounts: several windows, one account each ----------

  // The account shows in the taskbar, so several open windows can be told apart.
  // On macOS, TitleBarStyle::Overlay renders our custom brand header right next to the traffic lights,
  // so keep the native title empty to avoid overlapping text.
  function setWindowTitle(me) {
    const win = appWindow();
    if (!win || !win.setTitle) return;
    if (document.documentElement.classList.contains("platform-mac")) {
      run(() => win.setTitle(""));
      return;
    }
    run(() => win.setTitle(me ? `Dakiya · ${me.username}` : "Dakiya"));
  }

  // "Continue as …" for every account with a saved session on this computer.
  async function renderRememberedAccounts() {
    const box = $("login-accounts");
    let names = [];
    try {
      names = (await invoke("remembered_accounts")) || [];
    } catch {
      names = [];
    }
    box.classList.toggle("hidden", !names.length);
    box.replaceChildren(
      ...(names.length
        ? [
            el("span", { class: "field-label" }, "Continue as"),
            ...names.map((name) => {
              const avatar = el("span", { class: "avatar-sm" }, initials({ username: name }));
              avatar.style.setProperty("--avatar", avatarColour(name));
              const forget = el("button", { class: "icon-btn", type: "button", title: `Forget ${name} on this computer`, "aria-label": `Forget ${name}` }, "×");
              forget.addEventListener("click", (e) => {
                e.stopPropagation();
                run(async () => {
                  await invoke("forget_remembered", { username: name });
                  await renderRememberedAccounts();
                });
              });
              const pick = el("button", { class: "account-pick", type: "button" }, avatar, el("span", { class: "grow-text" }, name));
              pick.addEventListener("click", () => continueAs(name, pick));
              return el("div", { class: "account-row" }, pick, forget);
            }),
            el("div", { class: "login-or" }, el("span", {}, "or sign in with another account")),
          ]
        : []),
    );
  }

  async function continueAs(name, button) {
    button.disabled = true;
    $("login-error").textContent = "";
    try {
      await enterApp(await invoke("use_account", { username: name }));
    } catch (err) {
      $("login-error").textContent = errText(err);
      $("login-user").value = name;
      $("login-pass").focus();
      await renderRememberedAccounts();
    } finally {
      button.disabled = false;
    }
  }

  // Keeps the current account remembered and shows the account list, to pick or add another.
  async function switchAccount() {
    if (!(await leaveDraft())) return;
    closeDraft();
    showLogin();
  }

  // ---------- Server management ----------

  const SRV = {
    data: null,
    loading: false,
    error: null,
    editingId: null,
    form: { name: "", api_url: "", auth_url: "", allow_invalid_certs: false },
    formError: null,
    testing: false,
    testResult: null,
    rowTests: {},
    busy: false,
    mode: "login",
  };

  const SERVER_PRESETS = [
    {
      label: "Local Django (http://127.0.0.1:8000)",
      name: "Local Django",
      api_url: "http://127.0.0.1:8000",
      auth_url: "",
      allow_invalid_certs: false,
    },
    {
      label: "Local Caddy (https://api.dakiya.localhost)",
      name: "Local Caddy",
      api_url: "https://api.dakiya.localhost",
      auth_url: "https://auth.dakiya.localhost",
      allow_invalid_certs: true,
    },
  ];

  function stripTrailingSlash(url) {
    return String(url || "").trim().replace(/\/+$/, "");
  }

  function sameServerUrl(a, b) {
    if (!a || !b) return false;
    return stripTrailingSlash(a).toLowerCase() === stripTrailingSlash(b).toLowerCase();
  }

  function isLocalServerUrl(url) {
    try {
      const host = new URL(url).hostname.toLowerCase();
      return (
        host === "localhost" ||
        host === "127.0.0.1" ||
        host === "::1" ||
        host === "[::1]" ||
        host.endsWith(".localhost") ||
        host.endsWith(".local")
      );
    } catch {
      return false;
    }
  }

  function serverLabelOf(active) {
    if (!active) return "Built-in default";
    const name = active.name && String(active.name).trim();
    return name || stripTrailingSlash(active.api_url) || "Built-in default";
  }

  function serverTooltipOf(active) {
    if (!active) return "";
    const lines = [];
    if (active.auth_url && !sameServerUrl(active.auth_url, active.api_url)) {
      lines.push(`API: ${active.api_url}`);
      lines.push(`Auth: ${active.auth_url}`);
    } else if (active.api_url) {
      lines.push(active.api_url);
    }
    if (active.env_override) lines.push("Set via environment variable at launch");
    return lines.join("\n");
  }

  function renderLoginServerBar() {
    const val = $("login-server-value");
    const bar = $("login-server-bar");
    if (!val || !bar) return;
    if (SRV.data && SRV.data.active) {
      const active = SRV.data.active;
      val.textContent = serverLabelOf(active);
      const tip = serverTooltipOf(active);
      val.title = tip;
      bar.title = tip;
    } else if (SRV.error) {
      val.textContent = "Unavailable";
      val.title = SRV.error;
      bar.title = SRV.error;
    } else {
      val.textContent = "…";
      val.title = "";
      bar.title = "";
    }
  }

  function isStandaloneServersOpen() {
    const node = $("servers-view");
    return !!node && !node.classList.contains("hidden");
  }

  function renderCurrentServersView() {
    if (SETTINGS_MODAL && SETTINGS_MODAL.section === "servers") {
      renderSettingsContent();
    } else if (SETTINGS_MODAL && SETTINGS_MODAL.section === "about") {
      renderSettingsContent();
    } else if (isStandaloneServersOpen()) {
      renderServersView($("servers-view"), { standalone: true });
    } else if (S.page === "servers") {
      renderServersTab();
    }
  }

  async function loadServers({ render = true } = {}) {
    SRV.loading = true;
    SRV.error = null;
    if (render && !SRV.data) renderCurrentServersView();
    try {
      SRV.data = await invoke("list_servers");
    } catch (err) {
      SRV.error = errText(err);
    } finally {
      SRV.loading = false;
      renderLoginServerBar();
      if (render) renderCurrentServersView();
    }
  }

  function resetServerForm() {
    SRV.editingId = null;
    SRV.form = { name: "", api_url: "", auth_url: "", allow_invalid_certs: false };
    SRV.formError = null;
    SRV.testResult = null;
  }

  async function openServersPage() {
    openSettings("servers");
  }

  function closeStandaloneServers() {
    $("servers-view").classList.add("hidden");
    $("login-view").classList.remove("hidden");
    renderLoginServerBar();
  }

  function renderServersTab() {
    const page = $("servers-page");
    if (!page) return;
    if (S.page !== "servers") {
      page.replaceChildren();
      return;
    }
    renderServersView(page, { standalone: false });
  }

  function handleServerSwitch(state) {
    if (state) SRV.data = state;
    SRV.rowTests = {};
    SRV.formError = null;
    SRV.testResult = null;
    SRV.busy = false;
    closeSettingsModal();
    closeDraft();
    $("servers-view").classList.add("hidden");
    showLogin();
    const label = state && state.active ? serverLabelOf(state.active) : serverLabelOf(SRV.data && SRV.data.active);
    toast(`Switched server to ${label}`, "ok");
  }

  async function confirmServerSwitchIfSignedIn(label) {
    if (!S.me) return true;
    const ok = await confirmAction(
      `Switch server to "${label}"? This will sign you out of the current session and return to the sign-in screen.`,
      "Switch server",
    );
    if (!ok) return false;
    if (!(await leaveDraft())) return false;
    return true;
  }

  async function runServerProbe(apiUrl, authUrl, allowInvalidCerts) {
    try {
      return await invoke("test_server_connection", {
        apiUrl: String(apiUrl || "").trim(),
        authUrl: authUrl && String(authUrl).trim() ? String(authUrl).trim() : null,
        allowInvalidCerts: !!allowInvalidCerts,
      });
    } catch (err) {
      return { ok: false, api: null, auth: null, error: errText(err) };
    }
  }

  async function testRowServer(key, apiUrl, authUrl, allowInvalidCerts) {
    SRV.rowTests[key] = { loading: true, result: null };
    renderCurrentServersView();
    const result = await runServerProbe(apiUrl, authUrl, allowInvalidCerts);
    SRV.rowTests[key] = { loading: false, result };
    renderCurrentServersView();
  }

  async function selectServerProfile(id, label) {
    if (SRV.busy) return;
    if (!(await confirmServerSwitchIfSignedIn(label))) return;
    SRV.busy = true;
    renderCurrentServersView();
    try {
      const state = await invoke("select_server", { id: id === undefined ? null : id });
      handleServerSwitch(state);
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      SRV.busy = false;
      renderCurrentServersView();
    }
  }

  async function deleteServerProfile(srv) {
    if (SRV.busy) return;
    const isActive = SRV.data && SRV.data.active && SRV.data.active.id === srv.id && !SRV.data.env_override;
    const msg = isActive
      ? `Delete active server "${srv.name}"? Dakiya will switch back to the built-in default and return to sign-in.`
      : `Delete saved server "${srv.name}"?`;
    if (!(await confirmAction(msg, "Delete"))) return;
    SRV.busy = true;
    renderCurrentServersView();
    try {
      const state = await invoke("delete_server", { id: srv.id });
      delete SRV.rowTests[srv.id];
      if (SRV.editingId === srv.id) resetServerForm();
      SRV.data = state;
      renderLoginServerBar();
      if (state && state.session_reset) {
        handleServerSwitch(state);
        return;
      }
      toast(`Deleted server "${srv.name}"`, "ok");
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      SRV.busy = false;
      renderCurrentServersView();
    }
  }

  function startEditServer(srv) {
    SRV.editingId = srv.id;
    SRV.form = {
      name: srv.name || "",
      api_url: srv.api_url || "",
      auth_url: srv.auth_url || "",
      allow_invalid_certs: !!srv.allow_invalid_certs,
    };
    SRV.formError = null;
    SRV.testResult = null;
    renderCurrentServersView();
    const scope =
      SETTINGS_MODAL && SETTINGS_MODAL.section === "servers"
        ? SETTINGS_MODAL.content
        : isStandaloneServersOpen()
          ? $("servers-view")
          : $("servers-page");
    const nameInput = scope && scope.querySelector(".server-form-name");
    if (nameInput) {
      nameInput.scrollIntoView({ block: "nearest", behavior: "smooth" });
      nameInput.focus();
      nameInput.select();
    }
  }

  async function testFormServer() {
    if (SRV.testing) return;
    const apiUrl = SRV.form.api_url.trim();
    if (!apiUrl) {
      SRV.formError = "Enter an API URL before testing the connection.";
      SRV.testResult = null;
      renderCurrentServersView();
      return;
    }
    SRV.formError = null;
    SRV.testing = true;
    SRV.testResult = null;
    renderCurrentServersView();
    try {
      SRV.testResult = await runServerProbe(apiUrl, SRV.form.auth_url, SRV.form.allow_invalid_certs);
    } finally {
      SRV.testing = false;
      renderCurrentServersView();
    }
  }

  async function submitServerForm(activate) {
    if (SRV.busy) return;
    const name = SRV.form.name.trim();
    const apiUrl = SRV.form.api_url.trim();
    const authUrl = SRV.form.auth_url.trim() || null;
    if (!name) {
      SRV.formError = "Server name is required.";
      renderCurrentServersView();
      return;
    }
    if (!apiUrl) {
      SRV.formError = "API URL is required.";
      renderCurrentServersView();
      return;
    }
    SRV.formError = null;
    const active = SRV.data && SRV.data.active;
    const editingActiveEndpointChanged =
      !!SRV.editingId &&
      !!active &&
      active.id === SRV.editingId &&
      (!sameServerUrl(active.api_url, apiUrl) ||
        !sameServerUrl(active.auth_url, authUrl || apiUrl) ||
        !!active.allow_invalid_certs !== !!SRV.form.allow_invalid_certs);
    if ((activate || editingActiveEndpointChanged) && !(await confirmServerSwitchIfSignedIn(name))) return;
    SRV.busy = true;
    renderCurrentServersView();
    const wasEditing = !!SRV.editingId;
    try {
      const state = await invoke("save_server", {
        input: {
          id: SRV.editingId || null,
          name,
          api_url: apiUrl,
          auth_url: authUrl,
          allow_invalid_certs: !!SRV.form.allow_invalid_certs,
        },
        activate: !!activate,
      });
      SRV.data = state;
      delete SRV.rowTests.__active__;
      resetServerForm();
      renderLoginServerBar();
      if (state && (state.session_reset || activate)) {
        handleServerSwitch(state);
        return;
      }
      toast(wasEditing ? `Updated server "${name}"` : `Saved server "${name}"`, "ok");
    } catch (err) {
      SRV.formError = errText(err);
    } finally {
      SRV.busy = false;
      renderCurrentServersView();
    }
  }

  function renderProbeLine(kind, probe) {
    if (!probe) return null;
    const ok = !!probe.reachable;
    const statusText = ok
      ? `Reachable${probe.status != null ? ` (${probe.status})` : ""}`
      : `Unreachable${probe.status != null ? ` (${probe.status})` : ""}`;
    return el(
      "div",
      { class: "server-probe-row" },
      el(
        "div",
        { class: "server-probe-line" },
        el("span", { class: "server-probe-kind" }, kind),
        el("span", { class: `server-badge ${ok ? "ok" : "danger"}` }, statusText),
        probe.latency_ms != null ? el("span", { class: "server-probe-latency" }, `${probe.latency_ms} ms`) : null,
        probe.url ? el("span", { class: "server-probe-url" }, probe.url) : null,
      ),
      probe.message ? el("div", { class: "server-probe-msg" }, probe.message) : null,
      probe.hint ? el("div", { class: "server-probe-hint" }, probe.hint) : null,
    );
  }

  function renderServerProbe(entry) {
    if (!entry) return null;
    if (entry.loading) {
      return el("div", { class: "server-probe" }, el("span", { class: "muted" }, "Testing connection…"));
    }
    const res = entry.result;
    if (!res) return null;
    const ok = !!res.ok;
    const parts = [];
    if (res.error) parts.push(el("div", { class: "server-probe-msg" }, res.error));
    if (res.api) parts.push(renderProbeLine("API", res.api));
    if (res.auth) parts.push(renderProbeLine("Auth", res.auth));
    if (!parts.length) parts.push(el("div", { class: "server-probe-msg" }, ok ? "Connection succeeded." : "Connection failed."));
    return el("div", { class: `server-probe ${ok ? "ok" : "fail"}` }, parts);
  }

  function serverBadges({ isActive = false, isLocal = false, allowInvalidCerts = false, envOverride = false }) {
    const out = [];
    if (isActive) out.push(el("span", { class: "server-badge ok" }, "Active"));
    if (isLocal) out.push(el("span", { class: "server-badge" }, "Local"));
    if (allowInvalidCerts) out.push(el("span", { class: "server-badge warn" }, "Self-signed TLS"));
    if (envOverride) out.push(el("span", { class: "server-badge info" }, "Env override"));
    return out;
  }

  function renderServersView(container, { standalone = false, inModal = false } = {}) {
    const data = SRV.data;
    const head = inModal
      ? settingsPaneHead("Servers", "Connect Dakiya to a live, self-hosted, or local backend server.")
      : el(
          "div",
          { class: "servers-head" },
          el(
            "div",
            { class: "servers-head-text" },
            el("h2", {}, "Servers"),
            el("p", { class: "muted" }, "Connect Dakiya to a live, self-hosted, or local backend server."),
          ),
          standalone
            ? el("button", { class: "btn-secondary btn-small", type: "button", onclick: closeStandaloneServers }, "← Back to sign in")
            : el(
                "button",
                {
                  class: "btn-secondary btn-small",
                  type: "button",
                  title: `Close this tab (${fmtShortcut("Ctrl+W")})`,
                  onclick: () => run(() => closeTab(SERVERS_TAB)),
                },
                "Close",
              ),
        );

    const bodyNodes = [];

    if (SRV.error && !data) {
      bodyNodes.push(
        el(
          "div",
          { class: "server-error-banner", role: "alert" },
          el("span", {}, SRV.error),
          el("button", { class: "btn-secondary btn-small", type: "button", onclick: () => run(loadServers) }, "Retry"),
        ),
      );
    } else if (!data && SRV.loading) {
      bodyNodes.push(skeletonCards(2));
    } else if (data) {
      if (data.env_override) {
        bodyNodes.push(
          el(
            "div",
            { class: "server-env-note", role: "status" },
            el(
              "span",
              {},
              el("code", {}, "DAKIYA_API_URL"),
              " / ",
              el("code", {}, "DAKIYA_AUTH_URL"),
              " was set at launch; switching here overrides it for this session.",
            ),
          ),
        );
      }

      // Active server card
      const active = data.active;
      const activeHasAuth = !!(active.auth_url && !sameServerUrl(active.auth_url, active.api_url));
      const activeTest = SRV.rowTests.__active__;
      bodyNodes.push(
        el(
          "div",
          { class: "servers-card" },
          el("h3", { class: "servers-card-title" }, "Active server"),
          el(
            "div",
            { class: "server-row" },
            el(
              "div",
              { class: "server-row-top" },
              el(
                "div",
                { class: "server-row-main" },
                el(
                  "div",
                  { class: "server-row-title" },
                  el("span", { class: "server-row-name" }, active.name || "Built-in default"),
                  serverBadges({
                    isActive: true,
                    isLocal: isLocalServerUrl(active.api_url),
                    allowInvalidCerts: !!active.allow_invalid_certs,
                    envOverride: !!active.env_override,
                  }),
                ),
                el(
                  "div",
                  { class: "server-row-meta" },
                  el("span", { class: "server-row-url" }, active.api_url),
                  activeHasAuth ? el("span", { class: "server-row-url secondary" }, `Auth: ${active.auth_url}`) : null,
                ),
              ),
              el(
                "div",
                { class: "server-row-actions" },
                el(
                  "button",
                  {
                    class: "btn-secondary btn-small",
                    type: "button",
                    disabled: !!(activeTest && activeTest.loading),
                    onclick: () => run(() => testRowServer("__active__", active.api_url, active.auth_url, active.allow_invalid_certs)),
                  },
                  activeTest && activeTest.loading ? "Testing…" : "Test",
                ),
              ),
            ),
            renderServerProbe(activeTest),
          ),
        ),
      );

      // Saved servers list (always includes Built-in default row)
      const listRows = [];
      const defaultIsActive = !active.id && !data.env_override;
      const defaultHasAuth = !!(data.default_auth_url && !sameServerUrl(data.default_auth_url, data.default_api_url));
      const defaultTest = SRV.rowTests.__default__;
      listRows.push(
        el(
          "div",
          { class: "server-row is-default" + (defaultIsActive ? " is-active" : "") },
          el(
            "div",
            { class: "server-row-top" },
            el(
              "div",
              { class: "server-row-main" },
              el(
                "div",
                { class: "server-row-title" },
                el("span", { class: "server-row-name" }, "Built-in default"),
                serverBadges({
                  isActive: defaultIsActive,
                  isLocal: isLocalServerUrl(data.default_api_url),
                }),
              ),
              el(
                "div",
                { class: "server-row-meta" },
                el("span", { class: "server-row-url" }, data.default_api_url),
                defaultHasAuth ? el("span", { class: "server-row-url secondary" }, `Auth: ${data.default_auth_url}`) : null,
              ),
            ),
            el(
              "div",
              { class: "server-row-actions" },
              el(
                "button",
                {
                  class: defaultIsActive ? "btn-secondary btn-small" : "btn-primary btn-small",
                  type: "button",
                  disabled: defaultIsActive || SRV.busy,
                  onclick: () => run(() => selectServerProfile(null, "Built-in default")),
                },
                "Connect",
              ),
              el(
                "button",
                {
                  class: "btn-secondary btn-small",
                  type: "button",
                  disabled: !!(defaultTest && defaultTest.loading),
                  onclick: () => run(() => testRowServer("__default__", data.default_api_url, data.default_auth_url, false)),
                },
                defaultTest && defaultTest.loading ? "Testing…" : "Test",
              ),
            ),
          ),
          renderServerProbe(defaultTest),
        ),
      );

      for (const srv of data.servers || []) {
        const isActive = active.id === srv.id && !data.env_override;
        const hasAuth = !!(srv.auth_url && !sameServerUrl(srv.auth_url, srv.api_url));
        const rowTest = SRV.rowTests[srv.id];
        listRows.push(
          el(
            "div",
            { class: "server-row" + (isActive ? " is-active" : "") },
            el(
              "div",
              { class: "server-row-top" },
              el(
                "div",
                { class: "server-row-main" },
                el(
                  "div",
                  { class: "server-row-title" },
                  el("span", { class: "server-row-name" }, srv.name),
                  serverBadges({
                    isActive,
                    isLocal: isLocalServerUrl(srv.api_url),
                    allowInvalidCerts: !!srv.allow_invalid_certs,
                  }),
                ),
                el(
                  "div",
                  { class: "server-row-meta" },
                  el("span", { class: "server-row-url" }, srv.api_url),
                  hasAuth ? el("span", { class: "server-row-url secondary" }, `Auth: ${srv.auth_url}`) : null,
                ),
              ),
              el(
                "div",
                { class: "server-row-actions" },
                el(
                  "button",
                  {
                    class: isActive ? "btn-secondary btn-small" : "btn-primary btn-small",
                    type: "button",
                    disabled: isActive || SRV.busy,
                    onclick: () => run(() => selectServerProfile(srv.id, srv.name)),
                  },
                  "Connect",
                ),
                el(
                  "button",
                  {
                    class: "btn-secondary btn-small",
                    type: "button",
                    disabled: !!(rowTest && rowTest.loading),
                    onclick: () => run(() => testRowServer(srv.id, srv.api_url, srv.auth_url, srv.allow_invalid_certs)),
                  },
                  rowTest && rowTest.loading ? "Testing…" : "Test",
                ),
                el(
                  "button",
                  {
                    class: "btn-secondary btn-small",
                    type: "button",
                    disabled: SRV.busy,
                    onclick: () => startEditServer(srv),
                  },
                  "Edit",
                ),
                el(
                  "button",
                  {
                    class: "btn-danger-quiet btn-small",
                    type: "button",
                    disabled: SRV.busy,
                    onclick: () => run(() => deleteServerProfile(srv)),
                  },
                  "Delete",
                ),
              ),
            ),
            renderServerProbe(rowTest),
          ),
        );
      }

      bodyNodes.push(
        el(
          "div",
          { class: "servers-card" },
          el("h3", { class: "servers-card-title" }, "Saved servers"),
          el("div", { class: "servers-list" }, listRows),
        ),
      );
    }

    // Add / Edit server form card
    const isEditing = !!SRV.editingId;
    const nameInput = el("input", {
      class: "kv-input server-form-name",
      type: "text",
      placeholder: "e.g. Production or Local Dev",
      maxlength: "80",
      required: true,
      value: SRV.form.name,
      oninput: (e) => {
        SRV.form.name = e.target.value;
      },
    });
    const apiInput = el("input", {
      class: "kv-input mono",
      type: "text",
      placeholder: "https://api.example.com or http://127.0.0.1:8000",
      required: true,
      spellcheck: false,
      autocomplete: "off",
      value: SRV.form.api_url,
      oninput: (e) => {
        SRV.form.api_url = e.target.value;
      },
    });
    const authInput = el("input", {
      class: "kv-input mono",
      type: "text",
      placeholder: "Leave blank if same as API URL",
      spellcheck: false,
      autocomplete: "off",
      value: SRV.form.auth_url,
      oninput: (e) => {
        SRV.form.auth_url = e.target.value;
      },
    });
    const tlsCheckbox = el("input", {
      type: "checkbox",
      checked: !!SRV.form.allow_invalid_certs,
      onchange: (e) => {
        SRV.form.allow_invalid_certs = e.target.checked;
      },
    });

    const formCard = el(
      "form",
      {
        class: "servers-card server-form",
        onsubmit: (e) => {
          e.preventDefault();
          run(() => submitServerForm(true));
        },
      },
      el(
        "div",
        { class: "servers-card-head" },
        el("h3", { class: "servers-card-title" }, isEditing ? "Edit server" : "Add server"),
        isEditing
          ? el(
              "button",
              {
                class: "btn-secondary btn-small",
                type: "button",
                disabled: SRV.busy,
                onclick: () => {
                  resetServerForm();
                  renderCurrentServersView();
                },
              },
              "Cancel edit",
            )
          : null,
      ),
      !isEditing
        ? el(
            "div",
            { class: "server-presets" },
            el("span", { class: "server-presets-label" }, "Presets:"),
            ...SERVER_PRESETS.map((p) =>
              el(
                "button",
                {
                  class: "btn-secondary btn-small",
                  type: "button",
                  disabled: SRV.busy,
                  onclick: () => {
                    SRV.form = {
                      name: p.name,
                      api_url: p.api_url,
                      auth_url: p.auth_url,
                      allow_invalid_certs: p.allow_invalid_certs,
                    };
                    SRV.formError = null;
                    SRV.testResult = null;
                    renderCurrentServersView();
                  },
                },
                p.label,
              ),
            ),
          )
        : null,
      el(
        "div",
        { class: "server-form-grid" },
        labelled("Name", nameInput),
        labelled("API URL", apiInput),
      ),
      el(
        "div",
        { class: "field" },
        el("span", { class: "field-label" }, "Auth URL (optional)"),
        authInput,
        el("p", { class: "field-help" }, "Only needed when using a separate Authelia / SSO origin (e.g. https://auth.example.com)."),
      ),
      el(
        "div",
        { class: "server-form-check" },
        el("label", {}, tlsCheckbox, el("span", {}, "Allow self-signed / invalid TLS certificates")),
        el(
          "p",
          { class: "field-help" },
          "Only enable for local or trusted test servers with a private CA. Does not affect requests you send from the editor.",
        ),
      ),
      SRV.formError ? el("div", { class: "server-error-banner", role: "alert" }, el("span", {}, SRV.formError)) : null,
      SRV.testing ? renderServerProbe({ loading: true }) : SRV.testResult ? renderServerProbe({ loading: false, result: SRV.testResult }) : null,
      el(
        "div",
        { class: "server-form-actions" },
        el(
          "button",
          {
            class: "btn-secondary",
            type: "button",
            disabled: SRV.testing || SRV.busy,
            onclick: () => run(testFormServer),
          },
          SRV.testing ? "Testing…" : "Test connection",
        ),
        el("span", { class: "spacer" }),
        el(
          "button",
          {
            class: "btn-secondary",
            type: "button",
            disabled: SRV.busy,
            onclick: () => run(() => submitServerForm(false)),
          },
          "Save server",
        ),
        el(
          "button",
          {
            class: "btn-primary",
            type: "submit",
            disabled: SRV.busy,
          },
          "Save & connect",
        ),
      ),
    );

    bodyNodes.push(formCard);

    if (inModal) {
      container.replaceChildren(head, el("div", { class: "servers-shell in-modal" }, bodyNodes));
    } else if (standalone) {
      const own = container.scrollTop;
      container.replaceChildren(el("div", { class: "servers-shell" }, head, ...bodyNodes));
      container.scrollTop = own;
    } else {
      redrawKeepingScroll(container, () => [head, el("div", { class: "admin-body" }, el("div", { class: "servers-shell in-tab" }, bodyNodes))]);
    }
  }

  // ---------- Startup ----------

  function init() {
    if (IS_MAC) document.documentElement.classList.add("platform-mac");
    if (window.__TAURI__ && window.__TAURI__.event && window.__TAURI__.event.listen) {
      window.__TAURI__.event.listen("menu-action", (event) => {
        const id = event.payload;
        if (id === "app.settings") openSettings("appearance");
        else if (id === "app.check_updates") {
          openSettings("updates");
          run(() => checkForUpdates(true));
        } else if (id === "app.servers") openSettings("servers");
        else if (id === "app.tls_exceptions") openSettings("tls");
        else if (id === "app.mcp") openSettings("mcp");
        else if (id === "app.sign_out" && S.me) run(signOut);
        else if (id === "file.new_request" && S.me) run(() => newRequest());
        else if (id === "file.new_folder" && S.me) run(() => newFolder());
        else if (id === "file.new_collection" && S.me) run(newCollection);
        else if (id === "file.new_environment" && S.me && S.workspace) {
          run(async () => {
            await openEnvironmentsPage();
            await newEnvironment();
          });
        } else if (id === "file.new_workspace" && S.me) promptCreateWorkspace();
        else if (id === "file.all_workspaces" && S.me) run(openAllWorkspaces);
        else if (id === "file.environments" && S.me && S.workspace) run(() => openEnvironmentsPage());
        else if (id === "file.close_tab" && S.me) {
          const tabId = activeTabId();
          if (tabId) run(() => closeTab(tabId));
        } else if (id === "view.sidebar" && S.me) toggleSidebar();
        else if (id === "view.snippets" && S.me) setSnippetOpen(!SNIP.open);
        else if (id === "view.console" && S.me) toggleConsole();
        else if (id === "theme.light") setTheme("light");
        else if (id === "theme.dark") setTheme("dark");
        else if (id === "theme.system") setTheme("system");
        else if (id === "theme.picker") openThemePicker();
      });
      window.__TAURI__.event.listen("mcp-activity", (event) => {
        onMcpActivity(event.payload);
      });
    }
    $("login-form").onsubmit = (e) => {
      e.preventDefault();
      const button = $("login-btn");
      button.disabled = true;
      $("login-error").textContent = "";
      invoke("login", {
        username: $("login-user").value,
        password: $("login-pass").value,
        remember: $("login-remember").checked,
      })
        .then(async (me) => {
          $("login-pass").value = "";
          await enterApp(me);
        })
        .catch((err) => {
          $("login-error").textContent = errText(err);
        })
        .finally(() => {
          button.disabled = false;
        });
    };

    const loginServerBtn = $("login-server-btn");
    if (loginServerBtn) loginServerBtn.onclick = () => openSettings("servers");

    const localBtn = $("local-btn");
    if (localBtn) {
      localBtn.onclick = async () => {
        localBtn.disabled = true;
        $("login-error").textContent = "";
        try {
          await enterApp(await invoke("enter_local_mode"));
        } catch (err) {
          $("login-error").textContent = errText(err);
        } finally {
          localBtn.disabled = false;
        }
      };
    }

    initTitlebar();
    initPanes();
    applySidebar();
    $("sidebar-btn").onclick = toggleSidebar;
    // The tab strip has no scrollbar: the mouse wheel scrolls it sideways.
    $("req-tabs").addEventListener(
      "wheel",
      (e) => {
        if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
        e.preventDefault();
        $("req-tabs").scrollLeft += e.deltaY;
      },
      { passive: false },
    );
    $("workspace-picker").onclick = openWorkspacePicker;
    $("env-select").onchange = (e) =>
      run(async () => {
        S.environment = S.environments.find((x) => x.id === Number(e.target.value)) || null;
        await loadEnvVars();
        renderAll();
      });
    $("new-btn").title = `New (${fmtShortcut("Ctrl+N")})`;
    $("new-btn").onclick = openNewMenu;
    $("delete-request").onclick = () => run(deleteDraft);
    $("vars-btn").onclick = () => run(() => openEnvironmentsPage());
    $("send").onclick = () => run(() => (S.sending ? invoke("cancel_request") : send()));
    $("code-btn").onclick = () => setSnippetOpen(!SNIP.open);
    $("console-btn").title = `Console (${fmtShortcut("Ctrl+Alt+C")})`;
    $("console-btn").onclick = () => {
      if (CON.open && CON.view === "mcp") toggleConsole(true, "network");
      else toggleConsole();
    };
    $("mcp-pill").onclick = () => {
      if (!MCP.running) {
        openSettings("mcp");
        return;
      }
      if (CON.open && CON.view === "mcp") toggleConsole(false);
      else toggleConsole(true, "mcp");
    };
    $("mcp-stop-btn").onclick = () => run(stopMcpServer);
    renderMcpPill();

    document.addEventListener("keydown", (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey && !e.shiftKey && e.key === ",") {
        e.preventDefault();
        openSettings("appearance");
        return;
      }
      if (mod && e.key === "Enter") run(send);
      if (mod && e.altKey && e.code === "KeyC" && S.me) {
        e.preventDefault();
        toggleConsole();
      }
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "b" && S.me) {
        e.preventDefault();
        toggleSidebar();
      }
      if (mod && e.key.toLowerCase() === "n" && S.me) {
        e.preventDefault();
        openNewDialog();
      }
      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        run(saveDraft);
      }
      if (mod && !e.altKey && e.key.toLowerCase() === "w" && S.me) {
        e.preventDefault();
        const id = activeTabId();
        if (id) run(() => closeTab(id));
      }
      if (e.ctrlKey && e.key === "Tab" && S.me && (S.page === "request" || pageTabOf(S.page))) {
        e.preventDefault();
        cycleTab(e.shiftKey ? -1 : 1);
      }
      if (e.metaKey && e.shiftKey && (e.key === "[" || e.key === "]") && S.me && (S.page === "request" || pageTabOf(S.page))) {
        e.preventDefault();
        cycleTab(e.key === "[" ? -1 : 1);
      }
    });

    document.addEventListener("contextmenu", onContextMenu);
    // Popovers are placed in window coordinates, so they close when anything scrolls.
    window.addEventListener(
      "scroll",
      (e) => {
        if (activePopover && !activePopover.node.contains(e.target)) closePopover();
      },
      true,
    );

    resumeSession();
  }

  // Signs back in with a remembered session, so a restart or rebuild needs no new sign-in.
  async function resumeSession() {
    // A user was signed in last time: show the app's skeleton at once instead of a blank window while the session is checked.
    if (localStorage.getItem("dk.lastUser")) {
      setBooting(true);
      showApp();
      renderSidebar();
      renderSelectors();
    }
    try {
      const me = await invoke("restore_session");
      if (me) {
        await enterApp(me);
        return;
      }
    } catch (err) {
      $("login-error").textContent = errText(err);
    }
    showLogin();
  }

  // ---------- Updates ----------
  // The Rust side checks the signed feed and installs. Development builds always report "up to date".

  // Shown at the bottom of the app menu, so it is clear which version is running.
  let appVersion = "";
  const app = window.__TAURI__ && window.__TAURI__.app;
  if (app && app.getVersion) app.getVersion().then((v) => (appVersion = v)).catch(() => {});

  const UPD = {
    status: null,
    phase: "idle", // "idle" | "checking" | "up_to_date" | "available" | "installing" | "error"
    info: null,
    error: null,
    checkedAt: null,
  };

  function isAutoUpdateCheckEnabled() {
    return localStorage.getItem("dk.updates.autoCheck") !== "false";
  }

  function setAutoUpdateCheckEnabled(on) {
    localStorage.setItem("dk.updates.autoCheck", on ? "true" : "false");
  }

  function redrawUpdatesIfOpen() {
    if (SETTINGS_MODAL && (SETTINGS_MODAL.section === "updates" || SETTINGS_MODAL.section === "about")) {
      renderSettingsContent();
    }
  }

  async function loadUpdaterStatus() {
    try {
      UPD.status = await invoke("get_updater_status");
      if (UPD.status && UPD.status.currentVersion && !appVersion) {
        appVersion = UPD.status.currentVersion;
      }
    } catch {
      // Non-fatal: UI falls back to appVersion and manual release URL.
    }
    redrawUpdatesIfOpen();
  }

  let updateChecked = false;
  let updateBusy = false;

  async function installUpdate() {
    if (UPD.phase === "installing") return;
    if (S.me && !(await leaveDraft())) return;
    UPD.phase = "installing";
    UPD.error = null;
    redrawUpdatesIfOpen();
    toast("Downloading the update…");
    try {
      await invoke("install_update");
    } catch (err) {
      UPD.phase = "error";
      UPD.error = errText(err);
      redrawUpdatesIfOpen();
      toast(UPD.error, "error");
    }
  }

  async function checkForUpdates(manual) {
    if (updateBusy || UPD.phase === "installing") return;
    updateBusy = true;
    UPD.phase = "checking";
    UPD.error = null;
    redrawUpdatesIfOpen();
    try {
      const info = await invoke("check_update");
      UPD.checkedAt = new Date();
      if (!info) {
        if (UPD.status && UPD.status.debugBuild) {
          UPD.phase = "idle";
          UPD.info = null;
          redrawUpdatesIfOpen();
          if (manual) toast("Auto-update is disabled in development builds.");
          return;
        }
        if (UPD.status && !UPD.status.configured) {
          UPD.phase = "idle";
          UPD.info = null;
          redrawUpdatesIfOpen();
          if (manual) toast("Auto-update is not configured for this build.");
          return;
        }
        UPD.phase = "up_to_date";
        UPD.info = null;
        redrawUpdatesIfOpen();
        if (manual) toast("You are on the latest version.");
        return;
      }
      UPD.phase = "available";
      UPD.info = info;
      redrawUpdatesIfOpen();
      if (manual) {
        if (!SETTINGS_MODAL || SETTINGS_MODAL.section !== "updates") {
          openSettings("updates");
        }
      } else {
        const notes = info.notes ? `\n\n${info.notes}` : "";
        const ok = await confirmAction(
          `Dakiya ${info.version} is available (you have ${info.currentVersion}).${notes}\n\nThe app restarts to finish the update.`,
          "Update and restart",
        );
        if (ok) await installUpdate();
      }
    } catch (err) {
      UPD.checkedAt = new Date();
      UPD.phase = "error";
      UPD.error = errText(err);
      redrawUpdatesIfOpen();
      // Automatic checks stay quiet (for example when offline); a manual check says what failed.
      if (manual) toast(UPD.error, "error");
    } finally {
      updateBusy = false;
    }
  }

  async function enterApp(me) {
    S.me = me;
    // Feedback belongs to the account: never carry one person's tickets over to the next.
    S.fb = null;
    S.an = null;
    if (S.page === "feedback" || S.page === "fbticket" || S.page === "analytics") S.page = "request";
    localStorage.setItem("dk.lastUser", me.username);
    setWindowTitle(me);
    setBooting(true);
    showApp();
    // The tab strip comes straight from what was saved on this computer, before the server answers.
    const early = loadLastPlace();
    if (early.workspace) S.tabs = loadTabs(early.workspace).tabs;
    renderTabs();
    renderSidebar();
    renderSelectors();
    if (me.must_change_password) {
      setBooting(false);
      if (!(await forcePasswordChange())) return;
      setBooting(true);
    }
    if (!updateChecked) {
      updateChecked = true;
      if (isAutoUpdateCheckEnabled()) {
        setTimeout(() => checkForUpdates(false), 3000);
      }
    }
    const last = loadLastPlace();
    refreshMcpStatus(true).catch(() => {});
    try {
      await loadWorkspaces(last.workspace);
      await returnToLastPlace(last);
    } catch (err) {
      toast(errText(err), "error");
    } finally {
      setBooting(false);
      renderAll();
    }
  }

  // ---------- Last place (workspace, collection, request), per user on this machine ----------

  function lastPlaceKey() {
    return S.me ? `dk.last.${S.me.username}` : null;
  }

  function loadLastPlace() {
    try {
      return JSON.parse(localStorage.getItem(lastPlaceKey()) || "{}") || {};
    } catch {
      return {};
    }
  }

  function saveLastPlace() {
    const key = lastPlaceKey();
    if (!key) return;
    localStorage.setItem(
      key,
      JSON.stringify({
        workspace: S.workspace ? S.workspace.id : null,
        collection: S.collection ? S.collection.id : null,
        request: S.draft ? S.draft.id : null,
        // The page tab in front (environments, settings, feedback...), if any.
        reqTab: S.reqTab,
        resTab: S.resTab,
        page: S.tabs.some((t) => t.id === pageTabOf(S.page)) ? pageTabOf(S.page) : null,
        environment: S.environment ? S.environment.id : null,
      }),
    );
  }

  async function returnToLastPlace(last) {
    if (!S.workspace || S.workspace.id !== last.workspace) return;
    if (last.collection && S.collections.some((c) => c.id === last.collection)) {
      if (!S.collection || S.collection.id !== last.collection) await selectCollection(last.collection);
    }
    if (last.environment) {
      S.environment = S.environments.find((e) => e.id === last.environment) || null;
      await loadEnvVars();
    }
    const request = S.requests.find((r) => r.id === last.request);
    if (request) {
      if (request.folder) revealFolder(request.folder);
      openRequest(request);
      // Stay on the same Params/Headers/Body/Auth tab (and Body/Headers of the response) after a reload.
      if (REQUEST_TABS.includes(last.reqTab)) S.reqTab = last.reqTab;
      if (RESPONSE_TABS.includes(last.resTab)) S.resTab = last.resTab;
    }
    renderAll();
    // Back to the page tab that was in front (a reload or restart): the tabs are already there.
    if (last.page && S.tabs.some((t) => t.id === last.page) && pageDef(last.page)) {
      try {
        await pageDef(last.page).open();
      } catch (err) {
        toast(errText(err), "error");
      }
    }
  }

  init();
})();
