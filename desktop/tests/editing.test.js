// Run: node tests/editing.test.js   (plain Node, no dependencies)
const assert = require("assert");
const { toggleComment, jsonLint, lineRange } = require("../src/editing.js");

const apply = (text, s, e) => {
  const r = toggleComment(text, s, e);
  return { text: text.slice(0, r.from) + r.text + text.slice(r.to), s: r.selStart, e: r.selEnd };
};

// One line, cursor anywhere: comment at the indent, then back.
let r = apply('{\n  "a": 1,\n}', 5, 5);
assert.strictEqual(r.text, '{\n  // "a": 1,\n}');
assert.strictEqual(r.s, 8);
r = apply(r.text, r.s, r.e);
assert.strictEqual(r.text, '{\n  "a": 1,\n}');
assert.strictEqual(r.s, 5);

// Several lines share the smallest indent; blank lines stay as they are.
r = apply('  "a": 1,\n\n    "b": 2', 0, 22);
assert.strictEqual(r.text, '  // "a": 1,\n\n  //   "b": 2');
r = apply(r.text, 0, r.text.length);
assert.strictEqual(r.text, '  "a": 1,\n\n    "b": 2');

// Mixed lines (some commented): comments all of them.
assert.strictEqual(apply("// a\nb", 0, 6).text, "// // a\n// b");
// A selection ending at the start of the next line leaves that line alone.
assert.strictEqual(apply("a\nb\nc", 0, 4).text, "// a\n// b\nc");
assert.deepStrictEqual(lineRange("ab\ncd", 4), { start: 3, end: 5 });

// ----- JSON check -----
const err = (text) => jsonLint(text);
const at = (text) => {
  const e = err(text);
  return e && text.slice(e.start, e.end);
};
assert.strictEqual(err('{"a": 1, "b": [true, null, -1.5e3, "x\\n"]}'), null);
assert.strictEqual(err('// note\n{\n  "a": {{id}}, /* c */ "b": "{{name}}"\n}'), null);
assert.strictEqual(err("plain text, not JSON"), null);
assert.strictEqual(err(""), null);
assert.strictEqual(err("// only comments"), null);
// Missing comma: the next key is marked.
assert.strictEqual(at('{\n  "a": 1\n  "b": 2\n}'), '"b"');
assert.match(err('{\n  "a": 1\n  "b": 2\n}').message, /Comma/);
// Trailing comma, single quotes, bare words, missing colon, unclosed string, missing brace.
assert.strictEqual(at('{"a": 1,}'), ",");
assert.strictEqual(at("{'a': 1}"), "'a'");
assert.strictEqual(at('{"a": web}'), "web");
assert.strictEqual(at('{"a" 1}'), "1");
assert.strictEqual(at('{"a": "x\n}'), '"x');
assert.strictEqual(at('{\n  "a": 1\n'), "1");
assert.match(err('{\n  "a": 1\n').message, /Expected }/);
assert.strictEqual(at('{"a": 1} x'), "x");
assert.strictEqual(at('[1, 2'), "2");

// A body sent as JSON is checked whatever it starts with.
assert.strictEqual(jsonLint('"page": 1\n{}'), null);
assert.match(jsonLint('"page": 1\n{}', { always: true }).message, /wrap the body in/);
assert.match(jsonLint('{}\n{}', { always: true }).message, /after the end/);
assert.strictEqual(jsonLint("hello", { always: true }).start, 0);
assert.strictEqual(jsonLint("// x\n", { always: true }), null);

console.log("editing: all tests passed");
