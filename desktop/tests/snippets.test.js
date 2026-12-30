// Run: node tests/snippets.test.js   (plain Node, no dependencies)
const assert = require("assert");
const { generate, LANGUAGES } = require("../src/snippets.js");

const get = { method: "GET", url: "https://x.test/a?b=1", headers: [{ key: "Accept", value: "application/json" }], body: null };
const raw = { method: "POST", url: "https://x.test/p", headers: [{ key: "Content-Type", value: "application/json" }], body: `{"n":"it's"}` };
const form = {
  method: "POST", url: "https://x.test/f", body: null,
  headers: [{ key: "Content-Type", value: "multipart/form-data" }, { key: "X-K", value: "v" }],
  form: [{ key: "note", value: "hi", kind: "text", src: "" }, { key: "doc", value: "", kind: "file", src: "C:\\d\\a.pdf" }],
};
const bin = { method: "PUT", url: "https://x.test/b", headers: [], body: null, file: "/tmp/a.png" };

// cURL: GET has no --request; quotes in the body are escaped for the shell.
assert.strictEqual(generate("curl", get), "curl --location 'https://x.test/a?b=1' \\\n--header 'Accept: application/json'");
assert.ok(generate("curl", raw).includes(`--data-raw '{"n":"it'\\''s"}'`));

// Form-data: the Content-Type header is dropped (the boundary is set when sent); files are @-references.
const formCurl = generate("curl", form);
assert.ok(!/content-type/i.test(formCurl));
assert.ok(formCurl.includes(`--form-string 'note=hi'`));
assert.ok(formCurl.includes(`--form 'doc=@"C:\\\\d\\\\a.pdf"'`));
assert.ok(!/content-type/i.test(generate("python", form)));
assert.ok(!/content-type/i.test(generate("node", form)));

// Binary: Content-Type comes from the file type, like the Rust side.
assert.ok(generate("curl", bin).includes("--header 'Content-Type: image/png'"));
assert.ok(generate("curl", bin).includes("--data-binary '@/tmp/a.png'"));

// An empty body is no body.
assert.ok(!generate("curl", { ...get, method: "DELETE", body: "" }).includes("--data"));

// Python sends text as UTF-8; Node uses fetch; Bash is a runnable script.
assert.ok(generate("python", raw).includes(`.encode("utf-8")`));
assert.ok(generate("node", get).startsWith('fetch("https://x.test/a?b=1"'));
assert.ok(generate("bash", get).startsWith("#!/usr/bin/env bash\nset -euo pipefail\n"));

// Every listed language generates, and an unknown one is refused.
for (const l of LANGUAGES) assert.ok(generate(l.id, get).length > 0);
assert.throws(() => generate("cobol", get));


// ----- Languages added in 0.1.4 -----
const { stripJsonComments, isJsonType, highlight } = require("../src/snippets.js");

// Every language copes with every body kind.
for (const l of LANGUAGES) for (const req of [get, raw, form, bin]) assert.ok(generate(l.id, req).length > 0, l.id);

// HTTP: request line, Host, then the body after a blank line.
assert.ok(generate("http", raw).startsWith("POST /p HTTP/1.1\nHost: x.test\nContent-Type: application/json\n\n{"));
assert.ok(generate("http", get).startsWith("GET /a?b=1 HTTP/1.1\n"));
// PowerShell single quotes double up; form-data uses -Form.
assert.ok(generate("powershell", raw).includes(`$body = '{"n":"it''s"}'`));
assert.ok(generate("powershell", form).includes("-Form $form"));
// PHP single quotes escape the quote; Ruby escapes # so it cannot interpolate.
assert.ok(generate("php", raw).includes(`'{"n":"it\\'s"}'`));
assert.ok(generate("ruby", { ...raw, body: '{"a":"#{x}"}' }).includes('"{\\"a\\":\\"\\#{x}\\"}"'));
// C#: Content-Type goes on the content, not the request.
assert.ok(!generate("csharp", raw).includes('TryAddWithoutValidation("Content-Type"'));
assert.ok(generate("csharp", raw).includes('MediaTypeHeaderValue.Parse("application/json")'));
// Java: POST without a body still gets one (OkHttp needs it); GET gets null.
assert.ok(generate("java", { ...raw, body: null }).includes('RequestBody.create(mediaType, "")'));
assert.ok(generate("java", get).includes('.method("GET", null)'));
// Go imports only what it uses.
assert.ok(!generate("go", get).includes('"strings"'));
assert.ok(generate("go", raw).includes('"strings"'));

