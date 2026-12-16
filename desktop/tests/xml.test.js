// Run: node tests/xml.test.js   (plain Node, no dependencies)
const assert = require("assert");
const { isXmlType, xmlLint, xmlRanges, beautifyXml } = require("../src/xml.js");

// Content types.
for (const t of ["application/xml", "text/xml; charset=utf-8", "application/soap+xml", "image/svg+xml", "application/atom+xml"]) assert.ok(isXmlType(t), t);
for (const t of ["application/json", "text/html", "", null, "application/xmlish"]) assert.ok(!isXmlType(t), String(t));

// Valid documents.
const ok = [
  "",
  "   ",
  '<?xml version="1.0" encoding="UTF-8"?>\n<a><b x="1" y=\'2\'>text &amp; more</b><c/><!-- note --><![CDATA[ <raw> & ]]></a>',
  '<!DOCTYPE note [<!ENTITY w "x">]><note/>',
  '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><m:Get xmlns:m="urn:x"><m:Id>{{id}}</m:Id></m:Get></soap:Body></soap:Envelope>',
  '<a b="{{token}}">{{name}}</a>',
  "<a>&#169; &#xA9; &lt;</a>",
];
for (const x of ok) assert.strictEqual(xmlLint(x), null, x);

// Problems: message and where it points.
function bad(text, part, at) {
  const e = xmlLint(text);
  assert.ok(e, `expected an error: ${text}`);
  assert.ok(e.message.includes(part), `${e.message} should mention ${part}`);
  if (at !== undefined) assert.strictEqual(e.start, at, `${text} -> ${e.start}`);
}
bad("<a><b></a>", "Expected </b>", 6);
bad("<a>", "never closed", 0);
bad("</a>", "no matching", 0);
bad("<a/><b/>", "Only one root", 4);
bad("hello", "Text before");
bad("<a/>tail", "Text after", 4);
bad("<a>1 < 2</a>", "Unexpected <", 5);
bad("<a>x & y</a>", "Unescaped &", 5);
bad('<a b=1/>', "need quotes");
bad('<a b="1" b="2"/>', "repeated", 9);
bad('<a b/>', "needs a value");
bad('<a b="1"c="2"/>', "space between");
bad("<a><!-- open</a>", "Comment is not closed", 3);
bad("<a><![CDATA[x</a>", "CDATA");
bad("<a", "not finished");
bad('<a b="x<y"/>', "< is not allowed");
bad("<a>\n  <b>\n</a>", "Expected </b>");

// Colours: tag, attribute, value, comment.
const classes = (t) => xmlRanges(t).map((r) => `${t.slice(r.start, r.end)}:${r.cls}`);
assert.deepStrictEqual(classes('<a k="v"/>'), ["<:syn-punc", "a:syn-key", "k:syn-num", "=:syn-punc", '"v":syn-str', "/>:syn-punc"]);
assert.deepStrictEqual(classes("<!--c-->"), ["<!--c-->:syn-com"]);
// Ranges are sorted and never overlap (the editor relies on it).
const sample = '<?xml version="1.0"?><a x="1"><b>t</b><!--c--><![CDATA[d]]></a>';
const r = xmlRanges(sample);
for (let k = 1; k < r.length; k++) assert.ok(r[k].start >= r[k - 1].end, "overlap");
// Variables keep their length, so colours line up.
assert.strictEqual(xmlLint('<a b="{{x}}"/>'), null);

// Beautify.
assert.strictEqual(
  beautifyXml('<?xml version="1.0"?><a><b>1</b><c x="1"><d/></c><!--n--></a>'),
  '<?xml version="1.0"?>\n<a>\n  <b>1</b>\n  <c x="1">\n    <d/>\n  </c>\n  <!--n-->\n</a>',
);
// Already formatted text stays the same (idempotent).
const pretty = beautifyXml("<a>\n\n  <b>\n<c>x</c></b>\n</a>");
assert.strictEqual(pretty, "<a>\n  <b>\n    <c>x</c>\n  </b>\n</a>");
assert.strictEqual(beautifyXml(pretty), pretty);
// Text is never changed; mixed content is kept as written.
assert.strictEqual(beautifyXml("<p>Hello <b>big</b>  world</p>"), "<p>Hello <b>big</b>  world</p>");
assert.strictEqual(beautifyXml("<a><b>  spaced  </b></a>"), "<a>\n  <b>  spaced  </b>\n</a>");
assert.strictEqual(beautifyXml("<a><b></b><c>\n</c></a>"), "<a>\n  <b></b>\n  <c></c>\n</a>");
assert.strictEqual(beautifyXml('<a><![CDATA[ <x> ]]></a>'), "<a><![CDATA[ <x> ]]></a>");
// Variables pass through untouched.
assert.strictEqual(beautifyXml("<a><b>{{v}}</b></a>"), "<a>\n  <b>{{v}}</b>\n</a>");
// Bad XML throws with the line.
assert.throws(() => beautifyXml("<a>\n<b>\n</a>"), /Line 3: Expected <\/b>/);
assert.strictEqual(beautifyXml(""), "");

console.log("xml tests passed");
