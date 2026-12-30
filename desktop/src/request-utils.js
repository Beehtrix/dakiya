// Pure request-building, variable-substitution, and bulk key/value helpers.
// Loaded as window.DakiyaRequestUtils in the app and required directly by Node tests.
((root, factory) => {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./snippets.js"));
  } else {
    root.DakiyaRequestUtils = factory(root.DakiyaSnippets);
  }
})(typeof self !== "undefined" ? self : this, (snippets) => {
  const MASK = "********";

  function substitute(text, map) {
    return String(text ?? "").replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (match, key) => {
      if (!Object.prototype.hasOwnProperty.call(map, key)) return match;
      // The server masks secrets for viewers. Stop rather than send the mask as the credential.
      if (map[key] === MASK) throw new Error(`Secret "${key}" needs editor access to send.`);
      return map[key];
    });
  }

  function resolveDraft(d, map) {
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

  const oneLine = (v) => String(v ?? "").replace(/[\t\r\n]+/g, " ");

  function rowsToText(rows) {
    return rows.map((r) => `${r.enabled === false ? "// " : ""}${oneLine(r.key)}\t${oneLine(r.value)}`).join("\n");
  }

  // Accepts "key<Tab>value", "key: value" (Postman bulk edit) or a bare key, one row per line.
  function textToRows(text) {
    const rows = [];
    for (const line of String(text).replace(/\r\n?/g, "\n").split("\n")) {
      if (!line.trim()) continue;
      let rest = line;
      let enabled = true;
      const off = /^\s*\/\/\s?/.exec(rest);
      if (off) {
        enabled = false;
        rest = rest.slice(off[0].length);
      }
      let key = rest;
      let value = "";
      const tab = rest.indexOf("\t");
      const colon = rest.indexOf(":");
      if (tab >= 0) {
        key = rest.slice(0, tab);
        value = rest.slice(tab + 1).replace(/\t/g, " ");
      } else if (colon > 0) {
        key = rest.slice(0, colon);
        value = rest.slice(colon + 1).replace(/^ /, "");
      }
      key = key.trim();
      if (key) rows.push({ key, value, enabled });
    }
    return rows;
  }

  function utf8ToBase64(text) {
    return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
  }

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

    if (!hasHeader("authorization")) {
      if (d.authType === "bearer" && d.auth.token) {
        headers.push({ key: "Authorization", value: `Bearer ${d.auth.token}` });
      } else if (d.authType === "basic") {
        headers.push({ key: "Authorization", value: `Basic ${utf8ToBase64(`${d.auth.username}:${d.auth.password}`)}` });
      }
    }

    let body = null;
    if (d.bodyType === "raw") {
      body = d.bodyRaw;
      if (body && !hasHeader("content-type")) headers.push({ key: "Content-Type", value: "application/json" });
      // As in Postman, // and /* */ comments in a JSON body are removed before it is sent. With
      // another Content-Type (often text/plain from an import) they go too when what is left is JSON.
      const type = headers.filter((h) => h.key.toLowerCase() === "content-type").pop();
      if (body && type) {
        const stripped = snippets.stripJsonComments(body);
        if (stripped !== body) {
          let json = snippets.isJsonType(type.value);
          if (!json) {
            try {
              JSON.parse(stripped);
              json = true;
            } catch {
              json = false;
            }
          }
          if (json) body = stripped;
        }
      }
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

  return { MASK, substitute, resolveDraft, rowsToText, textToRows, utf8ToBase64, buildRequest };
});
