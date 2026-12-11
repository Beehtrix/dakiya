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

console.log("snippets: all tests passed");
