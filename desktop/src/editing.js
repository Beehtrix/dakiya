// Text editing helpers for the body editor: line comments and a JSON checker.
//
// Pure functions with no access to the page, so they can be tested with plain Node
// (tests/editing.test.js).
(function (root) {
  "use strict";

  // Start and end (newline not included) of the line holding pos.
  function lineRange(text, pos) {
    const start = text.lastIndexOf("\n", pos - 1) + 1;
    let end = text.indexOf("\n", pos);
    if (end < 0) end = text.length;
    return { start, end };
  }

  // Ctrl+/ : comments out the lines of the selection with "// ", or uncomments them when every
  // non-blank line already starts with "//". Returns the block to replace and the new selection.
  function toggleComment(text, selStart, selEnd) {
    // A selection ending at the very start of a line does not take in that line.
    const lastPos = selEnd > selStart && text[selEnd - 1] === "\n" ? selEnd - 1 : selEnd;
    const from = lineRange(text, selStart).start;
    const to = lineRange(text, lastPos).end;
    const lines = text.slice(from, to).split("\n");
    const filled = lines.filter((l) => l.trim());
    const uncomment = filled.length > 0 && filled.every((l) => /^\s*\/\//.test(l));
    const indent = Math.min(...(filled.length ? filled : [""]).map((l) => l.match(/^\s*/)[0].length));

    let shiftStart = 0;
    let shiftTotal = 0;
    const out = lines.map((line, i) => {
      let next = line;
      if (uncomment) {
        next = line.replace(/^(\s*)\/\/ ?/, "$1");
      } else if (line.trim() || lines.length === 1) {
        next = line.slice(0, indent) + "// " + line.slice(indent);
      }
      const delta = next.length - line.length;
      if (i === 0) shiftStart = delta;
      shiftTotal += delta;
      return next;
    });
    const block = out.join("\n");
    const firstCol = selStart - from;
    // Keep the cursor on the same character: it moves only if it was after the comment mark.
    const startMove = uncomment ? Math.max(shiftStart, -firstCol) : firstCol >= indent ? shiftStart : 0;
    return {
      from,
      to,
      text: block,
      selStart: selStart + startMove,
      selEnd: selEnd === selStart ? selStart + startMove : selEnd + shiftTotal,
    };
  }

  // ----- JSON check -----
  //
  // Finds the first error in a JSON body, allowing what Fiberline allows: // and /* */ comments
  // (removed before sending) and {{variables}} in place of a value. By default only text that
  // starts with { or [ is checked; with { always: true } (the body is sent as JSON) any text is.
  // Returns null or { start, end, message } with offsets into the text.
  function jsonLint(text, { always = false } = {}) {
    const src = String(text ?? "");
    const n = src.length;
    let i = 0;
    const fail = (start, end, message) => {
      throw { start, end: Math.max(end, start + 1), message };
    };
    // The token at p, for underlining: a string to its closing quote, else a word or one character.
    const tokenEnd = (p) => {
      if (p >= n) return n;
      if (src[p] === '"') {
        let q = p + 1;
        while (q < n && src[q] !== '"' && src[q] !== "\n") q += src[q] === "\\" ? 2 : 1;
        return Math.min(n, q + 1);
      }
      const m = /[^\s,:{}[\]"]+/y;
      m.lastIndex = p;
      return m.test(src) ? m.lastIndex : p + 1;
    };
    // An error at the end of the text is shown on its last character.
    const atEnd = (message) => {
      let p = n - 1;
      while (p > 0 && /\s/.test(src[p])) p--;
      fail(Math.max(0, p), Math.max(0, p) + 1, message);
    };
    const show = (p) => JSON.stringify(src.slice(p, Math.min(tokenEnd(p), p + 20)));

    function skip() {
      for (;;) {
        while (i < n && /\s/.test(src[i])) i++;
        if (src[i] === "/" && src[i + 1] === "/") {
          while (i < n && src[i] !== "\n") i++;
        } else if (src[i] === "/" && src[i + 1] === "*") {
          const end = src.indexOf("*/", i + 2);
          if (end < 0) fail(i, i + 2, "Comment is not closed with */");
          i = end + 2;
        } else return;
      }
    }

    function string() {
      const start = i;
      i++;
      while (i < n) {
        const c = src[i];
        if (c === '"') {
          i++;
          return;
        }
        if (c === "\n") fail(start, i, "String is not closed: add a closing \"");
        if (c === "\\") {
          const e = src[i + 1];
          if (e === "u") {
            if (!/^[0-9a-fA-F]{4}$/.test(src.slice(i + 2, i + 6))) fail(i, i + 2, "\\u needs four hex digits");
            i += 6;
            continue;
          }
          if (!e || !'"\\/bfnrt'.includes(e)) fail(i, i + 2, `Invalid escape \\${e || ""}`);
          i += 2;
          continue;
        }
        if (c < " ") fail(i, i + 1, "Control character in string: use an escape such as \\t");
        i++;
      }
      fail(start, n, "String is not closed: add a closing \"");
    }

    function value() {
      skip();
      if (i >= n) atEnd("Value expected");
      const c = src[i];
      if (c === "{" && src[i + 1] === "{") {
        const end = src.indexOf("}}", i + 2);
        if (end < 0) fail(i, tokenEnd(i), "Variable is not closed with }}");
        i = end + 2;
        return;
      }
      if (c === "{") return object();
      if (c === "[") return array();
      if (c === '"') return string();
      const num = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
      num.lastIndex = i;
      if ((c === "-" || (c >= "0" && c <= "9")) && num.test(src) && !/[\w.]/.test(src[num.lastIndex] || "")) {
        i = num.lastIndex;
        return;
      }
      const lit = /(?:true|false|null)(?![\w$])/y;
      lit.lastIndex = i;
      if (lit.test(src)) {
        i = lit.lastIndex;
        return;
      }
      if (c === "'") fail(i, tokenEnd(i), "Use double quotes for strings");
      if (c === "}" || c === "]" || c === ",") fail(i, i + 1, `Value expected before ${c}`);
      fail(i, tokenEnd(i), `Unexpected ${show(i)}: not a valid value`);
    }

    function members(close, item) {
      i++;
      skip();
      if (src[i] === close) {
        i++;
        return;
      }
      for (;;) {
        item();
        skip();
        if (i >= n) atEnd(`Expected ${close} before the end`);
        if (src[i] === ",") {
          const comma = i;
          i++;
          skip();
          if (src[i] === close) fail(comma, comma + 1, `Trailing comma before ${close}`);
          if (i >= n) atEnd(`Expected ${close} before the end`);
          continue;
        }
        if (src[i] === close) {
          i++;
          return;
        }
        fail(i, tokenEnd(i), `Comma or ${close} expected`);
      }
    }

    function object() {
      members("}", () => {
        skip();
        if (i >= n) atEnd("Expected }");
        if (src[i] !== '"') {
          fail(i, tokenEnd(i), src[i] === "'" ? "Use double quotes for property names" : "Property name in double quotes expected");
        }
        string();
        skip();
        if (src[i] !== ":") {
          if (i >= n) atEnd("Colon expected");
          fail(i, tokenEnd(i), "Colon expected");
        }
        i++;
        value();
      });
    }

    function array() {
      members("]", value);
    }

    try {
      skip();
      if (i >= n || (!always && src[i] !== "{" && src[i] !== "[")) return null;
      const top = i;
      value();
      skip();
      if (i < n && src[i] === ":" && src[top] === '"') fail(top, tokenEnd(top), "Property outside an object: wrap the body in { }");
      if (i < n) fail(i, tokenEnd(i), "Unexpected text after the end of the JSON");
      return null;
    } catch (err) {
      if (err && typeof err.start === "number") {
        // The underline stays on the error's line.
        const lineEnd = lineRange(src, err.start).end;
        const end = Math.min(err.end, Math.max(lineEnd, err.start + 1));
        return { start: err.start, end, message: err.message };
      }
      throw err;
    }
  }

  const api = { lineRange, toggleComment, jsonLint };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.FiberlineEditing = api;
})(typeof window !== "undefined" ? window : this);
