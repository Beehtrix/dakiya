(() => {
  "use strict";

  const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
  const BODY_TYPES = {
    none: "None",
    raw: "Raw (JSON or text)",
    "x-www-form-urlencoded": "x-www-form-urlencoded",
    "form-data": "Form data",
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
  };

  const $ = (id) => document.getElementById(id);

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
    const close = () => {
      if (!backdrop.isConnected) return;
      backdrop.remove();
      if (onClose) onClose();
    };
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

  function askText(label, initial = "") {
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
          el("button", { class: "btn-primary", type: "submit" }, "Create"),
        ),
      );
      dlg = showDialog(label, form, () => finish(null));
      input.focus();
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

  // ---------- Permissions ----------

  const canEditCol = () => !!S.collection && EDIT_ROLES.includes(S.collection.role);
  const canEditWs = () => !!S.workspace && EDIT_ROLES.includes(S.workspace.role);
  const canManageWs = () => !!S.workspace && S.workspace.role === "admin";
  const canManageCol = () => !!S.collection && S.collection.role === "admin";
  const isRO = () => !canEditCol();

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
      name: "New request",
      method: "GET",
      url: "",
      params: [],
      headers: [],
      bodyType: "none",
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

  async function loadWorkspaces(preferId) {
    S.workspaces = await api("GET", "/api/workspaces/");
    const pick = S.workspaces.find((w) => w.id === preferId) || S.workspaces[0] || null;
    await selectWorkspace(pick ? pick.id : null);
    renderAll();
  }

  async function selectWorkspace(id) {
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
  }

  async function selectCollection(id) {
    S.collection = S.collections.find((c) => c.id === id) || null;
    S.folders = [];
    S.requests = [];
    S.draft = null;
    S.response = null;
    if (!S.collection) return;
    const [folders, requests] = await Promise.all([
      api("GET", `/api/folders/?collection=${id}`),
      api("GET", `/api/requests/?collection=${id}`),
    ]);
    S.folders = folders;
    S.requests = requests;
    await loadCollVars();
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
    $("app-view").classList.add("hidden");
    $("login-view").classList.remove("hidden");
    $("login-pass").value = "";
  }

  function showApp() {
    $("login-view").classList.add("hidden");
    $("app-view").classList.remove("hidden");
    $("whoami").textContent = S.me ? S.me.username : "";
  }

  // ---------- Workspace, collection, folder, request actions ----------

  async function newWorkspace() {
    const name = await askText("Workspace name");
    if (!name) return;
    const saved = await api("POST", "/api/workspaces/", { name });
    S.workspaces = await api("GET", "/api/workspaces/");
    await selectWorkspace(saved.id);
    renderAll();
  }

  async function newCollection() {
    if (!canEditWs()) throw new Error("You need editor access on this workspace to create collections.");
    const name = await askText("Collection name");
    if (!name) return;
    const saved = await api("POST", "/api/collections/", { workspace: S.workspace.id, name });
    S.collections = await api("GET", `/api/collections/?workspace=${S.workspace.id}`);
    await selectCollection(saved.id);
    renderAll();
  }

  async function newFolder() {
    if (!canEditCol()) throw new Error("You need editor access to add folders.");
    const name = await askText("Folder name");
    if (!name) return;
    const saved = await api("POST", "/api/folders/", {
      collection: S.collection.id,
      name,
      position: S.folders.length,
    });
    S.folders.push(saved);
    renderAll();
  }

  async function deleteFolder(folder) {
    const count = S.requests.filter((r) => r.folder === folder.id).length;
    const warning = count
      ? `Delete folder "${folder.name}" and its ${count} request${count === 1 ? "" : "s"}? This cannot be undone.`
      : `Delete folder "${folder.name}"?`;
    if (!(await confirmAction(warning))) return;
    await api("DELETE", `/api/folders/${folder.id}/`);
    S.folders = S.folders.filter((f) => f.id !== folder.id);
    S.requests = S.requests.filter((r) => r.folder !== folder.id);
    if (S.draft && S.draft.folder === folder.id) S.draft = null;
    renderAll();
  }

  function openRequest(request) {
    S.draft = fromApi(request);
    S.response = null;
  }

  async function newRequest() {
    if (!canEditCol()) throw new Error("You need editor access to add requests.");
    const saved = await api("POST", "/api/requests/", toApi(blankDraft()));
    upsertRequest(saved);
    openRequest(saved);
    renderAll();
  }

  async function saveDraft() {
    if (!S.draft) return;
    if (!canEditCol()) throw new Error("You need editor access to save changes.");
    const body = toApi(S.draft);
    const saved = S.draft.id
      ? await api("PATCH", `/api/requests/${S.draft.id}/`, body)
      : await api("POST", "/api/requests/", body);
    upsertRequest(saved);
    openRequest(saved);
    toast("Saved", "ok");
    renderAll();
  }

  async function deleteDraft() {
    if (!S.draft || !S.draft.id) return;
    if (!canEditCol()) throw new Error("You need editor access to delete requests.");
    if (!(await confirmAction(`Delete "${S.draft.name}"? This cannot be undone.`))) return;
    await api("DELETE", `/api/requests/${S.draft.id}/`);
    S.requests = S.requests.filter((r) => r.id !== S.draft.id);
    S.draft = null;
    S.response = null;
    renderAll();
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

  function resolveDraft(d) {
    const map = variableMap();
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

  async function createEnvironment() {
    if (!canEditWs()) throw new Error("You need editor access on this workspace to add environments.");
    const name = await askText("Environment name");
    if (!name) return null;
    const saved = await api("POST", "/api/environments/", { workspace: S.workspace.id, name });
    S.environments = await api("GET", `/api/environments/?workspace=${S.workspace.id}`);
    S.environment = S.environments.find((e) => e.id === saved.id) || null;
    await loadEnvVars();
    renderAll();
    return saved;
  }

  function openVariables() {
    if (!S.workspace) return toast("Open a workspace first.", "error");
    const holder = el("div", { class: "dialog-body" });
    showDialog("Variables", holder);

    const draw = () => holder.replaceChildren(...variableSections(draw));
    draw();
  }

  function variableSections(redraw) {
    const nodes = [];
    nodes.push(
      el(
        "p",
        { class: "muted" },
        "Use {{name}} in URLs, headers, params, bodies and auth. Environment values override collection values.",
      ),
    );

    // Environment
    const envHead = el(
      "div",
      { class: "section-row" },
      el("span", { class: "section-title" }, S.environment ? `Environment: ${S.environment.name}` : "Environment"),
      el(
        "button",
        {
          class: "add-row",
          type: "button",
          disabled: !canEditWs(),
          onclick: () => run(async () => {
            await createEnvironment();
            redraw();
          }),
        },
        "+ New environment",
      ),
    );
    nodes.push(envHead);
    if (S.environment) {
      nodes.push(
        varTable({
          rows: S.envVars,
          scopeKey: "environment",
          scopeId: S.environment.id,
          canEdit: canEditWs(),
          redraw,
          reload: loadEnvVars,
        }),
      );
    } else {
      nodes.push(el("p", { class: "muted" }, "No environment selected. Pick one in the top bar, or create one."));
    }

    // Collection
    nodes.push(el("div", { class: "section-row" }, el("span", { class: "section-title" }, "Collection")));
    if (S.collection) {
      nodes.push(
        varTable({
          rows: S.collVars,
          scopeKey: "collection",
          scopeId: S.collection.id,
          canEdit: canEditCol(),
          redraw,
          reload: loadCollVars,
        }),
      );
    } else {
      nodes.push(el("p", { class: "muted" }, "Select a collection to manage its variables."));
    }
    return nodes;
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

  function openShare() {
    if (!S.workspace) return toast("Open a workspace first.", "error");
    const holder = el("div", { class: "dialog-body" });
    showDialog("Share", holder);
    holder.append(
      memberSection("Workspace members", "workspace", S.workspace.id, "/api/workspace-members/", canManageWs()),
    );
    if (S.collection) {
      holder.append(
        memberSection(
          `Collection access: ${S.collection.name}`,
          "collection",
          S.collection.id,
          "/api/collection-members/",
          canManageCol(),
        ),
      );
    }
  }

  function memberSection(title, parentKey, parentId, path, canManage) {
    const list = el("div", { class: "share-list" }, el("p", { class: "muted" }, "Loading…"));

    const refresh = async () => {
      const rows = await api("GET", `${path}?${parentKey}=${parentId}`);
      list.replaceChildren(
        ...(rows.length
          ? rows.map((m) => memberRow(m))
          : [el("p", { class: "muted" }, "Nobody has access yet.")]),
      );
    };

    const memberRow = (m) =>
      el(
        "div",
        { class: "share-row" },
        el("span", { class: "grow-text" }, m.username),
        el(
          "select",
          {
            class: "select",
            disabled: !canManage,
            "aria-label": `Role for ${m.username}`,
            onchange: (e) => run(async () => {
              await api("PATCH", `${path}${m.id}/`, { role: e.target.value });
              await refresh();
            }),
          },
          ROLES.map((r) => el("option", { value: r, selected: r === m.role }, r)),
        ),
        canManage
          ? el(
              "button",
              {
                class: "icon-btn",
                type: "button",
                title: "Remove",
                onclick: () => run(async () => {
                  if (!(await confirmAction(`Remove ${m.username}?`, "Remove"))) return;
                  await api("DELETE", `${path}${m.id}/`);
                  await refresh();
                }),
              },
              "×",
            )
          : null,
      );

    const userInput = el("input", { class: "kv-input", placeholder: "username", spellcheck: false, autocomplete: "off" });
    const roleSelect = el(
      "select",
      { class: "select", "aria-label": "Role" },
      ROLES.map((r) => el("option", { value: r, selected: r === "viewer" }, r)),
    );
    const addForm = el(
      "form",
      {
        class: "share-add",
        onsubmit: (e) => {
          e.preventDefault();
          run(async () => {
            const username = userInput.value.trim();
            if (!username) return;
            await api("POST", path, { [parentKey]: parentId, username, role: roleSelect.value });
            userInput.value = "";
            await refresh();
          });
        },
      },
      userInput,
      roleSelect,
      el("button", { class: "btn-secondary", type: "submit" }, "Add"),
    );

    refresh().catch((err) => list.replaceChildren(el("p", { class: "error-text" }, errText(err))));

    return el(
      "section",
      { class: "share-section" },
      el("h3", {}, title),
      list,
      canManage ? addForm : el("p", { class: "muted" }, "Only admins can change access."),
    );
  }

  // ---------- Rendering ----------

  function renderAll() {
    renderSidebar();
    renderHeader();
    renderSelectors();
    renderRequestBar();
    renderRequestPanel();
    renderResponse();
    renderNotes();
  }

  function renderSidebar() {
    const list = $("collection-list");
    if (!S.workspace) {
      list.replaceChildren(el("p", { class: "muted pad" }, "No workspace yet. Create one with + Workspace."));
      return;
    }
    if (!S.collections.length) {
      list.replaceChildren(el("p", { class: "muted pad" }, "No collections yet. Create one with + New."));
      return;
    }
    list.replaceChildren(
      ...S.collections.map((c) => {
        const open = !!S.collection && c.id === S.collection.id;
        const nodes = [
          el(
            "button",
            {
              class: "collection-row" + (open ? " active" : ""),
              type: "button",
              onclick: () => run(async () => {
                await selectCollection(c.id);
                renderAll();
              }),
            },
            el("span", { class: "chev" }, open ? "▾" : "▸"),
            el("span", { class: "grow-text" }, c.name),
            c.role === "viewer" ? el("span", { class: "role-tag" }, "read") : null,
          ),
        ];
        if (open) {
          for (const folder of S.folders) {
            nodes.push(
              el(
                "div",
                { class: "folder-row" },
                el("span", { class: "grow-text folder-name" }, folder.name),
                canEditCol()
                  ? el("button", {
                      class: "icon-btn",
                      type: "button",
                      title: "Delete folder",
                      onclick: () => run(() => deleteFolder(folder)),
                    }, "×")
                  : null,
              ),
              ...requestRows(S.requests.filter((r) => r.folder === folder.id), true),
            );
          }
          nodes.push(...requestRows(S.requests.filter((r) => !r.folder), false));
          if (!S.requests.length && !S.folders.length) {
            nodes.push(el("p", { class: "muted pad indent" }, "No requests yet."));
          }
        }
        return el("div", { class: "collection-group" }, nodes);
      }),
    );
  }

  function requestRows(list, indented) {
    return list.map((r) =>
      el(
        "button",
        {
          class: "request-item" + (indented ? " indent" : "") + (S.draft && S.draft.id === r.id ? " active" : ""),
          type: "button",
          onclick: () => run(() => {
            openRequest(r);
            renderAll();
          }),
        },
        el("span", { class: `method-tag m-${r.method}` }, r.method),
        el("span", { class: "grow-text" }, r.name),
      ),
    );
  }

  function renderHeader() {
    const parts = [];
    parts.push(S.workspace ? S.workspace.name : "—");
    parts.push(S.collection ? S.collection.name : "—");
    const crumbs = [];
    parts.forEach((p, i) => {
      if (i) crumbs.push(" / ");
      crumbs.push(p);
    });
    if (S.draft) {
      crumbs.push(" / ", el("strong", {}, S.draft.name));
    }
    $("breadcrumb").replaceChildren(...crumbs);
  }

  function renderSelectors() {
    $("workspace-select").replaceChildren(
      ...(S.workspaces.length
        ? S.workspaces.map((w) => el("option", { value: w.id, selected: !!S.workspace && w.id === S.workspace.id }, w.name))
        : [el("option", { value: "" }, "No workspaces")]),
    );

    $("env-select").replaceChildren(
      el("option", { value: "", selected: !S.environment }, "No environment"),
      ...S.environments.map((e) => el("option", { value: e.id, selected: !!S.environment && e.id === S.environment.id }, e.name)),
    );
    $("env-select").disabled = !S.workspace;

    $("folder-select").replaceChildren(
      el("option", { value: "", selected: !S.draft || !S.draft.folder }, "No folder"),
      ...S.folders.map((f) => el("option", { value: f.id, selected: !!S.draft && S.draft.folder === f.id }, f.name)),
    );
  }

  function renderRequestBar() {
    const d = S.draft;
    const ro = !d || isRO();

    $("method").replaceChildren(...METHODS.map((m) => el("option", { value: m, selected: !!d && m === d.method }, m)));
    $("method").disabled = ro;
    $("method").onchange = (e) => {
      if (S.draft) S.draft.method = e.target.value;
    };

    $("url").value = d ? d.url : "";
    $("url").disabled = ro;
    $("url").placeholder = d ? "https://api.example.com/resource or {{baseUrl}}/resource" : "Select or create a request";
    $("url").oninput = (e) => {
      if (S.draft) S.draft.url = e.target.value;
    };
    $("url").onkeydown = (e) => {
      if (e.key === "Enter") run(send);
    };

    $("req-name").value = d ? d.name : "";
    $("req-name").disabled = ro;
    $("req-name").oninput = (e) => {
      if (S.draft) S.draft.name = e.target.value;
    };

    $("folder-select").disabled = ro;
    $("folder-select").onchange = (e) => {
      if (S.draft) S.draft.folder = e.target.value ? Number(e.target.value) : null;
    };

    $("save-request").disabled = ro;
    $("delete-request").disabled = !d || !d.id || isRO();
    $("new-request").disabled = !S.collection || isRO();
    $("new-folder").disabled = !S.collection || isRO();
    $("new-collection").disabled = !S.workspace || !canEditWs();
    $("share-btn").disabled = !S.workspace;
    $("vars-btn").disabled = !S.workspace;

    $("send").disabled = S.sending || !d;
    $("send").textContent = S.sending ? "Sending…" : "Send";
  }

  function renderNotes() {
    const showRO = !!S.collection && isRO();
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

    if (!S.draft) {
      $("request-body").replaceChildren(el("p", { class: "muted" }, "Select a request, or create one with + Request."));
      return;
    }
    const views = {
      Params: () => kvTable(S.draft.params, "Add param"),
      Headers: () => kvTable(S.draft.headers, "Add header"),
      Body: bodyPanel,
      Auth: authPanel,
    };
    $("request-body").replaceChildren(views[S.reqTab]());
  }

  function kvTable(rows, addLabel) {
    const ro = isRO();
    const table = el("div", { class: "kv" });
    rows.forEach((row, index) => {
      table.append(
        el(
          "div",
          { class: "kv-row" },
          el("input", {
            type: "checkbox",
            class: "kv-check",
            title: "Enable",
            checked: row.enabled !== false,
            disabled: ro,
            onchange: (e) => {
              row.enabled = e.target.checked;
            },
          }),
          el("input", {
            class: "kv-input",
            placeholder: "Key",
            value: row.key || "",
            spellcheck: false,
            disabled: ro,
            oninput: (e) => {
              row.key = e.target.value;
            },
          }),
          el("input", {
            class: "kv-input",
            placeholder: "Value",
            value: row.value || "",
            spellcheck: false,
            disabled: ro,
            oninput: (e) => {
              row.value = e.target.value;
            },
          }),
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
              },
            },
            "×",
          ),
        ),
      );
    });
    table.append(
      el(
        "button",
        {
          class: "add-row",
          type: "button",
          disabled: ro,
          onclick: () => {
            rows.push({ key: "", value: "", enabled: true });
            renderRequestPanel();
          },
        },
        `+ ${addLabel}`,
      ),
    );
    return table;
  }

  function bodyPanel() {
    const d = S.draft;
    const ro = isRO();
    const select = el(
      "select",
      {
        class: "select",
        "aria-label": "Body type",
        disabled: ro,
        onchange: (e) => {
          d.bodyType = e.target.value;
          renderRequestPanel();
        },
      },
      Object.entries(BODY_TYPES).map(([value, label]) => el("option", { value, selected: value === d.bodyType }, label)),
    );

    let editor;
    if (d.bodyType === "raw") {
      editor = el("textarea", {
        class: "code-input",
        placeholder: '{ "key": "value" }',
        spellcheck: false,
        value: d.bodyRaw,
        disabled: ro,
        oninput: (e) => {
          d.bodyRaw = e.target.value;
        },
      });
    } else if (d.bodyType === "x-www-form-urlencoded") {
      editor = kvTable(d.bodyFields, "Add field");
    } else if (d.bodyType === "form-data") {
      editor = el("p", { class: "muted" }, "Form-data bodies with file uploads are not supported yet.");
    } else {
      editor = el("p", { class: "muted" }, "This request has no body.");
    }
    return el("div", {}, select, editor);
  }

  function authPanel() {
    const d = S.draft;
    const auth = d.auth;
    const ro = isRO();
    const select = el(
      "select",
      {
        class: "select",
        "aria-label": "Auth type",
        disabled: ro,
        onchange: (e) => {
          d.authType = e.target.value;
          renderRequestPanel();
        },
      },
      Object.entries(AUTH_TYPES).map(([value, label]) => el("option", { value, selected: value === d.authType }, label)),
    );

    let fields = el("p", { class: "muted" }, "Requests are sent without credentials.");
    if (d.authType === "bearer") {
      fields = labelled(
        "Token",
        el("input", {
          class: "kv-input",
          type: "password",
          autocomplete: "off",
          spellcheck: false,
          value: auth.token,
          disabled: ro,
          oninput: (e) => {
            auth.token = e.target.value;
          },
        }),
      );
    } else if (d.authType === "basic") {
      fields = el(
        "div",
        {},
        labelled(
          "Username",
          el("input", {
            class: "kv-input",
            autocomplete: "off",
            spellcheck: false,
            value: auth.username,
            disabled: ro,
            oninput: (e) => {
              auth.username = e.target.value;
            },
          }),
        ),
        labelled(
          "Password",
          el("input", {
            class: "kv-input",
            type: "password",
            autocomplete: "off",
            value: auth.password,
            disabled: ro,
            oninput: (e) => {
              auth.password = e.target.value;
            },
          }),
        ),
      );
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
    const r = S.response;

    if (!r) {
      meta.replaceChildren();
      body.replaceChildren(el("p", { class: "placeholder" }, "Send a request to see the response."));
      return;
    }
    if (r.error) {
      meta.replaceChildren(el("span", { class: "status s-err" }, "Error"));
      body.replaceChildren(el("div", { class: "error-text" }, r.error));
      return;
    }

    meta.replaceChildren(
      el("span", { class: `status ${statusClass(r.status)}` }, `${r.status} ${r.statusText}`.trim()),
      el("span", {}, `${r.durationMs} ms`),
      el("span", {}, formatBytes(r.sizeBytes)),
    );

    if (S.resTab === "Headers") {
      body.replaceChildren(
        el(
          "table",
          { class: "headers-table" },
          r.headers.map((h) => el("tr", {}, el("th", {}, h.key), el("td", {}, h.value))),
        ),
      );
    } else {
      body.replaceChildren(
        r.body ? el("pre", {}, prettyPrint(r.body)) : el("p", { class: "placeholder" }, "(empty body)"),
      );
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
        if (f.enabled !== false && f.key && f.key.trim()) params.append(f.key.trim(), f.value || "");
      }
      body = params.toString();
      if (body && !hasHeader("content-type")) {
        headers.push({ key: "Content-Type", value: "application/x-www-form-urlencoded" });
      }
    } else if (d.bodyType === "form-data") {
      throw new Error("Form-data bodies are not supported yet.");
    }

    return { method: d.method, url: url.toString(), headers, body };
  }

  function utf8ToBase64(text) {
    return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
  }

  async function send() {
    if (!S.draft || S.sending) return;
    let request;
    try {
      request = buildRequest(resolveDraft(S.draft));
    } catch (err) {
      S.response = { error: errText(err) };
      S.resTab = "Body";
      renderResponse();
      return;
    }

    S.sending = true;
    renderRequestBar();
    try {
      // Sent by the Rust side without Fiberline's session, so the API under test never sees it.
      S.response = await invoke("send_request", { input: request });
    } catch (err) {
      S.response = { error: errText(err) };
    } finally {
      S.sending = false;
      renderRequestBar();
      renderResponse();
    }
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

  function prettyPrint(text) {
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      return text;
    }
  }

  // ---------- Startup ----------

  function init() {
    $("login-form").onsubmit = (e) => {
      e.preventDefault();
      const button = $("login-btn");
      button.disabled = true;
      $("login-error").textContent = "";
      invoke("login", { username: $("login-user").value, password: $("login-pass").value })
        .then(async (me) => {
          S.me = me;
          $("login-pass").value = "";
          showApp();
          await loadWorkspaces(null);
        })
        .catch((err) => {
          $("login-error").textContent = errText(err);
        })
        .finally(() => {
          button.disabled = false;
        });
    };

    $("logout").onclick = () =>
      run(async () => {
        await invoke("logout");
        showLogin();
      });
    $("workspace-select").onchange = (e) =>
      run(async () => {
        await selectWorkspace(Number(e.target.value));
        renderAll();
      });
    $("env-select").onchange = (e) =>
      run(async () => {
        S.environment = S.environments.find((x) => x.id === Number(e.target.value)) || null;
        await loadEnvVars();
        renderAll();
      });
    $("new-workspace").onclick = () => run(newWorkspace);
    $("new-collection").onclick = () => run(newCollection);
    $("new-folder").onclick = () => run(newFolder);
    $("new-request").onclick = () => run(newRequest);
    $("save-request").onclick = () => run(saveDraft);
    $("delete-request").onclick = () => run(deleteDraft);
    $("share-btn").onclick = openShare;
    $("vars-btn").onclick = openVariables;
    $("send").onclick = () => run(send);

    document.addEventListener("keydown", (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key === "Enter") run(send);
      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        run(saveDraft);
      }
    });

    showLogin();
  }

  init();
})();
