const assert = require("assert");
const { MASK, substitute, resolveDraft, rowsToText, textToRows, utf8ToBase64, buildRequest } = require("../src/request-utils.js");

function baseDraft(overrides = {}) {
  return {
    method: "GET",
    url: "https://example.com/items",
    params: [],
    headers: [],
    bodyType: "none",
    bodyRaw: "",
    bodyFields: [],
    authType: "none",
    auth: { token: "", username: "", password: "" },
    ...overrides,
  };
}

// --- substitute ---
assert.strictEqual(substitute("{{baseUrl}}/v1", { baseUrl: "https://api.test" }), "https://api.test/v1");
assert.strictEqual(substitute("{{  api.key-1  }}", { "api.key-1": "abc" }), "abc");
assert.strictEqual(substitute("{{missing}}", {}), "{{missing}}");
assert.strictEqual(substitute("{{toString}}", {}), "{{toString}}"); // prototype key must NOT substitute
assert.strictEqual(substitute(null, {}), "");
assert.strictEqual(substitute("{{empty}}", { empty: "" }), "");
assert.throws(() => substitute("Bearer {{token}}", { token: MASK }), /Secret "token" needs editor access/);

// --- resolveDraft ---
const resolved = resolveDraft(
  baseDraft({
    url: "{{base}}/users/{{id}}",
    params: [{ key: "{{p}}", value: "{{v}}", enabled: true }],
    headers: [{ key: "X-App", value: "{{app}}", enabled: true }],
    bodyType: "raw",
    bodyRaw: '{"user":"{{name}}"}',
    bodyFields: [{ key: "f", value: "{{fv}}", enabled: true }],
    authType: "basic",
    auth: { token: "{{tok}}", username: "{{u}}", password: "{{pw}}" },
  }),
  { base: "https://api.test", id: "42", p: "q", v: "ok", app: "dakiya", name: "Asha", fv: "1", tok: "t", u: "me", pw: "s" },
);
assert.strictEqual(resolved.url, "https://api.test/users/42");
assert.deepStrictEqual(resolved.params, [{ key: "q", value: "ok", enabled: true }]);
assert.deepStrictEqual(resolved.headers, [{ key: "X-App", value: "dakiya", enabled: true }]);
assert.strictEqual(resolved.bodyRaw, '{"user":"Asha"}');
assert.deepStrictEqual(resolved.bodyFields, [{ key: "f", value: "1", enabled: true }]);
assert.deepStrictEqual(resolved.auth, { token: "t", username: "me", password: "s" });

// --- rowsToText / textToRows ---
const sampleRows = [
  { key: "Accept", value: "application/json", enabled: true },
  { key: "X-Debug", value: "1", enabled: false },
  { key: "Note", value: "a\tb\nc", enabled: true },
];
const serialized = rowsToText(sampleRows);
assert.strictEqual(serialized, "Accept\tapplication/json\n// X-Debug\t1\nNote\ta b c");
assert.deepStrictEqual(textToRows(serialized), [
  { key: "Accept", value: "application/json", enabled: true },
  { key: "X-Debug", value: "1", enabled: false },
  { key: "Note", value: "a b c", enabled: true },
]);
assert.deepStrictEqual(textToRows("Authorization: Bearer abc\r\n// X-Old: 2\nBareKey\n   \n"), [
  { key: "Authorization", value: "Bearer abc", enabled: true },
  { key: "X-Old", value: "2", enabled: false },
  { key: "BareKey", value: "", enabled: true },
]);

// --- utf8ToBase64 ---
assert.strictEqual(utf8ToBase64("user:pass"), "dXNlcjpwYXNz");
assert.strictEqual(Buffer.from(utf8ToBase64("asha:नागरिक"), "base64").toString("utf8"), "asha:नागरिक");

// --- buildRequest ---
assert.throws(() => buildRequest(baseDraft({ url: "not-a-url" })), /Enter a full URL/);

// Query params + disabled/blank filtering
const req1 = buildRequest(
  baseDraft({
    url: "https://example.com/search?existing=1",
    params: [
      { key: "q", value: "hello world", enabled: true },
      { key: "skip", value: "no", enabled: false },
      { key: "   ", value: "blank", enabled: true },
    ],
  }),
);
assert.strictEqual(req1.url, "https://example.com/search?existing=1&q=hello+world");

