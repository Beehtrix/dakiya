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

console.log("snippets: all tests passed");
