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

// ----- Additional content type edge cases -----
for (const t of ["APPLICATION/XML", "application/rss+xml; charset=UTF-8", "text/xml"]) assert.ok(isXmlType(t), t);
for (const t of ["text/xmlish", undefined, "multipart/form-data"]) assert.ok(!isXmlType(t), String(t));

// ----- Additional valid XML documents -----
const moreOk = [
  null,
  undefined,
  '<?xml version="1.0"?><!-- before --><root/><!-- after --><?pi data?>',
  '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://example.com"><root/>',
  '<café>naïve</café>',
  '<a   x="it\'s"\n     y=\'say "hi"\'   />',
  '<a/>',
  '<a />',
  '<a></a>',
  '<a><![CDATA[<raw> & ] ]] {{var}}]]></a>',
  '<a></a   >',
  '<a>&amp;&lt;&gt;&quot;&apos;&#65;&#x1F600;</a>',
  '<a><ns:item-1.2_3 ns:attr="{{v}}">{{a}}{{b}}</ns:item-1.2_3></a>',
];
for (const x of moreOk) assert.strictEqual(xmlLint(x), null, String(x));

// ----- Additional error & malformed XML edge cases -----
bad('<?xml version="1.0"', "Declaration is not closed", 0);
bad('<!DOCTYPE note', "<! is not closed", 0);
bad('<!DOCTYPE note [<!ENTITY x "1">', "<! is not closed", 0);
bad('<![CDATA[x]]><a/>', "CDATA outside the root element", 0);
bad('<!-- only a comment -->', "No root element", 0);
bad('<?xml version="1.0"?>', "No root element", 0);
bad('<a></a', "missing its >", 3);
bad('<a !="1"/>', 'Unexpected "!"', 3);
bad('<a b="unclosed/>', "Attribute value is not closed", 5);
bad('<a b="x&y"/>', "Unescaped &", 7);
bad('<a>&;</a>', "Unescaped &", 3);
bad('<a>&123;</a>', "Unescaped &", 3);
bad('<a>&foo</a>', "Unescaped &", 3);
bad('<a/><', "Unexpected <", 4);
bad('<a><b><c></a>', "Expected </c> but found </a>", 9);
bad('<a><b><c/></b>', "<a> is never closed", 0);
bad('<a><b><![CDATA[open', "CDATA section is not closed", 6);
bad('<a><!-- unclosed', "Comment is not closed", 3);
assert.strictEqual(xmlLint(null), null);
assert.strictEqual(xmlLint(undefined), null);

// ----- scan() & xmlRanges() edge cases -----
const { scan } = require("../src/xml.js");
const complex = '<?xml version="1.0"?><!DOCTYPE r [<!ENTITY a "b">]><r x="{{tok}}"><!--c--><![CDATA[d]]></r>';
const scanned = scan(complex);
assert.strictEqual(scanned.error, null);
assert.ok(scanned.tokens.some((t) => t.cls === "syn-lit" && complex.slice(t.start, t.end) === '<?xml version="1.0"?>'));
assert.ok(scanned.tokens.some((t) => t.cls === "syn-lit" && complex.slice(t.start, t.end) === '<!DOCTYPE r [<!ENTITY a "b">]>'));
assert.ok(scanned.tokens.some((t) => t.cls === "syn-lit" && complex.slice(t.start, t.end) === '<![CDATA[d]]>'));
assert.ok(scanned.tokens.some((t) => t.cls === "syn-com" && complex.slice(t.start, t.end) === '<!--c-->'));
assert.ok(scanned.tokens.some((t) => t.cls === "syn-str" && complex.slice(t.start, t.end) === '"{{tok}}"'));
for (let k = 1; k < scanned.tokens.length; k++) {
  assert.ok(scanned.tokens[k].start >= scanned.tokens[k - 1].end, "complex overlap");
}

// Even malformed XML produces sorted, non-overlapping ranges.
for (const broken of ['<a><b></a>', '<a b="unclosed', '<a><!-- open', '<a><![CDATA[open', '<?open', '<!open', '<a !=1/>']) {
  const ranges = xmlRanges(broken);
  for (let k = 1; k < ranges.length; k++) {
    assert.ok(ranges[k].start >= ranges[k - 1].end, `overlap in ${broken}`);
  }
}

// ----- Additional beautifyXml edge cases -----
assert.strictEqual(beautifyXml(null), "");
assert.strictEqual(beautifyXml(undefined), "");
assert.strictEqual(
  beautifyXml('<?xml version="1.0"?><!DOCTYPE r><r><a/><b>text</b><c>hi <d/> bye</c><!--m--></r>'),
  '<?xml version="1.0"?>\n<!DOCTYPE r>\n<r>\n  <a/>\n  <b>text</b>\n  <c>hi <d/> bye</c>\n  <!--m-->\n</r>',
);
assert.strictEqual(beautifyXml('<a><!--m-->text</a>'), '<a>\n  <!--m-->\n  text\n</a>');
assert.strictEqual(beautifyXml('<a k="{{v}}"><b/></a>'), '<a k="{{v}}">\n  <b/>\n</a>');
const complexPretty = beautifyXml(complex);
assert.strictEqual(beautifyXml(complexPretty), complexPretty);
assert.throws(() => beautifyXml('<a>\n  <b x="1">\n    <c/>\n</a>'), /Line 4: Expected <\/b>/);

console.log("xml tests passed");
