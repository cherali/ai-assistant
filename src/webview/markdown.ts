import MarkdownIt from "markdown-it";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";

// ================= code highlighting
// the "common" bundle comes with about 36 popular languages already registered, plus their aliases (ts, js, sh, py, html, yml, toml ...).
// a language outside it is shown as plain code. for every language, import from 'highlight.js' instead of 'highlight.js/lib/common'.

// ================= markdown parser
// tables, strikethrough and autolinks (GitHub style) are built into markdown-it, no plugin is needed. html:false shows raw HTML as text. Single line breaks stay visible (breaks:true), as chat models expect.
const md = new MarkdownIt({ html: false, linkify: true, breaks: true, typographer: false });
// "main.py" or "node.js" are file names, not web addresses.
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });

const esc = md.utils.escapeHtml;

// a code block with a header (language, Copy, Insert). the buttons are wired by one click handler in main.ts.
md.renderer.rules.fence = (tokens, idx) => {
  const tok = tokens[idx];
  const lang = (tok.info.trim().split(/\s+/)[0] ?? "").toLowerCase();
  const code = tok.content.replace(/\n$/, "");
  let body = esc(code);
  if (lang && hljs.getLanguage(lang)) {
    try {
      body = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    } catch {
      // keep the escaped text
    }
  }
  return (
    '<div class="codeblock">' +
    '<div class="codehead"><span>' +
    esc(lang || "code") +
    "</span>" +
    '<span class="codebtns">' +
    '<button type="button" class="mini" data-act="copy">Copy</button>' +
    '<button type="button" class="mini" data-act="insert" title="Insert at the cursor, or replace the selection">Insert</button>' +
    "</span></div>" +
    '<pre><code class="hljs' +
    (lang ? " language-" + esc(lang) : "") +
    '">' +
    body +
    "</code></pre>" +
    "</div>"
  );
};

// inline code keeps the "inl" class the page already knows.
md.renderer.rules.code_inline = (tokens, idx) =>
  '<code class="inl">' + esc(tokens[idx].content) + "</code>";

// images are never loaded: a remote image address is a way to send data out. Show the description instead.
md.renderer.rules.image = (tokens, idx) => esc(tokens[idx].content || "image");

// wide tables scroll sideways inside their own box.
md.renderer.rules.table_open = () => '<div class="mdtable"><table>';
md.renderer.rules.table_close = () => "</table></div>";

// two small additions after parsing:
// 1. Table alignment becomes a class, because inline style attributes are blocked by a strict webview CSP.
// 2. "- [ ] item" and "- [x] item" become checkbox marks.
md.core.ruler.push("chat_tweaks", state => {
  const t = state.tokens;
  for (let i = 0; i < t.length; i++) {
    const tok = t[i];
    if ((tok.type === "th_open" || tok.type === "td_open") && tok.attrs) {
      const k = tok.attrs.findIndex(a => a[0] === "style");
      if (k >= 0) {
        const m = /text-align:\s*(left|right|center)/.exec((tok.attrs[k] as never)[1]!);
        tok.attrs.splice(k, 1);
        if (m) tok.attrJoin("class", "al-" + m[1]);
      }
    }
    if (
      tok.type === "inline" &&
      i >= 2 &&
      t[i - 1].type === "paragraph_open" &&
      t[i - 2].type === "list_item_open"
    ) {
      const first = tok.children?.[0];
      const m = first && first.type === "text" ? /^\[( |x|X)\]\s+/.exec(first.content) : null;
      if (first && m && tok.children) {
        first.content = first.content.slice(m[0].length);
        const mark = new state.Token("html_inline", "", 0);
        mark.content = '<span class="mdchk">' + (m[1] === " " ? "\u2610" : "\u2611") + "</span>";
        tok.children.unshift(mark);
        t[i - 2].attrJoin("class", "task");
      }
    }
  }
});

// ================= sanitizing
DOMPurify.addHook("afterSanitizeAttributes", node => {
  if (node instanceof HTMLAnchorElement) {
    node.setAttribute("rel", "noopener noreferrer");
    if (node.href) node.setAttribute("title", node.href);
  }
});

// whitespace-only text between block elements only adds empty space. remove it where it can never separate two words. code (<pre>) and text inside paragraphs, list items and cells are left alone.
const BLOCK_PARENTS = new Set(["UL", "OL", "TABLE", "THEAD", "TBODY", "TR", "BLOCKQUOTE", "DIV"]);
function dropBlankGaps(root: DocumentFragment): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const dead: Text[] = [];
  while (walker.nextNode()) {
    const n = walker.currentNode as Text;
    if (/\S/.test(n.data)) continue;
    const p = n.parentNode;
    if (!p) continue;
    if (
      p === root ||
      (p instanceof HTMLElement && BLOCK_PARENTS.has(p.tagName) && !p.closest("pre"))
    )
      dead.push(n);
  }
  dead.forEach(n => n.remove());
}

// turns markdown into safe page elements inside "box". A reply that is still streaming works too: an unclosed code fence simply counts as code until the closing fence arrives.
export function renderMarkdownInto(box: HTMLElement, text: string): void {
  const html = md.render(text);
  const fragment = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "img", "form", "input", "textarea", "select", "iframe", "svg", "math"],
    FORBID_ATTR: ["style"],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#)/i,
    RETURN_DOM_FRAGMENT: true,
  });
  dropBlankGaps(fragment);
  box.textContent = "";
  box.appendChild(fragment);
}
