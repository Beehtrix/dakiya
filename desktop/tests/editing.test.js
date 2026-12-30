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

// ----- Additional lineRange edge cases -----
assert.deepStrictEqual(lineRange("", 0), { start: 0, end: 0 });
assert.deepStrictEqual(lineRange("hello", 0), { start: 0, end: 5 });
assert.deepStrictEqual(lineRange("hello", 3), { start: 0, end: 5 });
assert.deepStrictEqual(lineRange("hello", 5), { start: 0, end: 5 });
assert.deepStrictEqual(lineRange("ab\ncd\nef", 2), { start: 0, end: 2 });
assert.deepStrictEqual(lineRange("ab\n\nef", 3), { start: 3, end: 3 });
assert.deepStrictEqual(lineRange("ab\ncd\n", 6), { start: 6, end: 6 });

// ----- Additional toggleComment edge cases -----
// Single empty line: comments it and shifts cursor right, then uncomments back to 0.
r = apply("", 0, 0);
assert.strictEqual(r.text, "// ");
assert.strictEqual(r.s, 3);
assert.strictEqual(r.e, 3);
r = apply(r.text, r.s, r.e);
assert.strictEqual(r.text, "");
assert.strictEqual(r.s, 0);
assert.strictEqual(r.e, 0);

// Cursor inside leading indentation before text stays put when commenting.
r = apply('    "a": 1', 1, 1);
assert.strictEqual(r.text, '    // "a": 1');
assert.strictEqual(r.s, 1);
assert.strictEqual(r.e, 1);

// Cursor right at the start of line stays >= 0 when uncommenting "// " or "//".
r = apply("// foo", 0, 0);
assert.strictEqual(r.text, "foo");
assert.strictEqual(r.s, 0);
r = apply("//foo", 2, 2);
assert.strictEqual(r.text, "foo");
assert.strictEqual(r.s, 0);
r = apply("  //foo", 5, 5);
assert.strictEqual(r.text, "  foo");
assert.strictEqual(r.s, 3);

// Multi-line selection starting mid-line and ending mid-line adjusts both selection bounds.
r = apply('  "a": 1,\n  "b": 2', 5, 16);
assert.strictEqual(r.text, '  // "a": 1,\n  // "b": 2');
assert.strictEqual(r.s, 8);
assert.strictEqual(r.e, 22);
r = apply(r.text, r.s, r.e);
assert.strictEqual(r.text, '  "a": 1,\n  "b": 2');
assert.strictEqual(r.s, 5);
assert.strictEqual(r.e, 16);

// Selection ending at the start of a trailing line leaves that line untouched and updates selEnd.
r = apply("a\nb\nc", 0, 4);
assert.strictEqual(r.s, 3);
assert.strictEqual(r.e, 10);

// Commenting lines with unequal indentation uses minimum non-blank indent (0 here).
r = apply('a\n    b\n  c', 0, 11);
assert.strictEqual(r.text, '// a\n//     b\n//   c');

// Multi-line blank-only selection leaves blank lines unchanged.
r = apply("   \n\n  ", 0, 7);
assert.strictEqual(r.text, "   \n\n  ");

// Mixed commented + uncommented indented lines comments all filled lines at shared indent.
r = apply('  // a\n    b\n\n  c', 0, 17);
assert.strictEqual(r.text, '  // // a\n  //   b\n\n  // c');

// ----- Additional JSON check edge cases -----
// null / undefined inputs are ignored.
assert.strictEqual(err(null), null);
assert.strictEqual(err(undefined), null);

// Empty structures, numbers, unicode escapes, all valid JSON escapes, variables, and comments.
assert.strictEqual(err("{}"), null);
assert.strictEqual(err("[]"), null);
assert.strictEqual(err('[0, -0, 42, 0.25, 1e10, 1E-5, 2e+3]'), null);
assert.strictEqual(err('["\\u00e9", "\\uD83D\\uDE00", "\\"\\\\\\/\\b\\f\\n\\r\\t"]'), null);
assert.strictEqual(err('[\n  {{first}},\n  /* multi\n     line */\n  "https://a.test/x//y"\n] // eof comment'), null);
assert.strictEqual(err('{\n  "k" /* c */ : /* c */ {{val}} // c\n}'), null);
assert.strictEqual(err('{"a": 1} // trailing comment with no newline'), null);

// always: true allows valid scalar JSON values and variables.
for (const scalar of ["true", "false", "null", "42", "-3.14", '"ok"', "{{var}}"]) {
  assert.strictEqual(jsonLint(scalar, { always: true }), null, scalar);
}

// Comments: unclosed block comment.
assert.match(err('{\n  /* open\n  "a": 1\n}').message, /Comment is not closed/);
assert.strictEqual(at('{\n  /* open\n}'), "/*");

// Variables: unclosed {{.
assert.match(err('{"a": {{unclosed}').message, /Variable is not closed/);

// Strings: invalid unicode escape, short unicode escape, invalid escape, trailing backslash, control chars.
assert.match(err('{"a": "\\u123g"}').message, /\\u needs four hex digits/);
assert.match(err('{"a": "\\u12"}').message, /\\u needs four hex digits/);
assert.match(err('{"a": "\\x"}').message, /Invalid escape \\x/);
assert.match(err('{"a": "\\a"}').message, /Invalid escape \\a/);
assert.match(err('{"a": "\\').message, /Invalid escape \\/);
assert.match(err('{"a": "tab\there"}').message, /Control character/);
assert.strictEqual(at('{"a": "tab\there"}'), "\t");
assert.match(err('{"a": "unclosed').message, /String is not closed/);

// Numbers: leading zero, trailing dot, bare minus, hex literal.
for (const badNum of ["01", "1.", "-", "0x10", "1e"]) {
  const e = err(`[${badNum}]`);
  assert.ok(e, `expected error for ${badNum}`);
  assert.match(e.message, /not a valid value/, badNum);
}

// Quotes, keys, colons, commas, unexpected tokens, nested errors.
assert.match(err("{'a': 1}").message, /Use double quotes for property names/);
assert.match(err('{"a": \'x\'}').message, /Use double quotes for strings/);
assert.match(err("{a: 1}").message, /Property name in double quotes expected/);
assert.match(err('{"a"').message, /Colon expected/);
assert.match(err('[1, 2,]').message, /Trailing comma before \]/);
assert.strictEqual(at('[1, 2,]'), ",");
assert.match(err('{"a": }').message, /Value expected before \}/);
assert.match(err('[, 1]').message, /Value expected before ,/);
assert.match(err('[1,,2]').message, /Value expected before ,/);
assert.match(err('[1 2]').message, /Comma or \] expected/);
assert.match(err('{"a": [{"b": 1}]').message, /Expected \} before the end/);
assert.match(err('{"a": 1,').message, /Expected \} before the end/);

// Underline stays clamped to the error's line for multi-line errors.
const multilineStrErr = err('{"a": "line1\nline2"}');
assert.ok(multilineStrErr);
assert.strictEqual(multilineStrErr.start, 6);
assert.strictEqual(multilineStrErr.end, 12);

console.log("editing: all tests passed");
