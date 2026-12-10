(() => {
  "use strict";

  const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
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
  const RESPONSE_TABS = ["Body", "Headers"];
  const MASK = "********";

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
    sun: "M8 5.25a2.75 2.75 0 1 0 0 5.5a2.75 2.75 0 1 0 0-5.5zM8 1.5V3M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.06 1.06M11.54 11.54l1.06 1.06M3.4 12.6l1.06-1.06M11.54 4.46l1.06-1.06",
    moon: "M13.25 9.75A5.5 5.5 0 0 1 6.25 2.75a5.5 5.5 0 1 0 7 7z",
    copy: "M5.75 5.75h7.5v7.5h-7.5zM3.25 10.25h-.5v-7.5h7.5v.5",
    check: "M3 8.5l3 3 7-7",
    wrap: "M2.5 4h11M2.5 8h9a2 2 0 0 1 0 4H8.5M10 10.5L8.5 12l1.5 1.5M2.5 12h3",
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

  // Calls the Fiberline backend through the Rust proxy (which holds the session cookie).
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

  function errText(err) {
    if (typeof err === "string") return err;
    return (err && err.message) || String(err);
  }

  let toastTimer;
  function toast(message, kind = "info") {
    const node = $("toast");
    node.textContent = message;
    node.className = `toast ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.add("hidden"), 3500);
  }

  // Runs an async action and shows any error as a toast.
  function run(fn) {
    Promise.resolve()
      .then(fn)
      .catch((err) => toast(errText(err), "error"));
  }

  // ---------- Dialogs ----------

  function showDialog(title, content, onClose) {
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
      if (e.target === backdrop) close();
    });
    backdrop.append(
      el(
        "div",
        { class: "dialog", role: "dialog", "aria-label": title },
        el(
          "div",
          { class: "dialog-head" },
          el("strong", {}, title),
          el("button", { class: "icon-btn", type: "button", title: "Close", onclick: close }, "×"),
        ),
        content,
      ),
    );
    $("dialog-root").append(backdrop);
    return { close };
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
      showMenu(e.clientX, e.clientY, [{ label: "Copy", action: () => copyText(selected) }]);
    } else if (S.me && S.workspace && e.target.closest && e.target.closest(".sidebar")) {
      showMenu(e.clientX, e.clientY, [{ label: "New…", action: openNewDialog }]);
    } else {
      closePopover();
    }
  }

  async function copyText(text) {
    await navigator.clipboard.writeText(text);
    toast("Copied", "ok");
  }

  // ---------- Permissions ----------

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
  async function refreshShares() {
    if (!S.me || !S.workspaces || S.sending || Date.now() - lastShareRefresh < 20000) return;
    lastShareRefresh = Date.now();
    const list = await api("GET", "/api/workspaces/");
    S.workspaces = list;
    if (S.workspace) {
      const fresh = list.find((w) => w.id === S.workspace.id);
      if (!fresh) return renderAll();
      S.workspace = fresh;
      await refreshCollections();
    }
    renderAll();
  }
  window.addEventListener("focus", () => refreshShares().catch(() => {}));

  async function loadWorkspaces(preferId) {
    S.workspaces = await api("GET", "/api/workspaces/");
    const pick = S.workspaces.find((w) => w.id === preferId) || S.workspaces[0] || null;
    await selectWorkspace(pick ? pick.id : null);
    renderAll();
  }

  async function selectWorkspace(id) {
    if (!(await leaveDraft())) return;
    S.workspace = S.workspaces.find((w) => w.id === id) || null;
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
    if (collections.length) await selectCollection(collections[0].id);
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
      return new Set(JSON.parse(localStorage.getItem(`fl.expanded.${collectionId}`) || "[]"));
    } catch {
      return new Set();
    }
  }

  function setExpanded(key, open) {
    if (open) S.expanded.add(key);
    else S.expanded.delete(key);
    if (S.collection) {
      localStorage.setItem(`fl.expanded.${S.collection.id}`, JSON.stringify([...S.expanded]));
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
    renderHeader();
    renderSaveState();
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
    // Nothing of the previous account stays on screen or in memory.
    S.admin = null;
    S.response = null;
    S.savedView = null;
    S.lastSent = null;
    S.page = "request";
    responseView = null;
    // The log may hold another account's requests and responses.
    clearConsole();
    toggleConsole(false);
    closePopover();
    renderTitlebar();
    setWindowTitle(null);
    run(renderRememberedAccounts);
    $("app-view").classList.add("hidden");
    $("login-view").classList.remove("hidden");
    $("login-pass").value = "";
  }

  function showApp() {
    $("login-view").classList.add("hidden");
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
    await refreshCollections();
    if (wasOpen) await selectCollection(S.collections[0] ? S.collections[0].id : null);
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
      row.folder = saved.folder;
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

  function openRequest(request) {
    S.page = "request";
    S.draft = fromApi(request);
    S.savedView = null;
    S.response = null;
    S.lastSent = null;
    S.dirty = false;
    S.saveError = false;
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
                },
                o.create ? el("span", { class: "picker-plus" }, "+") : null,
                el("span", { class: "grow-text" }, o.label),
                o.shared ? el("span", { class: "share-tag" }, "Shared with you") : null,
                o.current ? el("span", { class: "picker-check" }, "✓") : null,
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

    const rect = anchor.getBoundingClientRect();
    const node = el("div", { class: "picker" }, input, list);
    node.style.width = `${Math.max(rect.width, 260)}px`;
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

  function substitute(text, map) {
    return String(text ?? "").replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (match, key) => {
      if (!Object.prototype.hasOwnProperty.call(map, key)) return match;
      // The server masks secrets for viewers. Stop rather than send the mask as the credential.
      if (map[key] === MASK) throw new Error(`Secret "${key}" needs editor access to send.`);
      return map[key];
    });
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
    const rows = (list) => list.map((r) => ({ ...r, key: substitute(r.key, map), value: substitute(r.value, map) }));
    return {
      ...d,
      url: substitute(d.url, map),
      params: rows(d.params),
      headers: rows(d.headers),
      bodyRaw: substitute(d.bodyRaw, map),
      bodyFields: rows(d.bodyFields),
      auth: {
        token: substitute(d.auth.token, map),
        username: substitute(d.auth.username, map),
        password: substitute(d.auth.password, map),
      },
    };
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
    if (S.page !== "env" && !(await leaveDraft())) return;
    S.page = "env";
    S.envScope = scope || (envScopeValid(S.envScope) ? S.envScope : defaultEnvScope());
    await loadEnvPageVars();
    renderAll();
  }

  function closeEnvironmentsPage() {
    S.page = "request";
    S.renaming = null;
    renderAll();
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
        el("button", { class: "btn-secondary btn-small", type: "button", onclick: closeEnvironmentsPage }, "Back to requests"),
      ),
      el("div", { class: "env-layout" }, list, detail),
    );
  }

  function varTable({ rows, scopeKey, scopeId, canEdit, redraw, reload }) {
    const path = "/api/variables/";
    const changed = () => run(async () => {
      await reload();
      redraw();
    });

    const rowNodes = rows.map((v) =>
      el(
        "div",
        { class: "var-row" },
        el("input", {
          class: "kv-input",
          value: v.key,
          disabled: !canEdit,
          spellcheck: false,
          onchange: (e) => run(async () => {
            await api("PATCH", `${path}${v.id}/`, { key: e.target.value.trim() });
            changed();
          }),
        }),
        el("input", {
          class: "kv-input",
          type: v.is_secret ? "password" : "text",
          value: v.value,
          disabled: !canEdit,
          spellcheck: false,
          autocomplete: "off",
          onchange: (e) => run(async () => {
            await api("PATCH", `${path}${v.id}/`, { value: e.target.value });
            changed();
          }),
        }),
        el("label", { class: "secret-toggle" },
          el("input", {
            type: "checkbox",
            checked: v.is_secret,
            disabled: !canEdit,
            onchange: (e) => run(async () => {
              await api("PATCH", `${path}${v.id}/`, { is_secret: e.target.checked });
              changed();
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
            onclick: () => run(async () => {
              if (!(await confirmAction(`Delete variable "${v.key}"?`))) return;
              await api("DELETE", `${path}${v.id}/`);
              changed();
            }),
          },
          "×",
        ),
      ),
    );

    const keyInput = el("input", { class: "kv-input", placeholder: "key", spellcheck: false, disabled: !canEdit });
    const valueInput = el("input", { class: "kv-input", placeholder: "value", spellcheck: false, autocomplete: "off", disabled: !canEdit });
    const secret = el("input", { type: "checkbox", disabled: !canEdit });
    const addForm = el(
      "form",
      {
        class: "var-row var-add",
        onsubmit: (e) => {
          e.preventDefault();
          run(async () => {
            const key = keyInput.value.trim();
            if (!key) return;
            await api("POST", path, { [scopeKey]: scopeId, key, value: valueInput.value, is_secret: secret.checked });
            keyInput.value = "";
            valueInput.value = "";
            secret.checked = false;
            changed();
          });
        },
      },
      keyInput,
      valueInput,
      el("label", { class: "secret-toggle" }, secret, "secret"),
      el("button", { class: "btn-secondary", type: "submit", disabled: !canEdit }, "Add"),
    );

    return el("div", { class: "var-table" }, rowNodes, addForm);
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

  // Formats JSON text. {{variables}} outside strings are allowed, as in Postman.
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
    JSON.parse(masked); // Throws with a readable message when the body is not valid JSON.

    let out = "";
    let depth = 0;
    inStr = false;
    esc = false;
    const newline = () => "\n" + "  ".repeat(depth);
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
  function createCodeEditor({ value, readOnly, onChange = () => {}, placeholder = "", label = "Request body", vars = true }) {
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
    const prevBtn = el("button", { class: "find-btn", type: "button", title: "Previous match (Shift+Enter)" }, "↑");
    const nextBtn = el("button", { class: "find-btn", type: "button", title: "Next match (Enter)" }, "↓");
    const closeBtn = el("button", { class: "find-btn", type: "button", title: "Close (Esc)" }, "×");
    const replaceOne = el("button", { class: "find-btn wide", type: "button", title: "Replace (Enter)" }, "Replace");
    const replaceAll = el("button", { class: "find-btn wide", type: "button", title: "Replace all (Ctrl+Alt+Enter)" }, "All");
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
                const pretty = beautifyJson(textarea.value);
                if (pretty !== textarea.value) replaceRange(textarea, 0, textarea.value.length, pretty);
              } catch (err) {
                toast(`Cannot beautify: ${errText(err)}`, "error");
              }
            },
          },
          "Beautify",
        );

    const wrapKey = `fl.wrap.${label}`;
    let wrapOn = localStorage.getItem(wrapKey) === "1";
    const wrapBtn = el("button", { class: "code-icon", type: "button", title: "Word wrap", "aria-label": "Word wrap" }, icon("wrap"));
    const tools = el("div", { class: "code-tools" }, wrapBtn, beautify);
    const area = el("div", { class: "code-area" }, gutter, el("div", { class: "code-scroll" }, layer, textarea), tools);
    const root = el("div", { class: "code-editor" }, findBar, area);

    function drawGutter() {
      const lines = textarea.value.split("\n").length;
      if (gutter.childElementCount === lines) return;
      gutter.replaceChildren(...Array.from({ length: lines }, (_, i) => el("div", {}, String(i + 1))));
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

      const syn = rich ? syntaxRanges(text) : [];
      const varList = vars && text.length <= 1000000 ? varRanges(text, varLookup(), 5000) : [];
      const finds = find.open
        ? find.matches.map((start, i) => ({ start, end: start + find.query.length, current: i === find.current }))
        : [];
      if (!syn.length && !varList.length && !finds.length && !rich) {
        layer.replaceChildren();
        syncGutterHeights();
        return;
      }
      const lines = [];
      let line = el("div", { class: "code-line" });
      sweepRanges(text, [syn, varList, finds], (a, b, [sy, v, f]) => {
        const cls = [];
        if (sy) cls.push(sy.cls);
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
      layer.replaceChildren(...lines);
      syncGutterHeights();
      syncScroll();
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
    textarea.addEventListener("keydown", (e) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === "f") {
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

  async function openWorkspaceSettings() {
    if (!S.workspace || S.workspace.shared_only) return toast("Open a workspace first.", "error");
    if (S.page === "request" && !(await leaveDraft())) return;
    S.page = "wsettings";
    S.wsPage = S.wsPage || { query: "", filter: "all", selected: new Set(), busy: false };
    S.wsPage.selected = new Set();
    renderAll();
    try {
      S.workspaces = await api("GET", "/api/workspaces/");
      const fresh = S.workspaces.find((w) => w.id === S.workspace.id);
      if (fresh) S.workspace = fresh;
    } catch (err) {
      toast(errText(err), "error");
    }
    renderWorkspaceSettings();
  }

  function closeWorkspaceSettings() {
    S.page = "request";
    renderAll();
  }

  async function setVisibility(ids, visibility) {
    const W = S.wsPage;
    W.busy = true;
    renderWorkspaceSettings();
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
      el("div", { class: "seg-group", role: "group", "aria-label": "Visibility" }, segment("private", "Private"), segment("public", "Public")),
      el("p", { class: "muted" }, VISIBILITY_HELP[ws.visibility]),
      isOwner ? null : el("p", { class: "muted" }, "Only a workspace admin can change this."),
      el(
        "div",
        { class: "row-actions" },
        el("button", { class: "btn-secondary btn-small", type: "button", onclick: () => openShare("workspace") }, "Share with people…"),
      ),
    );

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
        renderWorkspaceSettings();
        const again = $("wsettings-page").querySelector(".admin-search");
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
          renderWorkspaceSettings();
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
        renderWorkspaceSettings();
      },
    });
    const row = (w) =>
      el(
        "div",
        { class: "admin-row ws-row", role: "row" },
        el("input", {
          type: "checkbox",
          class: "kv-check",
          "aria-label": `Select ${w.name}`,
          checked: W.selected.has(w.id),
          disabled: w.role !== "admin",
          title: w.role === "admin" ? "" : "Only a workspace admin can change this.",
          onchange: (e) => {
            if (e.target.checked) W.selected.add(w.id);
            else W.selected.delete(w.id);
            renderWorkspaceSettings();
          },
        }),
        el("span", { title: w.name }, w.name),
        el("span", { class: "status-pill " + (w.visibility === "public" ? "on" : "off") }, w.visibility === "public" ? "Public" : "Private"),
        el("span", { class: "muted" }, ROLE_NAMES[w.role] || "None"),
      );
    const table = el(
      "div",
      { class: "admin-table", role: "table" },
      el(
        "div",
        { class: "admin-row ws-row admin-head", role: "row" },
        allBox,
        ...["Workspace", "Visibility", "Your role"].map((t) => el("span", { role: "columnheader" }, t)),
      ),
      ...shown.map(row),
      shown.length ? null : el("p", { class: "muted admin-empty" }, "No workspace matches."),
    );

    page.replaceChildren(
      el(
        "div",
        { class: "env-page-head" },
        el("h2", {}, "Workspace settings"),
        el("div", { class: "row-actions" }, el("button", { class: "btn-secondary btn-small", type: "button", onclick: closeWorkspaceSettings }, "Back to requests")),
      ),
      el(
        "div",
        { class: "admin-body" },
        current,
        el("h3", { class: "ws-heading" }, "All workspaces"),
        el(
          "div",
          { class: "admin-toolbar" },
          search,
          filter,
          el("span", { class: "muted" }, `${publicCount} public of ${listed.length}`),
          el("span", { class: "grow-text" }),
          bulk("public", "Make public"),
          bulk("private", "Make private"),
        ),
        table,
      ),
    );
  }

  // ---------- Users and roles (admins only) ----------

  const ROLE_NAMES = { admin: "Admin", editor: "Editor", viewer: "Viewer" };
  const ROLE_HELP = {
    admin: "Manages users and can see every workspace shared with them.",
    editor: "Creates and edits workspaces, collections and requests.",
    viewer: "Reads what is shared with them; cannot edit.",
  };
  const AUDIT_TEXT = {
    "user.create": "created user",
    "user.update": "changed user",
    "user.delete": "deleted user",
    "user.reset_password": "reset the password of",
    "workspace.visibility": "changed visibility of",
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
    if (!isAdmin()) return toast("Only Fiberline admins can manage users.", "error");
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
        el("button", { class: "btn-primary btn-small", type: "button", onclick: () => run(openAddUser) }, "+ Add user"),
        el("button", { class: "btn-secondary btn-small", type: "button", onclick: closeAdminPage }, "Back to requests"),
      ),
    );

    let body;
    if (A.error) body = el("p", { class: "error-text" }, A.error);
    else if (!A.loaded) body = el("p", { class: "muted" }, "Loading…");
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
        `Disable ${u.display_name || u.username}? They are signed out of Fiberline within a minute and cannot sign in until enabled again. Their work stays.`,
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
        el("p", {}, `Temporary password for ${username}. It is shown only now. Share it privately; they should change it from the account menu after signing in.`),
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
  function openChangePassword() {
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
              dlg.close();
              toast("Password changed. Use it the next time you sign in.");
            })
            .catch((err) => fail(errText(err)));
        },
      },
      labelled("Current password", current),
      labelled("New password", next),
      el("span", { class: "muted field-help" }, "At least 12 characters."),
      labelled("Repeat new password", again),
      error,
      el(
        "div",
        { class: "dialog-actions" },
        el("button", { class: "btn-secondary", type: "button", onclick: () => dlg.close() }, "Cancel"),
        submit,
      ),
    );
    dlg = showDialog("Change password", form);
    current.focus();
  }

  function renderAll() {
    saveLastPlace();
    $("env-page").classList.toggle("hidden", S.page !== "env");
    $("admin-page").classList.toggle("hidden", S.page !== "admin");
    $("wsettings-page").classList.toggle("hidden", S.page !== "wsettings");
    $("request-view").classList.toggle("hidden", S.page !== "request");
    renderEnvPage();
    renderAdminPage();
    renderWorkspaceSettings();
    renderSidebar();
    renderHeader();
    renderSelectors();
    renderRequestBar();
    renderRequestPanel();
    renderResponse();
    renderSnippet();
    renderNotes();
    renderSaveState();
    renderTitlebar();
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
      renaming ? { class: "tree-row collection-row renaming" } : {
        class: "tree-row collection-row" + (current ? " current" : ""),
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
          { label: "Share…", action: () => shareCollection(c) },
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
      renaming ? { class: "tree-row folder-row renaming" } : {
        class: "tree-row folder-row",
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
          "span",
          {
            class: "chev-btn",
            title: open ? "Hide saved responses" : "Show saved responses",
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
    const row = el(
      renaming ? "div" : "button",
      renaming ? { class: "tree-row request-item renaming" } : {
        class: "tree-row request-item" + (active ? " active" : ""),
        onkeydown: (e) => {
          if (e.key === "F2" && edit) renameRequest(r);
        },
        type: "button",
        title: r.name,
        onclick: () => run(() => goToRequest(r)),
        oncontextmenu: withMenu(() => [
          { label: "Open", action: () => goToRequest(r) },
          "-",
          { label: "Rename", disabled: !edit, action: () => renameRequest(r) },
          { label: "Duplicate", disabled: !edit, action: () => duplicateRequest(r) },
          { label: "Move to collection root", disabled: !edit || !r.folder, action: () => moveRequest(r.id, null) },
          { label: "Delete", danger: true, disabled: !edit, action: () => deleteRequest(r) },
        ]),
      },
      toggle,
      el("span", { class: `method-tag m-${r.method}` }, r.method === "DELETE" ? "DEL" : r.method === "OPTIONS" ? "OPT" : r.method),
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
              isRenaming("saved", x.id) ? { class: "tree-row saved-item renaming" } : {
                class: "tree-row saved-item" + (current ? " active" : ""),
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

  function renderHeader() {
    // Each part is cut with an ellipsis on its own, so one long name cannot push the others out.
    const parts = [
      { text: S.workspace ? S.workspace.name : "—" },
      { text: S.collection ? S.collection.name : "—" },
    ];
    if (S.draft) parts.push({ text: S.draft.name, strong: !S.savedView });
    if (S.savedView) parts.push({ text: S.savedView.name, strong: true });
    const nodes = [];
    parts.forEach((part, i) => {
      if (i) nodes.push(el("span", { class: "crumb-sep" }, "/"));
      nodes.push(el(part.strong ? "strong" : "span", { class: "crumb", title: part.text }, part.text));
    });
    $("breadcrumb").replaceChildren(...nodes);
  }


  function renderSelectors() {
    $("workspace-name").textContent = S.workspace ? S.workspace.name : "Choose or create a workspace";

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
    $("new-btn").disabled = !S.workspace;
    $("vars-btn").disabled = !S.workspace;

    $("send").disabled = S.sending || !d || !!S.savedView;
    $("send").textContent = S.sending ? "Sending…" : "Send";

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

  function kvTable(rows, addLabel, opts = {}) {
    const ro = viewRO();
    const table = el("div", { class: "kv" });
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
            oninput: (e) => {
              row.value = e.target.value;
              changed();
            },
          }));
      table.append(
        el(
          "div",
          { class: opts.files ? "kv-row kv-row-form" : "kv-row" },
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
                renderRequestPanel();
                changed();
              },
            },
            "×",
          ),
        ),
      );
    });
    if (!ro) {
      table.append(
        el(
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
      );
    } else if (!rows.length) {
      table.append(el("p", { class: "muted" }, "None."));
    }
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
    if (d.bodyType === "raw") {
      editor = createCodeEditor({
        value: d.bodyRaw,
        readOnly: ro,
        placeholder: '{ "key": "value" }',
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
    return el("div", { class: "body-panel" }, select, editor);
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
    $("response-tabs").replaceChildren(
      ...RESPONSE_TABS.map((t) =>
        el(
          "button",
          {
            class: "tab" + (t === S.resTab ? " active" : ""),
            type: "button",
            role: "tab",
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

    if (!r) {
      meta.replaceChildren();
      body.replaceChildren(el("p", { class: "placeholder" }, "Send a request to see the response."));
      return;
    }
    if (r.error) {
      const f = r.failure || {};
      meta.replaceChildren(el("span", { class: "status s-err" }, f.kind ? `${f.kind} error` : "Error"));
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
            el("button", { class: "btn-link", type: "button", onclick: () => toggleConsole(true) }, "Show details in the console"),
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
    const copyLabel = S.resTab === "Headers" ? "Copy headers" : "Copy response body";
    const copyBtn = el("button", { class: "icon-btn copy-btn", type: "button", title: copyLabel, "aria-label": copyLabel }, icon("copy"));
    copyBtn.addEventListener("click", () =>
      run(async () => {
        const text = S.resTab === "Headers" ? r.headers.map((h) => `${h.key}: ${h.value}`).join("\n") : responseText(r);
        await copyText(text);
        copyBtn.replaceChildren(icon("check"));
        setTimeout(() => copyBtn.replaceChildren(icon("copy")), 1200);
        toast(S.resTab === "Headers" ? "Headers copied" : "Response copied", "ok");
      }),
    );
    meta.append(copyBtn);
    if (canSave) {
      meta.append(
        el("button", { class: "btn-secondary btn-small", type: "button", onclick: () => run(saveResponse) }, "Save response"),
      );
    }

    body.classList.toggle("code-host", S.resTab !== "Headers" && !!r.body);
    if (S.resTab === "Headers") {
      body.replaceChildren(
        el(
          "table",
          { class: "headers-table" },
          r.headers.map((h) => el("tr", {}, el("th", {}, h.key), el("td", {}, h.value))),
        ),
      );
    } else if (!r.body) {
      body.replaceChildren(el("p", { class: "placeholder" }, "(empty body)"));
    } else {
      // Kept while the same response is shown, so scroll, caret and search survive re-renders.
      if (!responseView || responseView.r !== r) {
        responseView = { r, node: createCodeEditor({ value: responseText(r), readOnly: true, label: "Response body", vars: false }) };
      }
      if (body.firstChild !== responseView.node) body.replaceChildren(responseView.node);
    }
  }

  let responseView = null;

  // JSON is re-indented without parsing values, so large numbers stay exact.
  function responseText(r) {
    if (r.prettyBody === undefined) {
      try {
        r.prettyBody = beautifyJson(r.body);
      } catch {
        r.prettyBody = r.body;
      }
    }
    return r.prettyBody;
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

  function buildRequest(d) {
    let url;
    try {
      url = new URL(d.url.trim());
    } catch {
      throw new Error("Enter a full URL, including http:// or https://.");
    }
    for (const p of d.params) {
      if (p.enabled !== false && p.key && p.key.trim()) url.searchParams.append(p.key.trim(), p.value || "");
    }

    const headers = d.headers
      .filter((h) => h.enabled !== false && h.key && h.key.trim())
      .map((h) => ({ key: h.key.trim(), value: h.value || "" }));
    const hasHeader = (name) => headers.some((h) => h.key.toLowerCase() === name);

    if (d.authType === "bearer" && d.auth.token) {
      headers.push({ key: "Authorization", value: `Bearer ${d.auth.token}` });
    } else if (d.authType === "basic") {
      headers.push({ key: "Authorization", value: `Basic ${utf8ToBase64(`${d.auth.username}:${d.auth.password}`)}` });
    }

    let body = null;
    if (d.bodyType === "raw") {
      body = d.bodyRaw;
      if (body && !hasHeader("content-type")) headers.push({ key: "Content-Type", value: "application/json" });
    } else if (d.bodyType === "x-www-form-urlencoded") {
      const params = new URLSearchParams();
      for (const f of d.bodyFields) {
        if (f.enabled !== false && f.type !== "file" && f.key && f.key.trim()) params.append(f.key.trim(), f.value || "");
      }
      body = params.toString();
      if (body && !hasHeader("content-type")) {
        headers.push({ key: "Content-Type", value: "application/x-www-form-urlencoded" });
      }
    } else if (d.bodyType === "form-data") {
      const form = [];
      for (const f of d.bodyFields) {
        if (f.enabled === false || !f.key || !f.key.trim()) continue;
        if (f.type === "file") {
          if (!f.src) throw new Error(`Choose a file for the form field "${f.key.trim()}".`);
          form.push({ key: f.key.trim(), value: "", kind: "file", src: f.src });
        } else {
          form.push({ key: f.key.trim(), value: f.value || "", kind: "text", src: "" });
        }
      }
      // Content-Type with the boundary is set when the body is built.
      return { method: d.method, url: url.toString(), headers, body: null, form };
    } else if (d.bodyType === "binary") {
      const f = d.bodyFields.find((r) => r.type === "file");
      if (!f || !f.src) throw new Error("Choose a file for the binary body.");
      return { method: d.method, url: url.toString(), headers, body: null, file: f.src };
    }

    return { method: d.method, url: url.toString(), headers, body };
  }

  function utf8ToBase64(text) {
    return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
  }

  // A failure from send_request is an object (kind, hint, causes, what was sent); anything
  // else (for example a missing variable) becomes the same shape.
  function asFailure(err, kind = "Error") {
    if (err && typeof err === "object" && typeof err.message === "string" && err.kind) return err;
    return { message: errText(err), kind, hint: null, causes: [], sent: null, redirects: [], durationMs: 0 };
  }

  // ---------- Certificate exceptions ----------
  // Hosts whose certificate errors are ignored, as Postman's "SSL certificate verification" off,
  // but per host. Kept on this computer only, so a shared request cannot turn checks off.

  const TLS_KEY = "fl.tls.ignoreHosts";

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
    const body = el("div", { class: "dialog-body" });
    const dlg = showDialog("Certificate exceptions", body);
    const draw = () => {
      const hosts = tlsIgnoredHosts();
      body.replaceChildren(
        el("p", { class: "muted" }, "Certificate errors are ignored for these hosts on this computer. Add one from a request's TLS error."),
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
                      class: "btn-danger-quiet",
                      type: "button",
                      onclick: () => {
                        setTlsIgnoredHosts(tlsIgnoredHosts().filter((x) => x !== h));
                        draw();
                      },
                    },
                    "Remove",
                  ),
                ),
              ),
            )
          : el("p", {}, "None. Every certificate is checked."),
        el("div", { class: "dialog-actions" }, el("button", { class: "btn-secondary", type: "button", onclick: () => dlg.close() }, "Close")),
      );
    };
    draw();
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
    renderRequestBar();
    try {
      // Sent by the Rust side without Fiberline's session, so the API under test never sees it.
      S.response = await invoke("send_request", { input: request });
      entry.response = S.response;
    } catch (err) {
      entry.error = asFailure(err);
      S.response = { error: entry.error.message, failure: entry.error };
    } finally {
      S.sending = false;
      logConsole(entry);
      renderRequestBar();
      renderResponse();
    }
  }

  // ---------- Code snippets ----------
  //
  // A sidebar with the current request as cURL, Node.js, Python or Bash (snippets.js). It is built
  // from the same request the Send button builds, so it matches what goes out. Secret variables and
  // Auth credentials show as YOUR_... placeholders unless "Include secret values" is ticked; that
  // choice is not remembered, so it is off again the next time the app starts.

  const SNIP = {
    open: localStorage.getItem("fl.snip.open") === "1",
    lang: localStorage.getItem("fl.snip.lang") || "curl",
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
    const langs = window.FiberlineSnippets.LANGUAGES;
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
          localStorage.setItem("fl.snip.lang", SNIP.lang);
          renderSnippet();
        },
      },
      langs.map((l) => el("option", { value: l.id, selected: l.id === SNIP.lang }, l.label)),
    );
    const copy = el(
      "button",
      {
        class: "btn-secondary btn-small",
        type: "button",
        title: "Copy the snippet",
        onclick: () => {
          if (SNIP.code) copyText(SNIP.code).catch((err) => toast(errText(err), "error"));
        },
      },
      icon("copy"),
      " Copy",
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
      el("div", { class: "snip-head" }, el("strong", { class: "grow-text" }, "Code snippet"), close),
      el("div", { class: "snip-tools" }, select, el("span", { class: "grow" }), copy),
      SNIP.codeBox,
      el("label", { class: "secret-toggle snip-secrets" }, secrets, "Include secret values"),
      SNIP.note,
    );
  }

  function setSnippetOpen(open) {
    SNIP.open = open;
    localStorage.setItem("fl.snip.open", open ? "1" : "0");
    renderSnippet();
  }

  function renderSnippet() {
    const draft = S.page === "request" ? activeDraft() : null;
    const show = SNIP.open && !!draft;
    $("code-btn").setAttribute("aria-pressed", String(SNIP.open));
    $("code-btn").classList.toggle("on", SNIP.open);
    $("snippet-panel").classList.toggle("hidden", !show);
    $("app-view").classList.toggle("snip-open", show);
    if (!show) return;
    mountSnippet();

    let code = "";
    let problem = "";
    try {
      code = window.FiberlineSnippets.generate(SNIP.lang, snippetRequest(draft));
    } catch (err) {
      problem = errText(err);
    }
    SNIP.code = code;
    const lines = code ? code.replace(/\n$/, "").split("\n") : [];
    SNIP.codeBox.replaceChildren(
      ...(problem
        ? [el("p", { class: "muted" }, problem)]
        : lines.map((line, i) => el("div", { class: "snip-line", "data-n": String(i + 1) }, line === "" ? " " : line))),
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
    filter: "",
    errorsOnly: false,
    expanded: new Set(),
    revealed: new Set(),
    unseen: 0,
    seq: 0,
    height: Math.min(Math.max(Number(localStorage.getItem("fl.console.height")) || 260, 120), 800),
  };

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

  function toggleConsole(force) {
    CON.open = typeof force === "boolean" ? force : !CON.open;
    if (CON.open) CON.unseen = 0;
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
            el("strong", {}, `${err.kind} error`),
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

  function renderConsole() {
    const panel = $("console-panel");
    const btn = $("console-btn");
    const badge = $("console-badge");
    btn.classList.toggle("on", CON.open);
    btn.setAttribute("aria-pressed", String(CON.open));
    badge.textContent = CON.unseen > 99 ? "99+" : String(CON.unseen);
    badge.classList.toggle("hidden", !CON.unseen);
    panel.classList.toggle("hidden", !CON.open);
    if (!CON.open) {
      panel.replaceChildren();
      return;
    }
    panel.style.setProperty("--console-h", `${CON.height}px`);

    const q = CON.filter.trim().toLowerCase();
    const rows = CON.entries.filter(
      (e) =>
        (!CON.errorsOnly || entryFailed(e)) &&
        (!q || `${e.method} ${e.url} ${e.name || ""} ${e.error ? e.error.message : ""}`.toLowerCase().includes(q)),
    );
    const list = panel.querySelector(".con-list");
    const keepScroll = list ? list.scrollTop : null;
    const atBottom = list ? list.scrollTop + list.clientHeight >= list.scrollHeight - 4 : true;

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
        localStorage.setItem("fl.console.height", String(Math.round(CON.height)));
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    });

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
        el("span", { class: "con-name" }, "Console"),
        filter,
        errorsOnly,
        el("span", { class: "muted con-count" }, `${CON.entries.length} request${CON.entries.length === 1 ? "" : "s"}`),
        el("span", { class: "grow" }),
        el("button", { class: "btn-secondary btn-small", type: "button", disabled: !CON.entries.length, onclick: clearConsole }, "Clear"),
        el("button", { class: "icon-btn", type: "button", title: "Close (Ctrl+Alt+C)", "aria-label": "Close console", onclick: () => toggleConsole(false) }, "×"),
      ),
      newList,
    );
    newList.scrollTop = atBottom ? newList.scrollHeight : keepScroll || 0;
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

  // Theme preference: "light", "dark" or "system" (follows Windows). Kept on this machine.
  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

  function themePref() {
    const value = localStorage.getItem("fl.theme");
    return ["light", "dark", "system"].includes(value) ? value : "system";
  }

  function applyTheme() {
    const pref = themePref();
    const dark = pref === "dark" || (pref === "system" && darkQuery.matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    const button = $("theme-btn");
    if (button) {
      button.replaceChildren(icon(dark ? "sun" : "moon"));
      button.title = dark ? "Switch to light mode" : "Switch to dark mode";
    }
  }

  function setTheme(pref) {
    localStorage.setItem("fl.theme", pref);
    applyTheme();
  }

  function toggleTheme() {
    setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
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
        { label: "New…", hint: "Ctrl+N", disabled: !signedIn || !S.workspace, action: openNewDialog },
        { label: "Environments and variables", disabled: !signedIn || !S.workspace, action: openEnvironmentsPage },
        { label: "Share workspace…", disabled: !signedIn || !S.workspace || S.workspace.shared_only, action: () => openShare("workspace") },
        { label: "Workspace settings", disabled: !signedIn || !S.workspace || S.workspace.shared_only, action: openWorkspaceSettings },
        { label: "Console", hint: "Ctrl+Alt+C", disabled: !signedIn, action: () => toggleConsole() },
        { label: "Certificate exceptions…", action: openTlsExceptions },
        signedIn && S.me.is_admin ? { label: "Users and roles", action: openAdminPage } : null,
        { label: "Check for updates…", action: () => checkForUpdates(true) },
        { label: appVersion ? `Fiberline ${appVersion}` : "Fiberline", disabled: true },
        "-",
        { label: "Light theme", checked: pref === "light", action: () => setTheme("light") },
        { label: "Dark theme", checked: pref === "dark", action: () => setTheme("dark") },
        { label: "Use system theme", checked: pref === "system", action: () => setTheme("system") },
        "-",
        { label: "Sign out", disabled: !signedIn, action: signOut },
        { label: "Exit", hint: "Alt+F4", action: closeWindow },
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
    const groups = me.groups || [];
    if (me.is_admin) return "Admin";
    if (groups.includes("fiberline-editors")) return "Editor";
    if (groups.includes("fiberline-viewers")) return "Viewer";
    return "Member";
  }

  function renderTitlebar() {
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
      item("Switch account…", switchAccount),
      item("Change password…", openChangePassword),
      me.is_admin ? item("Users and roles", openAdminPage) : null,
      item("Profile", () => {}, { disabled: true, hint: "Soon" }),
      el("div", { class: "menu-sep" }),
      item("Sign out", signOut, { danger: true }),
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
    if (win) win.onResized(() => run(syncMaximised));
  }

  // ---------- Accounts: several windows, one account each ----------

  // The account shows in the taskbar, so several open windows can be told apart.
  function setWindowTitle(me) {
    const win = appWindow();
    if (win && win.setTitle) run(() => win.setTitle(me ? `Fiberline · ${me.username}` : "Fiberline"));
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

  // ---------- Startup ----------

  function init() {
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

    initTitlebar();
    $("workspace-picker").onclick = openWorkspacePicker;
    $("env-select").onchange = (e) =>
      run(async () => {
        S.environment = S.environments.find((x) => x.id === Number(e.target.value)) || null;
        await loadEnvVars();
        renderAll();
      });
    $("new-btn").onclick = openNewDialog;
    $("delete-request").onclick = () => run(deleteDraft);
    $("vars-btn").onclick = () => run(() => openEnvironmentsPage());
    $("send").onclick = () => run(send);
    $("code-btn").onclick = () => setSnippetOpen(!SNIP.open);
    $("console-btn").onclick = () => toggleConsole();

    document.addEventListener("keydown", (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key === "Enter") run(send);
      if (mod && e.altKey && e.key.toLowerCase() === "c" && S.me) {
        e.preventDefault();
        toggleConsole();
      }
      if (mod && e.key.toLowerCase() === "n" && S.me) {
        e.preventDefault();
        openNewDialog();
      }
      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        run(saveDraft);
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

  let updateChecked = false;
  let updateBusy = false;

  async function checkForUpdates(manual) {
    if (updateBusy) return;
    updateBusy = true;
    try {
      const info = await invoke("check_update");
      if (!info) {
        if (manual) toast("You are on the latest version.");
        return;
      }
      const notes = info.notes ? `\n\n${info.notes}` : "";
      const ok = await confirmAction(
        `Fiberline ${info.version} is available (you have ${info.currentVersion}).${notes}\n\nThe app restarts to finish the update.`,
        "Update and restart",
      );
      if (!ok) return;
      toast("Downloading the update…");
      await invoke("install_update");
    } catch (err) {
      // Automatic checks stay quiet (for example when offline); a manual check says what failed.
      if (manual) toast(errText(err), "error");
    } finally {
      updateBusy = false;
    }
  }

  async function enterApp(me) {
    S.me = me;
    setWindowTitle(me);
    showApp();
    if (!updateChecked) {
      updateChecked = true;
      setTimeout(() => checkForUpdates(false), 3000);
    }
    const last = loadLastPlace();
    try {
      await loadWorkspaces(last.workspace);
      await returnToLastPlace(last);
    } catch (err) {
      toast(errText(err), "error");
    }
  }

  // ---------- Last place (workspace, collection, request), per user on this machine ----------

  function lastPlaceKey() {
    return S.me ? `fl.last.${S.me.username}` : null;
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
    }
    renderAll();
  }

  init();
})();
