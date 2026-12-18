/**
 * Strict allow-list HTML sanitizer for untrusted BOINC notice bodies.
 *
 * Why not DOMPurify: in the vitest/happy-dom environment DOMPurify 3.5
 * silently strips *every* element (even `<p>` and `<a>`), so the XSS
 * regression tests could not verify anything. This implementation only
 * relies on the standard DOM API (createElement / innerHTML / attributes)
 * that behaves identically in Chromium and happy-dom, and keeps the
 * policy tiny and explicit:
 *
 *   - only a short list of presentational tags is kept;
 *   - dangerous containers (script/style/svg/iframe/form/...) are removed
 *     together with their subtree;
 *   - unknown tags are unwrapped (their text survives, their markup does not);
 *   - every attribute is dropped except an explicit per-tag allow-list;
 *   - URLs must be http(s) (mailto for links) — javascript:, data:, vbscript: …
 *     are removed; control characters are ignored while checking, the same
 *     way browsers do;
 *   - links always get target="_blank" + rel="noopener noreferrer".
 */

const ALLOWED_TAGS = new Set([
  "P", "BR", "HR", "STRONG", "EM", "B", "I", "U", "S", "SMALL", "SUB", "SUP",
  "UL", "OL", "LI", "BLOCKQUOTE", "CODE", "PRE", "SPAN", "DIV",
  "H1", "H2", "H3", "H4", "H5", "H6", "A", "IMG",
]);

const VOID_TAGS = new Set(["BR", "HR", "IMG"]);

/** Tags whose entire subtree must disappear. */
const DROP_WITH_CONTENT = new Set([
  "SCRIPT", "STYLE", "IFRAME", "FRAME", "FRAMESET", "OBJECT", "EMBED",
  "APPLET", "SVG", "MATH", "TEMPLATE", "NOSCRIPT", "NOEMBED", "NOFRAMES",
  "LINK", "META", "BASE", "FORM", "INPUT", "BUTTON", "TEXTAREA", "SELECT",
  "OPTION", "OPTGROUP", "VIDEO", "AUDIO", "SOURCE", "TRACK", "CANVAS",
  "PORTAL", "XMP", "PLAINTEXT", "TITLE", "HEAD", "DIALOG", "SLOT",
]);

const ALLOWED_ATTRS: Record<string, ReadonlySet<string>> = {
  A: new Set(["href", "title"]),
  IMG: new Set(["src", "alt", "width", "height", "title"]),
  "*": new Set(["title"]),
};

function isSafeUrl(value: string, isImage: boolean): boolean {
  // Browsers ignore ASCII control characters inside URL schemes
  // ("java\tscript:"), so strip them before inspecting the scheme.
  let stripped = "";
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) continue;
    stripped += ch;
  }
  const cleaned = stripped.trim();
  if (cleaned === "") return false;
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(cleaned);
  if (!match) {
    // Relative URL (no scheme) — allowed; still cannot execute script.
    return true;
  }
  const scheme = match[1].toLowerCase();
  if (scheme === "http" || scheme === "https") return true;
  if (!isImage && scheme === "mailto") return true;
  return false;
}

function sanitizeAttributes(el: Element, tag: string): void {
  const allowed = ALLOWED_ATTRS[tag];
  const common = ALLOWED_ATTRS["*"];
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    if (name.startsWith("on")) {
      el.removeAttribute(attr.name);
      continue;
    }
    if (!allowed?.has(name) && !common.has(name)) {
      el.removeAttribute(attr.name);
      continue;
    }
    if (name === "href" || name === "src") {
      if (!isSafeUrl(attr.value, name === "src")) {
        el.removeAttribute(attr.name);
      }
    }
  }
  if (tag === "A" && el.hasAttribute("href")) {
    el.setAttribute("target", "_blank");
    el.setAttribute("rel", "noopener noreferrer");
  }
}

function cleanChildren(parent: Node): void {
  for (const child of Array.from(parent.childNodes)) {
    if (child.nodeType === 3) continue; // text node
    if (child.nodeType !== 1) {
      // Comments, processing instructions, CDATA…
      parent.removeChild(child);
      continue;
    }
    const el = child as Element;
    const tag = el.tagName.toUpperCase();

    if (DROP_WITH_CONTENT.has(tag)) {
      parent.removeChild(el);
      continue;
    }

    if (!ALLOWED_TAGS.has(tag)) {
      // Unwrap unknown (but harmless) tags: keep their sanitized children.
      cleanChildren(el);
      while (el.firstChild) {
        parent.insertBefore(el.firstChild, el);
      }
      parent.removeChild(el);
      continue;
    }

    sanitizeAttributes(el, tag);
    if (VOID_TAGS.has(tag)) continue;
    cleanChildren(el);
  }
}

/**
 * Sanitize an untrusted HTML fragment and return a safe HTML string.
 * The result is meant for `v-html`.
 */
export function sanitizeHtml(html: string): string {
  if (!html) return "";
  const root = document.createElement("div");
  root.innerHTML = html;
  cleanChildren(root);
  return root.innerHTML;
}
