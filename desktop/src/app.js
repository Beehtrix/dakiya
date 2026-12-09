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
  const REQUEST_TABS = ["Params", "Headers", "Body", "Auth"];
  const RESPONSE_TABS = ["Body", "Headers"];

  // Sample data until workspace sync with the backend exists.
  const COLLECTIONS = [
    {
      name: "Gateway",
      requests: [
        { name: "Health check", method: "GET", url: "https://httpbin.org/get" },
        {
          name: "Create order",
          method: "POST",
          url: "https://httpbin.org/post",
          bodyType: "raw",
          bodyRaw: '{\n  "amount": 1250\n}',
        },
      ],
    },
    {
      name: "Accounts",
      requests: [
        { name: "List users", method: "GET", url: "https://httpbin.org/anything/users" },
        { name: "Delete session", method: "DELETE", url: "https://httpbin.org/anything/session" },
      ],
    },
  ];

  const ui = { requestTab: "Params", responseTab: "Body", response: null, sending: false };
  let collection = COLLECTIONS[0];
  let draft = normalise(collection.requests[0]);
  draft.source = collection.requests[0];

  const $ = (id) => document.getElementById(id);

  // Creates an element. Text is always set with textContent, so server or user text is never parsed as HTML.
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

  function normalise(request) {
    return {
      name: request.name,
      method: request.method || "GET",
      url: request.url || "",
      params: [],
      headers: [],
      bodyType: request.bodyType || "none",
      bodyRaw: request.bodyRaw || "",
      bodyFields: [],
      auth: { type: "none", token: "", username: "", password: "", ...(request.auth || {}) },
    };
  }

  // ---------- Rendering ----------

  function renderAll() {
    renderSidebar();
    renderHeader();
    renderRequestBar();
    renderRequestPanel();
    renderResponse();
  }

  function renderSidebar() {
    $("collection-list").replaceChildren(
      ...COLLECTIONS.map((c) =>
        el(
          "li",
          {},
          el("div", { class: "collection-name" }, c.name),
          el(
            "ul",
            { class: "request-list" },
            c.requests.map((r) =>
              el(
                "li",
                {},
                el(
                  "button",
                  {
                    class: "request-item" + (r === draft.source ? " active" : ""),
                    type: "button",
                    onclick: () => openRequest(c, r),
                  },
                  el("span", { class: `method-tag m-${r.method}` }, r.method),
                  el("span", {}, r.name),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  function renderHeader() {
    $("breadcrumb").replaceChildren(
      collection.name,
      " / ",
      el("strong", {}, draft.name),
    );
  }

  function renderRequestBar() {
    $("method").replaceChildren(
      ...METHODS.map((m) => el("option", { value: m, selected: m === draft.method }, m)),
    );
    $("method").onchange = (e) => {
      draft.method = e.target.value;
    };
    $("url").value = draft.url;
    $("url").oninput = (e) => {
      draft.url = e.target.value;
    };
    $("url").onkeydown = (e) => {
      if (e.key === "Enter") send();
    };
    $("send").onclick = send;
    $("send").disabled = ui.sending;
    $("send").textContent = ui.sending ? "Sending…" : "Send";
  }

  function renderRequestPanel() {
    $("request-tabs").replaceChildren(
      ...REQUEST_TABS.map((t) =>
        el(
          "button",
          {
            class: "tab" + (t === ui.requestTab ? " active" : ""),
            type: "button",
            role: "tab",
            onclick: () => {
              ui.requestTab = t;
              renderRequestPanel();
            },
          },
          t,
        ),
      ),
    );

    const views = {
      Params: () => kvTable(draft.params, "Add param"),
      Headers: () => kvTable(draft.headers, "Add header"),
      Body: bodyPanel,
      Auth: authPanel,
    };
    $("request-body").replaceChildren(views[ui.requestTab]());
  }

  function kvTable(rows, addLabel) {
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
            onchange: (e) => {
              row.enabled = e.target.checked;
            },
          }),
          el("input", {
            class: "kv-input",
            placeholder: "Key",
            value: row.key || "",
            spellcheck: false,
            oninput: (e) => {
              row.key = e.target.value;
            },
          }),
          el("input", {
            class: "kv-input",
            placeholder: "Value",
            value: row.value || "",
            spellcheck: false,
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
    const select = el(
      "select",
      {
        class: "select",
        "aria-label": "Body type",
        onchange: (e) => {
          draft.bodyType = e.target.value;
          renderRequestPanel();
        },
      },
      Object.entries(BODY_TYPES).map(([value, label]) =>
        el("option", { value, selected: value === draft.bodyType }, label),
      ),
    );

    let editor;
    if (draft.bodyType === "raw") {
      editor = el("textarea", {
        class: "code-input",
        placeholder: '{ "key": "value" }',
        spellcheck: false,
        value: draft.bodyRaw,
        oninput: (e) => {
          draft.bodyRaw = e.target.value;
        },
      });
    } else if (draft.bodyType === "x-www-form-urlencoded") {
      editor = kvTable(draft.bodyFields, "Add field");
    } else if (draft.bodyType === "form-data") {
      editor = el("p", { class: "muted" }, "Form-data bodies with file uploads are not supported in this build yet.");
    } else {
      editor = el("p", { class: "muted" }, "This request has no body.");
    }
    return el("div", {}, select, editor);
  }

  function authPanel() {
    const auth = draft.auth;
    const select = el(
      "select",
      {
        class: "select",
        "aria-label": "Auth type",
        onchange: (e) => {
          auth.type = e.target.value;
          renderRequestPanel();
        },
      },
      Object.entries(AUTH_TYPES).map(([value, label]) =>
        el("option", { value, selected: value === auth.type }, label),
      ),
    );

    let fields = el("p", { class: "muted" }, "Requests are sent without credentials.");
    if (auth.type === "bearer") {
      fields = labelled(
        "Token",
        el("input", {
          class: "kv-input",
          type: "password",
          autocomplete: "off",
          spellcheck: false,
          value: auth.token,
          oninput: (e) => {
            auth.token = e.target.value;
          },
        }),
      );
    } else if (auth.type === "basic") {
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
            class: "tab" + (t === ui.responseTab ? " active" : ""),
            type: "button",
            role: "tab",
            onclick: () => {
              ui.responseTab = t;
              renderResponse();
            },
          },
          t,
        ),
      ),
    );

    const meta = $("response-meta");
    const body = $("response-body");
    const r = ui.response;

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

    if (ui.responseTab === "Headers") {
      body.replaceChildren(
        el(
          "table",
          { class: "headers-table" },
          r.headers.map((h) => el("tr", {}, el("th", {}, h.key), el("td", {}, h.value))),
        ),
      );
    } else {
      body.replaceChildren(
        r.body
          ? el("pre", {}, prettyPrint(r.body))
          : el("p", { class: "placeholder" }, "(empty body)"),
      );
    }
  }

  // ---------- Actions ----------

  function openRequest(c, request) {
    collection = c;
    draft = normalise(request);
    draft.source = request;
    ui.response = null;
    renderAll();
  }

  function buildUrl(req) {
    let url;
    try {
      url = new URL(req.url.trim());
    } catch {
      throw new Error("Enter a full URL, including http:// or https://.");
    }
    for (const p of req.params) {
      if (p.enabled !== false && p.key && p.key.trim()) url.searchParams.append(p.key.trim(), p.value || "");
    }
    return url.toString();
  }

  function utf8ToBase64(text) {
    return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
  }

  function buildHeaders(req) {
    const headers = req.headers
      .filter((h) => h.enabled !== false && h.key && h.key.trim())
      .map((h) => ({ key: h.key.trim(), value: h.value || "" }));
    const hasHeader = (name) => headers.some((h) => h.key.toLowerCase() === name);

    if (req.auth.type === "bearer" && req.auth.token) {
      headers.push({ key: "Authorization", value: `Bearer ${req.auth.token}` });
    } else if (req.auth.type === "basic") {
      const credentials = `${req.auth.username}:${req.auth.password}`;
      headers.push({ key: "Authorization", value: `Basic ${utf8ToBase64(credentials)}` });
    }

    let body = null;
    if (req.bodyType === "raw") {
      body = req.bodyRaw;
      if (body && !hasHeader("content-type")) headers.push({ key: "Content-Type", value: "application/json" });
    } else if (req.bodyType === "x-www-form-urlencoded") {
      const params = new URLSearchParams();
      for (const f of req.bodyFields) {
        if (f.enabled !== false && f.key && f.key.trim()) params.append(f.key.trim(), f.value || "");
      }
      body = params.toString();
      if (body && !hasHeader("content-type")) {
        headers.push({ key: "Content-Type", value: "application/x-www-form-urlencoded" });
      }
    } else if (req.bodyType === "form-data") {
      throw new Error("Form-data bodies are not supported in this build yet.");
    }
    return { headers, body };
  }

  async function send() {
    if (ui.sending) return;
    let request;
    try {
      const { headers, body } = buildHeaders(draft);
      request = { method: draft.method, url: buildUrl(draft), headers, body };
    } catch (err) {
      ui.response = { error: err.message };
      ui.responseTab = "Body";
      renderResponse();
      return;
    }

    ui.sending = true;
    renderRequestBar();
    try {
      const invoke = window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke;
      if (!invoke) throw new Error("Tauri runtime not found. Start the app with `cargo tauri dev`.");
      ui.response = await invoke("send_request", { input: request });
    } catch (err) {
      ui.response = { error: String(err && err.message ? err.message : err) };
    } finally {
      ui.sending = false;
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

  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") send();
  });

  renderAll();
})();