// Auth headers (bearer + basic UTF-8 + no duplicate when Headers tab sets Authorization)
const reqBearer = buildRequest(baseDraft({ authType: "bearer", auth: { token: "tok123", username: "", password: "" } }));
assert.deepStrictEqual(reqBearer.headers, [{ key: "Authorization", value: "Bearer tok123" }]);

const reqBasic = buildRequest(baseDraft({ authType: "basic", auth: { token: "", username: "asha", password: "pw" } }));
assert.deepStrictEqual(reqBasic.headers, [{ key: "Authorization", value: `Basic ${utf8ToBase64("asha:pw")}` }]);

const reqCustomAuth = buildRequest(
  baseDraft({
    headers: [{ key: "authorization", value: "ApiKey custom", enabled: true }],
    authType: "bearer",
    auth: { token: "should-not-duplicate", username: "", password: "" },
  }),
);
assert.deepStrictEqual(reqCustomAuth.headers, [{ key: "authorization", value: "ApiKey custom" }]);

// Raw JSON comment stripping & default Content-Type
const reqJson = buildRequest(
  baseDraft({
    method: "POST",
    bodyType: "raw",
    bodyRaw: '{\n  // comment\n  "a": 1 /* block */\n}',
  }),
);
assert.deepStrictEqual(reqJson.headers, [{ key: "Content-Type", value: "application/json" }]);
assert.deepStrictEqual(JSON.parse(reqJson.body), { a: 1 });

// text/plain containing commented JSON still strips comments
const reqPlainJson = buildRequest(
  baseDraft({
    method: "POST",
    headers: [{ key: "Content-Type", value: "text/plain", enabled: true }],
    bodyType: "raw",
    bodyRaw: '{\n  // imported comment\n  "ok": true\n}',
  }),
);
assert.deepStrictEqual(JSON.parse(reqPlainJson.body), { ok: true });

// text/plain containing non-JSON preserves comments verbatim
const reqPlainText = buildRequest(
  baseDraft({
    method: "POST",
    headers: [{ key: "Content-Type", value: "text/plain", enabled: true }],
    bodyType: "raw",
    bodyRaw: "hello // keep me",
  }),
);
assert.strictEqual(reqPlainText.body, "hello // keep me");

// x-www-form-urlencoded
const reqFormUrl = buildRequest(
  baseDraft({
    method: "POST",
    bodyType: "x-www-form-urlencoded",
    bodyFields: [
      { key: "a", value: "1 2", enabled: true },
      { key: "off", value: "3", enabled: false },
      { key: "f", value: "", type: "file", src: "/tmp/a.png", enabled: true },
    ],
  }),
);
assert.strictEqual(reqFormUrl.body, "a=1+2");
assert.deepStrictEqual(reqFormUrl.headers, [{ key: "Content-Type", value: "application/x-www-form-urlencoded" }]);

// form-data
const reqMultipart = buildRequest(
  baseDraft({
    method: "POST",
    bodyType: "form-data",
    bodyFields: [
      { key: "name", value: "dakiya", type: "text", enabled: true },
      { key: "file", value: "", type: "file", src: "/tmp/doc.pdf", enabled: true },
      { key: "skip", value: "x", type: "text", enabled: false },
    ],
  }),
);
assert.strictEqual(reqMultipart.body, null);
assert.deepStrictEqual(reqMultipart.form, [
  { key: "name", value: "dakiya", kind: "text", src: "" },
  { key: "file", value: "", kind: "file", src: "/tmp/doc.pdf" },
]);
assert.throws(
  () => buildRequest(baseDraft({ method: "POST", bodyType: "form-data", bodyFields: [{ key: "doc", type: "file", src: "" }] })),
  /Choose a file for the form field "doc"/,
);

// binary
const reqBin = buildRequest(baseDraft({ method: "PUT", bodyType: "binary", bodyFields: [{ type: "file", src: "/tmp/x.bin" }] }));
assert.strictEqual(reqBin.file, "/tmp/x.bin");
assert.strictEqual(reqBin.body, null);
assert.throws(() => buildRequest(baseDraft({ method: "PUT", bodyType: "binary", bodyFields: [] })), /Choose a file for the binary body/);

console.log("request-utils: all tests passed");
