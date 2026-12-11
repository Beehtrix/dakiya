// Code snippets for a request in several languages, their colouring, and JSON comment stripping.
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

  // `syntax` picks the colouring rules in highlight().
  const LANGUAGES = [
    { id: "curl", label: "cURL", syntax: "shell" },
    { id: "http", label: "HTTP", syntax: "http" },
    { id: "bash", label: "Bash (script)", syntax: "shell" },
    { id: "powershell", label: "PowerShell (Invoke-RestMethod)", syntax: "powershell" },
    { id: "node", label: "Node.js (fetch)", syntax: "js" },
    { id: "axios", label: "Node.js (axios)", syntax: "js" },
    { id: "python", label: "Python (requests)", syntax: "python" },
    { id: "go", label: "Go (net/http)", syntax: "go" },
    { id: "java", label: "Java (OkHttp)", syntax: "java" },
    { id: "csharp", label: "C# (HttpClient)", syntax: "csharp" },
    { id: "php", label: "PHP (cURL)", syntax: "php" },
    { id: "ruby", label: "Ruby (Net::HTTP)", syntax: "ruby" },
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
  const headerValue = (headers, name) => {
    const h = headers.filter((x) => x.key.toLowerCase() === name).pop();
    return h ? h.value : "";
  };
  // PowerShell and PHP single-quoted strings: only the quote (and for PHP the backslash) is special.
  const psq = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const phq = (s) => `'${String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  // Ruby double-quoted string: JSON syntax plus an escaped # (no interpolation).
  const rbq = (s) => lit(s).replace(/#/g, "\\#");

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

  // ----- HTTP (the raw message) -----

  function http(r) {
    let u;
    try {
      u = new URL(r.url);
    } catch {
      u = null;
    }
    const target = u ? `${u.pathname}${u.search}` || "/" : r.url;
    const out = [`${r.method} ${target} HTTP/1.1`];
    if (u) out.push(`Host: ${u.host}`);
    for (const h of r.headers) out.push(`${h.key}: ${h.value}`);
    const boundary = "----FiberlineBoundary7MA4YWxkTrZu0gW";
    if (r.form) {
      out.push(`Content-Type: multipart/form-data; boundary=${boundary}`, "");
      for (const f of r.form) {
        out.push(`--${boundary}`);
        if (f.kind === "file") {
          out.push(
            `Content-Disposition: form-data; name="${f.key}"; filename="${baseName(f.src)}"`,
            `Content-Type: ${mimeFor(baseName(f.src))}`,
            "",
            `(contents of ${f.src})`,
          );
        } else {
          out.push(`Content-Disposition: form-data; name="${f.key}"`, "", f.value);
        }
      }
      out.push(`--${boundary}--`);
    } else if (r.file) {
      out.push("", `(contents of ${r.file})`);
    } else if (r.body !== null) {
      out.push("", r.body);
    }
    return out.join("\n") + "\n";
  }

  // ----- PowerShell (Invoke-RestMethod; form-data needs PowerShell 7) -----

  function powershell(r) {
    const out = [];
    const args = [psq(r.url), `-Method ${psq(r.method)}`];
    if (r.headers.length) {
      out.push('$headers = New-Object "System.Collections.Generic.Dictionary[[String],[String]]"');
      for (const h of r.headers) out.push(`$headers.Add(${psq(h.key)}, ${psq(h.value)})`);
      out.push("");
      args.push("-Headers $headers");
    }
    if (r.form) {
      out.push("$form = @{");
      for (const f of r.form) {
        out.push(f.kind === "file" ? `    ${psq(f.key)} = Get-Item -Path ${psq(f.src)}` : `    ${psq(f.key)} = ${psq(f.value)}`);
      }
      out.push("}", "");
      args.push("-Form $form");
    } else if (r.file) {
      args.push(`-InFile ${psq(r.file)}`);
    } else if (r.body !== null) {
      out.push(`$body = ${psq(r.body)}`, "");
      args.push("-Body $body");
    }
    out.push(`$response = Invoke-RestMethod ${args.join(" ")}`, "$response | ConvertTo-Json -Depth 10", "");
    return out.join("\n");
  }

  // ----- Node.js (axios) -----

  function axios(r) {
    const out = ['const axios = require("axios");'];
    let data = null;
    let spread = "";
    if (r.form) {
      out.push('const FormData = require("form-data");', 'const fs = require("node:fs");', "", "const data = new FormData();");
      for (const f of r.form) {
        out.push(
          f.kind === "file"
            ? `data.append(${lit(f.key)}, fs.createReadStream(${lit(f.src)}));`
            : `data.append(${lit(f.key)}, ${lit(f.value)});`,
        );
      }
      data = "data";
      spread = "    ...data.getHeaders(),\n";
    } else if (r.file) {
      out.push('const fs = require("node:fs");', "", `const data = fs.createReadStream(${lit(r.file)});`);
      data = "data";
    } else if (r.body !== null) {
      out.push("", `const data = ${lit(r.body)};`);
      data = "data";
    }
    const cfg = ["const config = {", `  method: ${lit(r.method.toLowerCase())},`, "  maxBodyLength: Infinity,", `  url: ${lit(r.url)},`];
    if (r.headers.length || spread) {
      cfg.push(`  headers: {\n${spread}${r.headers.map((h) => `    ${lit(h.key)}: ${lit(h.value)},`).join("\n")}${r.headers.length ? "\n" : ""}  },`);
    }
    if (data) cfg.push("  data,");
    cfg.push("};");
    out.push("", ...cfg, "", "axios", "  .request(config)", "  .then((res) => console.log(JSON.stringify(res.data)))", "  .catch(console.error);", "");
    return out.join("\n");
  }

  // ----- Go (net/http) -----

  function go(r) {
    const imports = new Set(["fmt", "io", "net/http"]);
    const body = [];
    let payload = "nil";
    let formType = false;
    if (r.form) {
      ["bytes", "mime/multipart", "os", "path/filepath"].forEach((i) => imports.add(i));
      body.push("\tpayload := &bytes.Buffer{}", "\twriter := multipart.NewWriter(payload)");
      for (const f of r.form) {
        if (f.kind === "file") {
          body.push(
            "\t{",
            `\t\tfile, err := os.Open(${lit(f.src)})`,
            "\t\tif err != nil {",
            "\t\t\tfmt.Println(err)",
            "\t\t\treturn",
            "\t\t}",
            `\t\tpart, _ := writer.CreateFormFile(${lit(f.key)}, filepath.Base(${lit(f.src)}))`,
            "\t\t_, _ = io.Copy(part, file)",
            "\t\tfile.Close()",
            "\t}",
          );
        } else {
          body.push(`\t_ = writer.WriteField(${lit(f.key)}, ${lit(f.value)})`);
        }
      }
      body.push("\tif err := writer.Close(); err != nil {", "\t\tfmt.Println(err)", "\t\treturn", "\t}", "");
      payload = "payload";
      formType = true;
    } else if (r.file) {
      imports.add("os");
      body.push(`\tpayload, err := os.Open(${lit(r.file)})`, "\tif err != nil {", "\t\tfmt.Println(err)", "\t\treturn", "\t}", "\tdefer payload.Close()", "");
      payload = "payload";
    } else if (r.body !== null) {
      imports.add("strings");
      body.push(`\tpayload := strings.NewReader(${lit(r.body)})`, "");
      payload = "payload";
    }
    body.push(
      `\treq, err := http.NewRequest(${lit(r.method)}, ${lit(r.url)}, ${payload})`,
      "\tif err != nil {",
      "\t\tfmt.Println(err)",
      "\t\treturn",
      "\t}",
    );
    for (const h of r.headers) body.push(`\treq.Header.Add(${lit(h.key)}, ${lit(h.value)})`);
    if (formType) body.push("\treq.Header.Set(\"Content-Type\", writer.FormDataContentType())");
    body.push(
      "",
      "\tres, err := http.DefaultClient.Do(req)",
      "\tif err != nil {",
      "\t\tfmt.Println(err)",
      "\t\treturn",
      "\t}",
      "\tdefer res.Body.Close()",
      "",
      "\tdata, err := io.ReadAll(res.Body)",
      "\tif err != nil {",
      "\t\tfmt.Println(err)",
      "\t\treturn",
      "\t}",
      "\tfmt.Println(string(data))",
    );
    return [
      "package main",
      "",
      "import (",
      ...[...imports].sort().map((i) => `\t"${i}"`),
      ")",
      "",
      "func main() {",
      ...body,
      "}",
      "",
    ].join("\n");
  }

  // ----- Java (OkHttp) -----

  const NEEDS_BODY = new Set(["POST", "PUT", "PATCH"]);

  function java(r) {
    const out = ["OkHttpClient client = new OkHttpClient().newBuilder().build();"];
    let body = "null";
    if (r.form) {
      const parts = r.form.map((f) =>
        f.kind === "file"
          ? `    .addFormDataPart(${lit(f.key)}, ${lit(baseName(f.src))},\n        RequestBody.create(MediaType.parse(${lit(mimeFor(baseName(f.src)))}), new File(${lit(f.src)})))`
          : `    .addFormDataPart(${lit(f.key)}, ${lit(f.value)})`,
      );
      out.push("RequestBody body = new MultipartBody.Builder().setType(MultipartBody.FORM)", ...parts, "    .build();");
      body = "body";
    } else if (r.file) {
      out.push(`MediaType mediaType = MediaType.parse(${lit(headerValue(r.headers, "content-type"))});`, `RequestBody body = RequestBody.create(mediaType, new File(${lit(r.file)}));`);
      body = "body";
    } else if (r.body !== null || NEEDS_BODY.has(r.method)) {
      out.push(
        `MediaType mediaType = MediaType.parse(${lit(headerValue(r.headers, "content-type") || "text/plain")});`,
        `RequestBody body = RequestBody.create(mediaType, ${lit(r.body || "")});`,
      );
      body = "body";
    }
    out.push("Request request = new Request.Builder()", `    .url(${lit(r.url)})`, `    .method(${lit(r.method)}, ${body})`);
    for (const h of r.headers) out.push(`    .addHeader(${lit(h.key)}, ${lit(h.value)})`);
    out.push("    .build();", "Response response = client.newCall(request).execute();", "System.out.println(response.body().string());", "");
    return out.join("\n");
  }

  // ----- C# (HttpClient). Content headers such as Content-Type belong to the content. -----

  function csharp(r) {
    const out = [
      "using var client = new HttpClient();",
      `var request = new HttpRequestMessage(new HttpMethod(${lit(r.method)}), ${lit(r.url)});`,
    ];
    const contentType = headerValue(r.headers, "content-type");
    for (const h of r.headers) {
      if (h.key.toLowerCase() !== "content-type") out.push(`request.Headers.TryAddWithoutValidation(${lit(h.key)}, ${lit(h.value)});`);
    }
    let content = false;
    if (r.form) {
      out.push("var content = new MultipartFormDataContent();");
      for (const f of r.form) {
        out.push(
          f.kind === "file"
            ? `content.Add(new StreamContent(File.OpenRead(${lit(f.src)})), ${lit(f.key)}, ${lit(baseName(f.src))});`
            : `content.Add(new StringContent(${lit(f.value)}), ${lit(f.key)});`,
        );
      }
      content = true;
    } else if (r.file) {
      out.push(`var content = new StreamContent(File.OpenRead(${lit(r.file)}));`);
      content = true;
    } else if (r.body !== null) {
      out.push(`var content = new StringContent(${lit(r.body)});`);
      content = true;
    }
    if (content && contentType && !r.form) {
      out.push(`content.Headers.ContentType = MediaTypeHeaderValue.Parse(${lit(contentType)});`);
    }
    if (content) out.push("request.Content = content;");
    out.push("var response = await client.SendAsync(request);", "Console.WriteLine(await response.Content.ReadAsStringAsync());", "");
    return out.join("\n");
  }

  // ----- PHP (cURL extension) -----

  function php(r) {
    const opts = [
      `  CURLOPT_URL => ${phq(r.url)},`,
      "  CURLOPT_RETURNTRANSFER => true,",
      "  CURLOPT_FOLLOWLOCATION => true,",
      `  CURLOPT_CUSTOMREQUEST => ${phq(r.method)},`,
    ];
    if (r.form) {
      const fields = r.form.map((f) =>
        f.kind === "file" ? `    ${phq(f.key)} => new CURLFile(${phq(f.src)}),` : `    ${phq(f.key)} => ${phq(f.value)},`,
      );
      opts.push("  CURLOPT_POSTFIELDS => [", ...fields, "  ],");
    } else if (r.file) {
      opts.push(`  CURLOPT_POSTFIELDS => file_get_contents(${phq(r.file)}),`);
    } else if (r.body !== null) {
      opts.push(`  CURLOPT_POSTFIELDS => ${phq(r.body)},`);
    }
    if (r.headers.length) {
      opts.push("  CURLOPT_HTTPHEADER => [", ...r.headers.map((h) => `    ${phq(`${h.key}: ${h.value}`)},`), "  ],");
    }
    return ["<?php", "", "$curl = curl_init();", "curl_setopt_array($curl, [", ...opts, "]);", "", "$response = curl_exec($curl);", "curl_close($curl);", "echo $response;", ""].join("\n");
  }

  // ----- Ruby (Net::HTTP) -----

  const RUBY_CLASS = { GET: "Get", POST: "Post", PUT: "Put", PATCH: "Patch", DELETE: "Delete", HEAD: "Head", OPTIONS: "Options" };

  function ruby(r) {
    const out = ['require "uri"', 'require "net/http"', "", `url = URI(${rbq(r.url)})`, "http = Net::HTTP.new(url.host, url.port)", 'http.use_ssl = url.scheme == "https"'];
    const cls = RUBY_CLASS[r.method];
    out.push(
      cls
        ? `request = Net::HTTP::${cls}.new(url)`
        : `request = Net::HTTPGenericRequest.new(${rbq(r.method)}, true, true, url.request_uri)`,
    );
    for (const h of r.headers) out.push(`request[${rbq(h.key)}] = ${rbq(h.value)}`);
    if (r.form) {
      const parts = r.form.map((f) => (f.kind === "file" ? `[${rbq(f.key)}, File.open(${rbq(f.src)})]` : `[${rbq(f.key)}, ${rbq(f.value)}]`));
      out.push(`request.set_form([${parts.join(", ")}], "multipart/form-data")`);
    } else if (r.file) {
      out.push(`request.body = File.binread(${rbq(r.file)})`);
    } else if (r.body !== null) {
      out.push(`request.body = ${rbq(r.body)}`);
    }
    out.push("", "response = http.request(request)", "puts response.read_body", "");
    return out.join("\n");
  }

  const GENERATORS = { curl, http, bash, powershell, node, axios, python, go, java, csharp, php, ruby };

  function generate(lang, req) {
    const gen = GENERATORS[lang];
    if (!gen) throw new Error(`Unknown language: ${lang}`);
    return gen(normalise(req));
  }

  // ----- JSON with comments -----
  //
  // Postman lets a JSON body hold // and /* */ comments and removes them before sending.
  // Comments inside strings are kept. Lines left empty by a removed comment are dropped,
  // and so are blank lines at the start and end.
  function stripJsonComments(text) {
    const src = String(text ?? "");
    if (!src.includes("/")) return src;
    let out = "";
    let removed = false; // a comment was removed on the current output line
    const lines = [];
    let inStr = false;
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (inStr) {
        out += c;
        if (c === "\\" && i + 1 < src.length) out += src[++i];
        else if (c === '"' || c === "\n") inStr = false;
        if (c === "\n") {
          lines.push([out.slice(0, -1), removed]);
          out = "";
          removed = false;
        }
        continue;
      }
      if (c === '"') {
        inStr = true;
        out += c;
      } else if (c === "/" && src[i + 1] === "/") {
        while (i < src.length && src[i] !== "\n") i++;
        i--;
        removed = true;
      } else if (c === "/" && src[i + 1] === "*") {
        const end = src.indexOf("*/", i + 2);
        const stop = end < 0 ? src.length : end + 2;
        for (const ch of src.slice(i, stop)) {
          if (ch === "\n") {
            lines.push([out, true]);
            out = "";
          }
        }
        i = stop - 1;
        removed = true;
      } else if (c === "\n") {
        lines.push([out, removed]);
        out = "";
        removed = false;
      } else {
        out += c;
      }
    }
    lines.push([out, removed]);
    const kept = lines.filter(([line, cut]) => !(cut && line.trim() === "")).map(([line, cut]) => (cut ? line.replace(/\s+$/, "") : line));
    while (kept.length && kept[0].trim() === "") kept.shift();
    while (kept.length && kept[kept.length - 1].trim() === "") kept.pop();
    return kept.join("\n");
  }

  // Whether a Content-Type means JSON (application/json, application/problem+json, ...).
  const isJsonType = (type) => /(^|\/|\+)json\b/i.test(String(type || "").split(";")[0].trim());

  // ----- Colouring -----
  //
  // A small tokenizer per syntax: strings, comments, numbers, keywords and (for shell) flags.
  // Returns [{ text, cls }] covering the whole code; cls is "" for plain text.
  const KEYWORDS = {
    shell: "set if then fi else for do done in while case esac function return export local",
    powershell: "function param if else elseif foreach for while return New-Object Get-Item Invoke-RestMethod ConvertTo-Json",
    js: "const let var function async await return new require if else for of in try catch throw true false null undefined",
    python: "import from as def return if else elif for in while try except with None True False and or not print",
    go: "package import func var const type struct return if else for range defer go nil true false",
    java: "new null true false return public static void class import throws final",
    csharp: "using var new await async null true false return public static void class",
    php: "new true false null echo return array function",
    ruby: "require def end do if else elsif unless true false nil puts",
  };
  const KEYWORD_SETS = Object.fromEntries(Object.entries(KEYWORDS).map(([k, v]) => [k, new Set(v.split(" "))]));
  const HASH_COMMENT = new Set(["shell", "powershell", "python", "ruby", "php"]);
  const SLASH_COMMENT = new Set(["js", "go", "java", "csharp", "php"]);
  const NO_ESCAPE_SQ = new Set(["shell", "powershell", "php"]);

  function syntaxOf(lang) {
    const l = LANGUAGES.find((x) => x.id === lang);
    return l ? l.syntax : "shell";
  }

  function highlightHttp(code) {
    const out = [];
    const push = (text, cls = "") => text && out.push({ text, cls });
    const lines = code.split("\n");
    let inHead = true;
    lines.forEach((line, i) => {
      if (i) push("\n");
      if (inHead && i === 0) {
        const m = /^(\S+)(\s.*)?$/.exec(line);
        if (m) {
          push(m[1], "syn-lit");
          push(m[2] || "");
        } else push(line);
      } else if (inHead && line === "") {
        inHead = false;
      } else if (inHead) {
        const at = line.indexOf(":");
        if (at > 0) {
          push(line.slice(0, at), "syn-key");
          push(line.slice(at, at + 1), "syn-punc");
          push(line.slice(at + 1), "syn-str");
        } else push(line);
      } else push(line);
    });
    return out;
  }

  function highlight(lang, code) {
    const syntax = syntaxOf(lang);
    const text = String(code ?? "");
    if (syntax === "http") return highlightHttp(text);
    const words = KEYWORD_SETS[syntax] || new Set();
    const out = [];
    let plain = "";
    const flush = () => {
      if (plain) out.push({ text: plain, cls: "" });
      plain = "";
    };
    const push = (t, cls) => {
      flush();
      out.push({ text: t, cls });
    };
    let i = 0;
    while (i < text.length) {
      const c = text[i];
      const next = text[i + 1];
      const prev = i ? text[i - 1] : "\n";
      // Shell: a backslash escapes the next character (as in 'it'\''s').
      if (c === "\\" && syntax === "shell") {
        plain += text.slice(i, i + 2);
        i += 2;
        continue;
      }
      // Comments
      if ((c === "#" && HASH_COMMENT.has(syntax) && /[\s(]/.test(prev)) ||
          (c === "/" && next === "/" && SLASH_COMMENT.has(syntax) && !/[:'"\w]/.test(prev))) {
        let j = text.indexOf("\n", i);
        if (j < 0) j = text.length;
        push(text.slice(i, j), "syn-com");
        i = j;
        continue;
      }
      // Strings
      if (c === '"' || c === "'" || (c === "`" && (syntax === "go" || syntax === "js"))) {
        let j = i + 1;
        const raw = c === "`" || (c === "'" && NO_ESCAPE_SQ.has(syntax));
        while (j < text.length && text[j] !== c) {
          if (!raw && text[j] === "\\") j++;
          // PowerShell doubles the quote inside a single-quoted string.
          j++;
        }
        if (c === "'" && syntax === "powershell") {
          while (text[j] === "'" && text[j + 1] === "'") {
            j += 2;
            while (j < text.length && text[j] !== "'") j++;
          }
        }
        push(text.slice(i, Math.min(j + 1, text.length)), "syn-str");
        i = j + 1;
        continue;
      }
      // Shell flags: --header, -X
      if (c === "-" && (syntax === "shell" || syntax === "powershell") && /\s/.test(prev) && /[A-Za-z-]/.test(next || "")) {
        const m = /^--?[A-Za-z][\w-]*/.exec(text.slice(i));
        if (m) {
          push(m[0], "syn-key");
          i += m[0].length;
          continue;
        }
      }
      // Numbers
      if (/\d/.test(c) && !/[\w.$]/.test(prev)) {
        const m = /^\d+(?:\.\d+)?/.exec(text.slice(i));
        push(m[0], "syn-num");
        i += m[0].length;
        continue;
      }
      // Words: keywords, and $variables in shell, PowerShell and PHP
      if (/[A-Za-z_$]/.test(c) && !/[\w$-]/.test(prev)) {
        const m = /^[$A-Za-z_][\w$]*(?:-[A-Za-z]+)*/.exec(text.slice(i));
        let word = m[0];
        if (!(syntax === "powershell" && words.has(word))) word = /^[$A-Za-z_][\w$]*/.exec(word)[0];
        if (words.has(word)) push(word, "syn-lit");
        else if (word[0] === "$" && (syntax === "powershell" || syntax === "php" || syntax === "shell")) push(word, "syn-key");
        else plain += word;
        i += word.length;
        continue;
      }
      plain += c;
      i++;
    }
    flush();
    return out;
  }

  const api = { LANGUAGES, generate, normalise, stripJsonComments, isJsonType, highlight };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.FiberlineSnippets = api;
})(typeof window !== "undefined" ? window : this);