// ----- JSON comments are removed before sending -----
const commented = `// {
//   "type": "Web"
// }

{
  "url": "https://a.test/x", // trailing
  /* block */ "n": 1,
  "s": "keep // this and /* this */"
}
`;
assert.strictEqual(
  stripJsonComments(commented),
  `{\n  "url": "https://a.test/x",\n   "n": 1,\n  "s": "keep // this and /* this */"\n}`,
);
assert.deepStrictEqual(JSON.parse(stripJsonComments(commented)).n, 1);
assert.strictEqual(stripJsonComments('{"a": 1}'), '{"a": 1}');
assert.strictEqual(stripJsonComments("// only a comment"), "");
assert.ok(isJsonType("application/json; charset=utf-8"));
assert.ok(isJsonType("application/problem+json"));
assert.ok(!isJsonType("text/plain"));

// ----- Colouring covers the code exactly -----
for (const l of LANGUAGES) {
  for (const req of [get, raw, form, bin]) {
    const code = generate(l.id, req);
    assert.strictEqual(highlight(l.id, code).map((t) => t.text).join(""), code, `highlight ${l.id}`);
  }
}
const curlTokens = highlight("curl", generate("curl", raw));
assert.ok(curlTokens.some((t) => t.cls === "syn-key" && t.text === "--header"));
assert.ok(curlTokens.some((t) => t.cls === "syn-str" && t.text === "'Content-Type: application/json'"));
assert.ok(highlight("python", "import requests").some((t) => t.cls === "syn-lit" && t.text === "import"));

// ----- normalise edge cases -----
const { normalise } = require("../src/snippets.js");
assert.deepStrictEqual(normalise({ url: "https://x.test" }), {
  method: "GET", url: "https://x.test", headers: [], body: null, form: null, file: null,
});
assert.strictEqual(normalise({ method: "patch", url: "https://x.test", body: "" }).method, "PATCH");
assert.strictEqual(normalise({ method: "POST", url: "https://x.test", body: "" }).body, null);
assert.deepStrictEqual(
  normalise({ url: "https://x.test", headers: [{ key: "X-Empty", value: null }, { key: "X-Undef" }] }).headers,
  [{ key: "X-Empty", value: "" }, { key: "X-Undef", value: "" }],
);
// Form strips Content-Type case-insensitively and ignores body.
const normForm = normalise({
  method: "POST",
  url: "https://x.test/up",
  headers: [{ key: "content-type", value: "application/json" }, { key: "CONTENT-TYPE", value: "text/plain" }, { key: "X-A", value: "1" }],
  body: "ignored",
  form: [{ key: "f", value: "v", kind: "text", src: "" }],
});
assert.deepStrictEqual(normForm.headers, [{ key: "X-A", value: "1" }]);
assert.strictEqual(normForm.body, null);
assert.strictEqual(normForm.file, null);
// Binary infers Content-Type when missing (including uppercase extensions & unknown fallback), keeps explicit.
assert.deepStrictEqual(
  normalise({ method: "PUT", url: "https://x.test/b", file: "C:\\dir\\REPORT.PDF" }).headers,
  [{ key: "Content-Type", value: "application/pdf" }],
);
assert.deepStrictEqual(
  normalise({ method: "PUT", url: "https://x.test/b", file: "/tmp/archive.unknownext" }).headers,
  [{ key: "Content-Type", value: "application/octet-stream" }],
);
assert.deepStrictEqual(
  normalise({ method: "PUT", url: "https://x.test/b", file: "/tmp/noext" }).headers,
  [{ key: "Content-Type", value: "application/octet-stream" }],
);
assert.deepStrictEqual(
  normalise({ method: "PUT", url: "https://x.test/b", file: "/tmp/a.png", headers: [{ key: "content-type", value: "image/webp" }] }).headers,
  [{ key: "content-type", value: "image/webp" }],
);
assert.strictEqual(normalise({ method: "PUT", url: "https://x.test/b", file: "/tmp/a.png", body: "ignored" }).body, null);

