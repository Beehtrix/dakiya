// Code snippets for a request: cURL, Node.js, Python and Bash.
//
// Pure functions with no access to the page, so they can be tested with plain Node
// (tests/snippets.test.js). The input is what the app sends: the result of buildRequest().
//
//   { method, url, headers: [{ key, value }], body: string | null,
//     form?: [{ key, value, kind: "text" | "file", src }], file?: "path" }
//
// Rules that match the Rust side (send_request):
//   - an empty body is no body;
//   - a form-data request ignores any Content-Type header (the boundary is set when sent);
//   - a binary body gets a Content-Type from the file type unless the request sets one.
(function (root) {
  "use strict";

  const LANGUAGES = [
    { id: "curl", label: "cURL" },
    { id: "node", label: "Node.js (fetch)" },
    { id: "python", label: "Python (requests)" },
    { id: "bash", label: "Bash (script)" },
  ];

  const MIME = {
    json: "application/json", xml: "application/xml", pdf: "application/pdf", zip: "application/zip",
    gz: "application/gzip", csv: "text/csv", txt: "text/plain", log: "text/plain", html: "text/html",
    htm: "text/html", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
    webp: "image/webp", svg: "image/svg+xml", mp4: "video/mp4", mp3: "audio/mpeg",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  };

  const baseName = (path) => String(path || "").split(/[\\/]/).pop();
  const mimeFor = (name) => MIME[(String(name).split(".").pop() || "").toLowerCase()] || "application/octet-stream";

  // Single-quoted shell string. A quote inside becomes '\'' .
  const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  // JSON string syntax is also valid JavaScript and Python string syntax.
  const lit = (s) => JSON.stringify(String(s));
  const hasHeader = (headers, name) => headers.some((h) => h.key.toLowerCase() === name);

  function normalise(req) {
    const method = String(req.method || "GET").toUpperCase();
    let headers = (req.headers || []).map((h) => ({ key: String(h.key), value: String(h.value ?? "") }));
    const form = req.form && req.form.length ? req.form : null;
    const file = req.file || null;
    const body = !form && !file && req.body ? String(req.body) : null;
    if (form) headers = headers.filter((h) => h.key.toLowerCase() !== "content-type");
    if (file && !hasHeader(headers, "content-type")) {
      headers.push({ key: "Content-Type", value: mimeFor(baseName(file)) });
    }
    return { method, url: String(req.url), headers, body, form, file };
  }

  // ----- cURL and Bash -----

  function curlArgs(r) {
    const args = [`${r.method !== "GET" ? `--request ${r.method} ` : ""}${sh(r.url)}`];
    for (const h of r.headers) args.push(`--header ${sh(`${h.key}: ${h.value}`)}`);
    if (r.form) {
      for (const f of r.form) {
        if (f.kind === "file") {
          const quoted = String(f.src).replace(/["\\]/g, "\\$&");
          args.push(`--form ${sh(`${f.key}=@"${quoted}"`)}`);
        } else {
          args.push(`--form-string ${sh(`${f.key}=${f.value}`)}`);
        }
      }
    } else if (r.file) {
      args.push(`--data-binary ${sh(`@${r.file}`)}`);
    } else if (r.body !== null) {
      args.push(`--data-raw ${sh(r.body)}`);
    }
    return args;
  }

  function curl(r) {
    const [first, ...rest] = curlArgs(r);
    return ["curl --location " + first, ...rest].join(" \\\n");
  }

  function bash(r) {
    const [first, ...rest] = curlArgs(r);
    const head = "curl --silent --show-error --location " + first;
    const tail = "--write-out '\\nHTTP %{http_code}\\n'";
    return ["#!/usr/bin/env bash", "set -euo pipefail", "", [head, ...rest, tail].join(" \\\n"), ""].join("\n");
  }

  // ----- Node.js (built-in fetch, Node 18 or newer) -----

  function nodeHeaders(r, pad) {
    if (!r.headers.length) return null;
    const keys = r.headers.map((h) => h.key.toLowerCase());
    const dup = keys.some((k, i) => keys.indexOf(k) !== i);
    const inner = pad + "  ";
    if (dup) {
      return `[\n${r.headers.map((h) => `${inner}[${lit(h.key)}, ${lit(h.value)}],`).join("\n")}\n${pad}]`;
    }
    return `{\n${r.headers.map((h) => `${inner}${lit(h.key)}: ${lit(h.value)},`).join("\n")}\n${pad}}`;
  }

  function node(r) {
    const needsMain = !!(r.form || r.file);
    const pad = needsMain ? "    " : "  ";
    const opts = [`${pad}method: ${lit(r.method)},`];
    const headers = nodeHeaders(r, pad);
    if (headers) opts.push(`${pad}headers: ${headers},`);

    if (!needsMain) {
      if (r.body !== null) opts.push(`${pad}body: ${lit(r.body)},`);
      return [
        `fetch(${lit(r.url)}, {`,
        ...opts,
        "})",
        "  .then((res) => res.text())",
        "  .then(console.log)",
        "  .catch(console.error);",
        "",
      ].join("\n");
    }

    const body = [];
    if (r.form) {
      body.push("  const form = new FormData();");
      for (const f of r.form) {
        if (f.kind === "file") {
          body.push(
            `  form.append(${lit(f.key)}, new Blob([await readFile(${lit(f.src)})], { type: ${lit(mimeFor(baseName(f.src)))} }), ${lit(baseName(f.src))});`,
          );
        } else {
          body.push(`  form.append(${lit(f.key)}, ${lit(f.value)});`);
        }
      }
      opts.push(`${pad}body: form,`);
    } else {
      opts.push(`${pad}body: await readFile(${lit(r.file)}),`);
    }
    return [
      'const { readFile } = require("node:fs/promises");',
      "",
      "async function main() {",
      ...body,
      `  const res = await fetch(${lit(r.url)}, {`,
      ...opts,
      "  });",
      "  console.log(await res.text());",
      "}",
      "",
      "main().catch(console.error);",
      "",
    ].join("\n");
  }

  // ----- Python (requests) -----

  function python(r) {
    const out = ["import requests", "", `url = ${lit(r.url)}`, ""];
    const call = ["url"];
    if (r.headers.length) {
      out.push("headers = {", ...r.headers.map((h) => `    ${lit(h.key)}: ${lit(h.value)},`), "}", "");
      call.push("headers=headers");
    }
    if (r.form) {
      out.push("files = [");
      for (const f of r.form) {
        out.push(
          f.kind === "file"
            ? `    (${lit(f.key)}, (${lit(baseName(f.src))}, open(${lit(f.src)}, "rb"), ${lit(mimeFor(baseName(f.src)))})),`
            : `    (${lit(f.key)}, (None, ${lit(f.value)})),`,
        );
      }
      out.push("]", "");
      call.push("files=files");
    } else if (r.file) {
      out.push(`payload = open(${lit(r.file)}, "rb")`, "");
      call.push("data=payload");
    } else if (r.body !== null) {
      out.push(`payload = ${lit(r.body)}.encode("utf-8")`, "");
      call.push("data=payload");
    }
    out.push(`response = requests.request(${lit(r.method)}, ${call.join(", ")})`, "print(response.text)", "");
    return out.join("\n");
  }

  const GENERATORS = { curl, node, python, bash };

  function generate(lang, req) {
    const gen = GENERATORS[lang];
    if (!gen) throw new Error(`Unknown language: ${lang}`);
    return gen(normalise(req));
  }

  const api = { LANGUAGES, generate, normalise };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.FiberlineSnippets = api;
})(typeof window !== "undefined" ? window : this);
