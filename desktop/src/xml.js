// XML helpers for the body and response editors: colouring, a well-formedness check and
// Beautify. Pure functions with no access to the page (tests: tests/xml.test.js).
//
// One scanner does both jobs, so the colours and the error always agree. It does not resolve
// namespaces or DTDs; it checks what a parser would refuse first: unclosed or mismatched tags,
// bad attributes, a missing or second root, stray < or &. {{variables}} are allowed anywhere
// (they are masked first), so a body written for sending can use them.
(function (root) {
  "use strict";

  // Whether a Content-Type means XML (application/xml, text/xml, application/soap+xml, ...).
  const isXmlType = (type) => /(^|\/|\+)xml\b/i.test(String(type || "").split(";")[0].trim());

  const NAME = /[A-Za-z_:À-￿][\w:.\-·À-￿]*/y;
  const ENTITY = /&(?:#\d+|#x[0-9a-fA-F]+|[A-Za-z_][\w.\-]*);/y;

  // {{variable}} -> same-length run of "x", so offsets stay the same.
  function mask(text) {
    return text.replace(/\{\{[^{}\n]*\}\}/g, (m) => "x".repeat(m.length));
  }

  // Returns { tokens: [{ start, end, cls }], nodes, error }.
  //   cls: syn-key (tag name), syn-num (attribute name), syn-str (attribute value),
  //        syn-punc (< > / =), syn-com (comment), syn-lit (<? ?>, <! >, CDATA)
  //   nodes: a flat list of { type, start, end, name } for the formatter
  //   error: first problem as { start, end, message }, or null
  function scan(input) {
    const src = mask(String(input ?? ""));
    const n = src.length;
    const tokens = [];
    const nodes = [];
    let error = null;
    const stack = []; // open elements: { name, start, end }
    let roots = 0;
    let i = 0;

    const fail = (start, end, message) => {
      if (!error) error = { start, end: Math.max(end, start + 1), message };
    };
    const tok = (start, end, cls) => {
      if (end > start) tokens.push({ start, end, cls });
    };
    const lineEnd = (p) => {
      const e = src.indexOf("\n", p);
      return e < 0 ? n : e;
    };
    const nameAt = (p) => {
      NAME.lastIndex = p;
      return NAME.test(src) ? src.slice(p, NAME.lastIndex) : null;
    };

    function text(from) {
      // Plain text up to the next <. Checks & and text outside the root.
      let end = src.indexOf("<", from);
      if (end < 0) end = n;
      const chunk = src.slice(from, end);
      if (!stack.length && /\S/.test(chunk)) {
        const at = from + chunk.search(/\S/);
        fail(at, at + 1, roots ? "Text after the root element" : "Text before the root element");
      }
      for (let p = chunk.indexOf("&"); p !== -1; p = chunk.indexOf("&", p + 1)) {
        ENTITY.lastIndex = from + p;
        if (!ENTITY.test(src)) fail(from + p, from + p + 1, "Unescaped &: write &amp;");
      }
      if (chunk.trim() || stack.length) nodes.push({ type: "text", start: from, end });
      return end;
    }

    function tag() {
      const start = i;
      const closing = src[i + 1] === "/";
      let p = i + (closing ? 2 : 1);
      const name = nameAt(p);
      if (!name) {
        fail(i, i + 1, "Unexpected <: write &lt; or start a tag name");
        tok(i, i + 1, "syn-punc");
        i += 1;
        return;
      }
      tok(start, p, "syn-punc");
      tok(p, p + name.length, "syn-key");
      p += name.length;

      if (closing) {
        while (p < n && /\s/.test(src[p]) && src[p] !== "\n") p++;
        if (src[p] !== ">") {
          fail(start, p + 1, `Closing tag </${name}> is missing its >`);
          i = Math.min(n, Math.max(p, start + 1));
          return;
        }
        tok(p, p + 1, "syn-punc");
        i = p + 1;
        const open = stack.pop();
        if (!open) fail(start, i, `</${name}> has no matching opening tag`);
        else if (open.name !== name) {
          fail(start, i, `Expected </${open.name}> but found </${name}>`);
          // Recover: a closing tag that matches an outer element closes the ones inside it.
          const k = stack.findIndex((s) => s.name === name);
          if (k >= 0) stack.length = k;
          else stack.push(open);
        }
        nodes.push({ type: "close", start, end: i, name });
        return;
      }

      // Attributes.
      const seen = new Set();
      for (;;) {
        const wsStart = p;
        while (p < n && /\s/.test(src[p])) p++;
        if (src[p] === ">" || (src[p] === "/" && src[p + 1] === ">") || p >= n) break;
        if (p === wsStart) {
          fail(p, p + 1, `Put a space between attributes in <${name}>`);
        }
        const attr = nameAt(p);
        if (!attr) {
          const e = Math.min(n, lineEnd(p), p + 1);
          fail(p, e, `Unexpected "${src[p]}" inside <${name}>`);
          tok(p, e, "syn-punc");
          p = e;
          if (src[p - 1] === "<") break;
          continue;
        }
        tok(p, p + attr.length, "syn-num");
        if (seen.has(attr)) fail(p, p + attr.length, `Attribute ${attr} is repeated`);
        seen.add(attr);
        p += attr.length;
        while (p < n && /[ \t]/.test(src[p])) p++;
        if (src[p] !== "=") {
          fail(p - attr.length, p, `Attribute ${attr} needs a value: ${attr}="…"`);
          continue;
        }
        tok(p, p + 1, "syn-punc");
        p++;
        while (p < n && /[ \t]/.test(src[p])) p++;
        const q = src[p];
        if (q !== '"' && q !== "'") {
          fail(p, p + 1, "Attribute values need quotes");
          continue;
        }
        const close = src.indexOf(q, p + 1);
        if (close < 0) {
          fail(p, lineEnd(p), "Attribute value is not closed");
          tok(p, lineEnd(p), "syn-str");
          p = lineEnd(p);
          continue;
        }
        const value = src.slice(p + 1, close);
        if (value.includes("<")) fail(p + 1 + value.indexOf("<"), p + 2 + value.indexOf("<"), "< is not allowed in an attribute value: write &lt;");
        for (let a = value.indexOf("&"); a !== -1; a = value.indexOf("&", a + 1)) {
          ENTITY.lastIndex = p + 1 + a;
          if (!ENTITY.test(src)) fail(p + 1 + a, p + 2 + a, "Unescaped &: write &amp;");
        }
        tok(p, close + 1, "syn-str");
        p = close + 1;
      }

      if (p >= n) {
        fail(start, Math.min(n, start + name.length + 1), `<${name}> is not finished: add >`);
        i = n;
        return;
      }
      const selfClose = src[p] === "/";
      tok(p, p + (selfClose ? 2 : 1), "syn-punc");
      i = p + (selfClose ? 2 : 1);
      if (!stack.length) {
        roots += 1;
        if (roots > 1) fail(start, start + name.length + 1, "Only one root element is allowed");
      }
      nodes.push({ type: selfClose ? "empty" : "open", start, end: i, name });
      if (!selfClose) stack.push({ name, start, end: start + name.length + 1 });
    }

    while (i < n) {
      if (src[i] !== "<") {
        i = text(i);
        continue;
      }
      if (src.startsWith("<!--", i)) {
        const end = src.indexOf("-->", i + 4);
        if (end < 0) {
          fail(i, i + 4, "Comment is not closed: add -->");
          tok(i, n, "syn-com");
          i = n;
        } else {
          tok(i, end + 3, "syn-com");
          nodes.push({ type: "comment", start: i, end: end + 3 });
          i = end + 3;
        }
      } else if (src.startsWith("<![CDATA[", i)) {
        const end = src.indexOf("]]>", i + 9);
        if (end < 0) {
          fail(i, i + 9, "CDATA section is not closed: add ]]>");
          tok(i, n, "syn-lit");
          i = n;
        } else {
          if (!stack.length) fail(i, i + 9, "CDATA outside the root element");
          tok(i, end + 3, "syn-lit");
          nodes.push({ type: "cdata", start: i, end: end + 3 });
          i = end + 3;
        }
      } else if (src.startsWith("<?", i)) {
        const end = src.indexOf("?>", i + 2);
        if (end < 0) {
          fail(i, i + 2, "Declaration is not closed: add ?>");
          tok(i, n, "syn-lit");
          i = n;
        } else {
          tok(i, end + 2, "syn-lit");
          nodes.push({ type: "pi", start: i, end: end + 2 });
          i = end + 2;
        }
      } else if (src.startsWith("<!", i)) {
        // <!DOCTYPE ...> with an optional [ internal subset ].
        let p = i + 2;
        let depth = 0;
        while (p < n && !(src[p] === ">" && depth === 0)) {
          if (src[p] === "[") depth++;
          else if (src[p] === "]") depth = Math.max(0, depth - 1);
          p++;
        }
        if (p >= n) {
          fail(i, i + 2, "<! is not closed: add >");
          tok(i, n, "syn-lit");
          i = n;
        } else {
          tok(i, p + 1, "syn-lit");
          nodes.push({ type: "doctype", start: i, end: p + 1 });
          i = p + 1;
        }
      } else {
        tag();
      }
    }

    if (!error && stack.length) {
      const open = stack[stack.length - 1];
      fail(open.start, open.end, `<${open.name}> is never closed: add </${open.name}>`);
    }
    if (!error && !roots && /\S/.test(src)) fail(0, 1, "No root element");
    return { tokens, nodes, error };
  }

  // The first problem, or null. Empty text is not an error.
  function xmlLint(text) {
    const s = String(text ?? "");
    if (!s.trim()) return null;
    return scan(s).error;
  }

  // Colour ranges for the editors: sorted, not overlapping.
  function xmlRanges(text) {
    return scan(text).tokens;
  }

  function lineOf(text, pos) {
    let line = 1;
    for (let p = text.indexOf("\n"); p !== -1 && p < pos; p = text.indexOf("\n", p + 1)) line++;
    return line;
  }

  // Re-indents with two spaces. Throws an Error ("Line 3: …") when the XML is not well-formed.
  // Text is never changed: elements with only text stay on one line, and mixed content
  // (text beside child elements) is left exactly as written, since whitespace may matter there.
  function beautifyXml(input) {
    const text = String(input ?? "");
    const { nodes, error } = scan(text);
    if (error) throw new Error(`Line ${lineOf(text, error.start)}: ${error.message}`);

    // Build a tree from the flat list.
    const top = { children: [] };
    const path = [top];
    for (const nd of nodes) {
      const parent = path[path.length - 1];
      if (nd.type === "open") {
        const el = { ...nd, children: [] };
        parent.children.push(el);
        path.push(el);
      } else if (nd.type === "close") {
        const el = path.pop();
        el.closeStart = nd.start;
        el.closeEnd = nd.end;
      } else parent.children.push(nd);
    }

    const out = [];
    const pad = (d) => "  ".repeat(d);
    const raw = (a, b) => text.slice(a, b);
    const blank = (nd) => nd.type === "text" && !raw(nd.start, nd.end).trim();

    function emit(nd, depth) {
      if (nd.type === "text") {
        const t = raw(nd.start, nd.end).trim();
        if (t) out.push(pad(depth) + t);
        return;
      }
      if (nd.type !== "open") {
        out.push(pad(depth) + raw(nd.start, nd.end));
        return;
      }
      const openTag = raw(nd.start, nd.end);
      const closeTag = raw(nd.closeStart, nd.closeEnd);
      const kids = nd.children.filter((k) => !blank(k));
      if (!kids.length) {
        out.push(pad(depth) + openTag + closeTag);
        return;
      }
      const onlyText = kids.every((k) => k.type === "text" || k.type === "cdata");
      const hasText = kids.some((k) => k.type === "text");
      const hasTags = kids.some((k) => k.type === "open" || k.type === "empty");
      if (onlyText || (hasText && hasTags)) {
        // Text only, or mixed content: written back exactly as it was.
        out.push(pad(depth) + openTag + raw(nd.end, nd.closeStart) + closeTag);
        return;
      }
      out.push(pad(depth) + openTag);
      for (const k of kids) emit(k, depth + 1);
      out.push(pad(depth) + closeTag);
    }
    for (const nd of top.children) emit(nd, 0);
    return out.join("\n");
  }

  const api = { isXmlType, scan, xmlLint, xmlRanges, beautifyXml };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.FiberlineXml = api;
})(typeof window !== "undefined" ? window : this);