// ----- Escaping & multipart/form-data edge cases across languages -----
const trickyForm = {
  method: "POST",
  url: "https://x.test/upload?q=a'b#{c}",
  headers: [{ key: "X-Msg", value: "it's a \\test #{expr}" }],
  body: null,
  form: [
    { key: "note's", value: 'line1\n"it\'s" \\ #{x}', kind: "text", src: "" },
    { key: "file", value: "", kind: "file", src: 'C:\\my "docs"\\it\'s.svg' },
  ],
};
const trickyCurl = generate("curl", trickyForm);
assert.ok(trickyCurl.includes(`'https://x.test/upload?q=a'\\''b#{c}'`));
assert.ok(trickyCurl.includes(`--header 'X-Msg: it'\\''s a \\test #{expr}'`));
assert.ok(trickyCurl.includes(`--form-string 'note'\\''s=line1\n"it'\\''s" \\ #{x}'`));
assert.ok(trickyCurl.includes(`--form 'file=@"C:\\\\my \\"docs\\"\\\\it'\\''s.svg"'`));
assert.ok(generate("bash", trickyForm).includes("--silent --show-error --location --request POST"));

const trickyPs = generate("powershell", trickyForm);
assert.ok(trickyPs.includes(`'note''s' = 'line1\n"it''s" \\ #{x}'`));
assert.ok(trickyPs.includes(`Get-Item -Path 'C:\\my "docs"\\it''s.svg'`));
assert.ok(generate("powershell", bin).includes(`-InFile '/tmp/a.png'`));

const trickyPhp = generate("php", trickyForm);
assert.ok(trickyPhp.includes(`'note\\'s' => 'line1\n"it\\'s" \\\\ #{x}'`));
assert.ok(trickyPhp.includes(`new CURLFile('C:\\\\my "docs"\\\\it\\'s.svg')`));

const trickyRb = generate("ruby", trickyForm);
assert.ok(trickyRb.includes(`\\#{c}`));
assert.ok(trickyRb.includes(`\\#{expr}`));
assert.ok(trickyRb.includes(`\\#{x}`));
assert.ok(generate("ruby", { ...get, method: "PROPFIND" }).includes('Net::HTTPGenericRequest.new("PROPFIND"'));
assert.ok(generate("ruby", { ...get, method: "DELETE" }).includes("Net::HTTP::Delete.new(url)"));

// Node fetch: duplicate headers (case-insensitive) use array-of-pairs format; form uses FormData + Blob.
const dupHeaders = {
  method: "GET",
  url: "https://x.test/h",
  headers: [{ key: "X-Tag", value: "one" }, { key: "x-tag", value: "two" }],
  body: null,
};
const dupNode = generate("node", dupHeaders);
assert.ok(dupNode.includes('["X-Tag", "one"]'));
assert.ok(dupNode.includes('["x-tag", "two"]'));
const formNode = generate("node", form);
assert.ok(formNode.includes("new FormData()"));
assert.ok(formNode.includes("application/pdf"));
assert.ok(generate("node", bin).includes('await readFile("/tmp/a.png")'));

// Axios: lowercase method, spreads form headers, omits headers/data when empty.
assert.ok(generate("axios", form).includes("...data.getHeaders()"));
assert.ok(generate("axios", get).includes('method: "get"'));
assert.ok(!generate("axios", { ...get, headers: [] }).includes("headers:"));
assert.ok(!generate("axios", get).includes("data,"));
assert.ok(generate("axios", bin).includes('fs.createReadStream("/tmp/a.png")'));

// Go: imports strictly match request kind.
const goForm = generate("go", form);
for (const pkg of ['"bytes"', '"mime/multipart"', '"os"', '"path/filepath"']) assert.ok(goForm.includes(pkg), pkg);
assert.ok(goForm.includes('writer.FormDataContentType()'));
assert.ok(generate("go", bin).includes('"os"'));
assert.ok(!generate("go", bin).includes('"strings"'));

// C#: form omits Content-Type override on content; binary & raw attach it to content.
assert.ok(!generate("csharp", form).includes("content.Headers.ContentType"));
assert.ok(generate("csharp", bin).includes('MediaTypeHeaderValue.Parse("image/png")'));

// HTTP: invalid URL falls back cleanly; root URL uses "/"; multipart includes boundary & MIME.
assert.ok(generate("http", { method: "GET", url: "{{base}}/items", headers: [], body: null }).startsWith("GET {{base}}/items HTTP/1.1\n"));
assert.ok(!generate("http", { method: "GET", url: "{{base}}/items", headers: [], body: null }).includes("Host:"));
assert.ok(generate("http", { method: "GET", url: "https://x.test", headers: [], body: null }).startsWith("GET / HTTP/1.1\nHost: x.test\n"));
const httpForm = generate("http", form);
assert.ok(httpForm.includes("Content-Type: multipart/form-data; boundary="));
assert.ok(httpForm.includes('filename="a.pdf"'));
assert.ok(httpForm.includes("Content-Type: application/pdf"));
assert.ok(generate("http", bin).includes("(contents of /tmp/a.png)"));

// ----- More stripJsonComments & isJsonType edge cases -----
assert.strictEqual(stripJsonComments(null), "");
assert.strictEqual(stripJsonComments(undefined), "");
assert.strictEqual(stripJsonComments(""), "");
assert.strictEqual(stripJsonComments('{"a": 1}'), '{"a": 1}');
assert.strictEqual(stripJsonComments('{"u": "https://a.test/x/*y*/", "q": "a\\" // keep"}'), '{"u": "https://a.test/x/*y*/", "q": "a\\" // keep"}');
assert.strictEqual(stripJsonComments('{\n  "p": "c:\\\\" // trailing\n}'), '{\n  "p": "c:\\\\"\n}');
assert.strictEqual(stripJsonComments('{\n  /* line1\n     line2\n  */\n  "a": 1\n}'), '{\n  "a": 1\n}');
assert.strictEqual(stripJsonComments('{"a": 1} /* unclosed'), '{"a": 1}');
assert.strictEqual(stripJsonComments('\n\n// head\n{"a": 1}\n// tail\n\n'), '{"a": 1}');

assert.ok(isJsonType("APPLICATION/JSON"));
assert.ok(isJsonType("application/vnd.api+json; charset=utf-8"));
assert.ok(isJsonType("text/json"));
assert.ok(!isJsonType("application/jsonish"));
assert.ok(!isJsonType(""));
assert.ok(!isJsonType(null));
assert.ok(!isJsonType(undefined));

// ----- More highlight edge cases -----
assert.deepStrictEqual(highlight("curl", ""), []);
assert.deepStrictEqual(highlight("curl", null), []);
assert.deepStrictEqual(highlight("unknown-lang", "--flag"), [{ text: "--flag", cls: "syn-key" }]);

// Exact reconstruction with tricky inputs across every language.
for (const l of LANGUAGES) {
  const code = generate(l.id, trickyForm);
  assert.strictEqual(highlight(l.id, code).map((t) => t.text).join(""), code, `highlight tricky ${l.id}`);
}

const httpTokens = highlight("http", generate("http", raw));
assert.strictEqual(httpTokens[0].cls, "syn-lit");
assert.strictEqual(httpTokens[0].text, "POST");
assert.ok(httpTokens.some((t) => t.cls === "syn-key" && t.text === "Host"));
assert.ok(httpTokens.some((t) => t.cls === "syn-punc" && t.text === ":"));
assert.ok(httpTokens.some((t) => t.cls === "syn-str" && t.text === " x.test"));

const bashTokens = highlight("bash", generate("bash", raw));
assert.ok(bashTokens.some((t) => t.cls === "syn-com" && t.text === "#!/usr/bin/env bash"));
assert.ok(bashTokens.some((t) => t.cls === "syn-lit" && t.text === "set"));
assert.ok(bashTokens.some((t) => t.cls === "syn-key" && t.text === "--silent"));

const psTokens = highlight("powershell", generate("powershell", raw));
assert.ok(psTokens.some((t) => t.cls === "syn-lit" && t.text === "Invoke-RestMethod"));
assert.ok(psTokens.some((t) => t.cls === "syn-lit" && t.text === "ConvertTo-Json"));
assert.ok(psTokens.some((t) => t.cls === "syn-key" && t.text === "$body"));
assert.ok(psTokens.some((t) => t.cls === "syn-str" && t.text === `'{"n":"it''s"}'`));

// URLs containing // are not highlighted as comments in JS/Go/Java/C#/PHP.
for (const id of ["node", "axios", "go", "java", "csharp", "php"]) {
  const toks = highlight(id, generate(id, get));
  assert.ok(!toks.some((t) => t.cls === "syn-com"), `${id} should not treat https:// as a comment`);
}
assert.ok(highlight("node", "const n = 42.5; // note").some((t) => t.cls === "syn-num" && t.text === "42.5"));
assert.ok(highlight("node", "const n = 42.5; // note").some((t) => t.cls === "syn-com" && t.text === "// note"));

console.log("snippets: all tests passed");
