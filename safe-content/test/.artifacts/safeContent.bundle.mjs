var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// src/frontmatterDeps.ts
var frontmatterDeps_exports = {};
__export(frontmatterDeps_exports, {
  parseFrontmatter: () => parseFrontmatter
});
import { parseFrontmatter } from "@immediately-run/mdx-plugins/frontmatter";
var init_frontmatterDeps = __esm({
  "src/frontmatterDeps.ts"() {
    "use strict";
  }
});

// node_modules/@immediately-run/mdx-plugins/dist/index.js
function textSlug(text2) {
  return text2.trim().toLowerCase().replace(/[^\w\s-]/g, "").replace(/\s+/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "");
}
function sectionId(text2) {
  const m = text2.trim().match(LEADING_TOKEN);
  if (!m) return null;
  const token = m[1];
  const firstComponent = token.split(".")[0];
  const sectionLike = /\d/.test(firstComponent) || /^[A-Za-z]\./.test(token);
  if (!sectionLike) return null;
  return "sec-" + token.toLowerCase().replace(/\./g, "-");
}
function headingId(text2, options = {}) {
  const sec = options.sectionIds !== false ? sectionId(text2) : null;
  if (sec) return sec;
  const slug = textSlug(text2);
  return slug === "" ? "section" : slug;
}
function headingText(node) {
  let out = "";
  const visit = (n) => {
    if (n.type === "text" || n.type === "inlineCode") {
      out += n.value ?? "";
      return;
    }
    if (n.type === "mdxJsxTextElement" || n.type === "mdxTextExpression") return;
    if (Array.isArray(n.children)) n.children.forEach(visit);
  };
  if (Array.isArray(node.children)) node.children.forEach(visit);
  return out;
}
function hasAuthorId(node) {
  const id = node.data?.hProperties?.id;
  return typeof id === "string" && id.length > 0;
}
function anchorNode(id) {
  return {
    type: "mdxJsxTextElement",
    name: "HeadingAnchor",
    attributes: [{ type: "mdxJsxAttribute", name: "id", value: id }],
    children: []
  };
}
function resolveCorpusAbsolute(path, corpusRoot) {
  const inner = normalizeAbsolute(path);
  if (corpusRoot === null || corpusRoot === "/") return { state: "resolved", path: inner };
  return { state: "resolved", path: normalizeAbsolute(corpusRoot + inner) };
}
function resolveLinkTarget(raw, opts = {}) {
  if (raw.startsWith(FS_PREFIX)) {
    const rest = raw.slice(FS_PREFIX.length);
    if (!rest.startsWith("/")) return { state: "invalid" };
    if (opts.bundleChrooted) return resolveCorpusAbsolute(rest, statedBundleRoot(opts));
    return { state: "resolved", path: normalizeAbsolute(rest) };
  }
  if (raw.startsWith("/")) {
    const corpusRoot = statedBundleRoot(opts);
    if (corpusRoot !== null) {
      return resolveCorpusAbsolute(raw, corpusRoot);
    }
    return { state: "resolved", path: normalizeAbsolute(raw) };
  }
  if (!opts.currentFile) return { state: "unresolvable" };
  const dir = opts.currentFile.slice(0, opts.currentFile.lastIndexOf("/"));
  return { state: "resolved", path: normalizeAbsolute(`${dir}/${raw}`) };
}
function toWikiLink(inner) {
  const pipe = inner.indexOf("|");
  let target;
  let label;
  if (pipe === -1) {
    target = inner.trim();
  } else {
    label = inner.slice(0, pipe).trim();
    target = inner.slice(pipe + 1).trim();
  }
  if (target === "") return null;
  const attributes = [
    { type: "mdxJsxAttribute", name: "target", value: target }
  ];
  if (label) {
    attributes.push({ type: "mdxJsxAttribute", name: "label", value: label });
  }
  return {
    type: "mdxJsxTextElement",
    // inline (phrasing) — a wiki-link sits in a paragraph
    name: "WikiLink",
    attributes,
    children: []
  };
}
function splitTextNode(node) {
  const value = node.value;
  if (typeof value !== "string" || value.indexOf("[[") === -1) return null;
  const out = [];
  let lastIndex = 0;
  let produced = false;
  WIKILINK.lastIndex = 0;
  let match;
  while ((match = WIKILINK.exec(value)) !== null) {
    const wl = toWikiLink(match[1]);
    if (!wl) continue;
    if (match.index > lastIndex) {
      out.push({ type: "text", value: value.slice(lastIndex, match.index) });
    }
    out.push(wl);
    lastIndex = match.index + match[0].length;
    produced = true;
  }
  if (!produced) return null;
  if (lastIndex < value.length) {
    out.push({ type: "text", value: value.slice(lastIndex) });
  }
  return out;
}
function walk(node) {
  const children = node.children;
  if (!Array.isArray(children)) return;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.type === "text") {
      const replacement = splitTextNode(child);
      if (replacement) {
        children.splice(i, 1, ...replacement);
        i += replacement.length - 1;
      }
      continue;
    }
    walk(child);
  }
}
function toAdmonition(blockquote) {
  const firstBlock = blockquote.children?.[0];
  if (!firstBlock || firstBlock.type !== "paragraph") return null;
  const inlines = firstBlock.children;
  const firstInline = inlines?.[0];
  if (!firstInline || firstInline.type !== "text" || typeof firstInline.value !== "string") {
    return null;
  }
  const match = MARKER.exec(firstInline.value);
  if (!match) return null;
  const consumedNewline = match[2] !== "";
  if (!consumedNewline && (inlines?.length ?? 0) > 1) return null;
  const type = match[1].toLowerCase();
  const rest = firstInline.value.slice(match[0].length);
  if (rest.length === 0) {
    inlines.shift();
    if (inlines.length === 0) blockquote.children.shift();
  } else {
    firstInline.value = rest;
  }
  return {
    type: "mdxJsxFlowElement",
    name: "Admonition",
    attributes: [{ type: "mdxJsxAttribute", name: "type", value: type }],
    children: blockquote.children ?? []
  };
}
function walk2(node) {
  const children = node.children;
  if (!Array.isArray(children)) return;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.type === "blockquote") {
      const converted = toAdmonition(child);
      if (converted) {
        children[i] = converted;
        walk2(converted);
        continue;
      }
    }
    walk2(child);
  }
}
var LEADING_TOKEN, remarkHeadingAnchors, remarkHeadingAnchors_default, FS_PREFIX, normalizeAbsolute, statedBundleRoot, LAYOUT_LIMITS, wikiLayout, limits, limitCases, BUNDLE_LAYOUT_FIXTURE, WIKILINK, remarkWikiLinks, remarkWikiLinks_default, MARKER, remarkAdmonitions, remarkAdmonitions_default;
var init_dist = __esm({
  "node_modules/@immediately-run/mdx-plugins/dist/index.js"() {
    LEADING_TOKEN = /^([A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)/;
    remarkHeadingAnchors = (options = {}) => (tree) => {
      const sectionEnabled = options.sectionIds !== false;
      const seen = /* @__PURE__ */ new Map();
      const root = tree;
      const children = root.children;
      if (!Array.isArray(children)) return;
      for (const node of children) {
        if (node.type !== "heading") continue;
        if (hasAuthorId(node)) continue;
        const text2 = headingText(node);
        const slug = textSlug(text2);
        const sec = sectionEnabled ? sectionId(text2) : null;
        const baseId = headingId(text2, { sectionIds: sectionEnabled });
        const n = seen.get(baseId) ?? 0;
        seen.set(baseId, n + 1);
        const id = n === 0 ? baseId : `${baseId}-${n}`;
        const hProperties = (node.data ?? (node.data = {})).hProperties ?? (node.data.hProperties = {});
        hProperties.id = id;
        if (sec && slug && slug !== id) hProperties["data-slug"] = slug;
        node.children = [anchorNode(id), ...node.children ?? []];
      }
    };
    remarkHeadingAnchors_default = remarkHeadingAnchors;
    FS_PREFIX = "$fs:";
    normalizeAbsolute = (path) => {
      const out = [];
      for (const seg of path.split("/")) {
        if (seg === "" || seg === ".") continue;
        if (seg === "..") out.pop();
        else out.push(seg);
      }
      return "/" + out.join("/");
    };
    statedBundleRoot = (opts) => opts.bundleRoot !== void 0 ? opts.bundleRoot : opts.corpusRoot ?? null;
    LAYOUT_LIMITS = {
      recordSets: 64,
      treeEntries: 256,
      uniqueFanOut: 32,
      selectGlobLength: 256,
      wellKnownNames: 16
    };
    wikiLayout = {
      version: 1,
      recordSets: {
        "roadmap-items": {
          dir: "/roadmap",
          select: "R3-*.mdx",
          record: "mdx-frontmatter",
          schema: "/roadmap/item.schema.json",
          id: { from: "filename" },
          unique: ["roadmap-archive"],
          wellKnown: {
            title: "frontmatter.title",
            status: {
              from: "frontmatter.status",
              values: ["available", "in-progress", "in-review", "deferred", "deprioritized", "superseded"],
              terminal: { value: "done", movesTo: "roadmap-archive" }
            },
            order: { from: "frontmatter.order", meaning: "execution" },
            body: "content"
          },
          writable: []
        },
        "roadmap-archive": {
          dir: "/roadmap/archive",
          select: "R3-*.mdx",
          record: "mdx-frontmatter",
          schema: "/roadmap/item.schema.json",
          id: { from: "filename" },
          frozen: true
        },
        figures: {
          dir: "/specs/figures",
          select: "*.png",
          mediaType: "image/png",
          id: { from: "filename" }
        }
      },
      tree: {
        "/roadmap": { purpose: "the live engineering roadmap, one file per work item" },
        "/roadmap/archive": { purpose: "done items, moved here by the owner's tooling" },
        "/roadmap/board": { purpose: "the kanban view of /roadmap", bundle: true },
        "/specs": { purpose: "one spec per area" },
        "/context": { purpose: "the resident context set and the routed documents" }
      }
    };
    limits = LAYOUT_LIMITS;
    limitCases = () => {
      const recordSets = {};
      for (let i = 0; i < limits.recordSets + 1; i++) recordSets[`set${i}`] = { dir: `/d${i}`, select: "*", record: "opaque" };
      const tree = {};
      for (let i = 0; i < limits.treeEntries + 1; i++) tree[`/t${i}`] = { purpose: "x" };
      const unique = Array.from({ length: limits.uniqueFanOut + 1 }, (_, i) => `s${i}`);
      const wellKnown = {};
      for (let i = 0; i < limits.wellKnownNames + 1; i++) wellKnown[`k${i}`] = "frontmatter.title";
      return [
        {
          name: "limit: record sets",
          layout: { version: 1, recordSets },
          accept: false,
          diagnostics: ["limit-record-sets"],
          why: "\xA74a.5 \u2014 more record sets than the bound refuses the whole block"
        },
        {
          name: "limit: tree entries",
          layout: { version: 1, recordSets: {}, tree },
          accept: false,
          diagnostics: ["limit-tree-entries"],
          why: "\xA74a.5 \u2014 more tree entries than the bound refuses the whole block"
        },
        {
          name: "limit: select glob length",
          layout: {
            version: 1,
            recordSets: { a: { dir: "/a", select: "x".repeat(limits.selectGlobLength + 1), record: "opaque" } }
          },
          accept: false,
          diagnostics: ["limit-select-glob"],
          why: "\xA74a.5 \u2014 a select glob longer than the bound refuses the whole block"
        },
        {
          name: "limit: unique fan-out",
          layout: { version: 1, recordSets: { a: { dir: "/a", select: "*", record: "opaque", unique } } },
          accept: false,
          diagnostics: ["limit-unique"],
          why: "\xA74a.5 \u2014 more unique references than the bound refuses the whole block"
        },
        {
          name: "limit: wellKnown names",
          layout: { version: 1, recordSets: { a: { dir: "/a", select: "*.mdx", record: "mdx-frontmatter", wellKnown } } },
          accept: false,
          diagnostics: ["limit-well-known"],
          why: "\xA74a.5 \u2014 more wellKnown fields than the bound refuses the whole block"
        }
      ];
    };
    BUNDLE_LAYOUT_FIXTURE = [
      {
        name: "wiki layout (\xA74a.1)",
        layout: wikiLayout,
        accept: true,
        diagnostics: [],
        why: "the real producer \u2014 the wiki\u2019s own declaration parses with no diagnostics"
      },
      {
        name: "mediaType list accepted; schema+structured record accepted",
        layout: {
          version: 1,
          recordSets: {
            figures: { dir: "/figures", select: "*.{png,jpg}", mediaType: ["image/png", "image/jpeg"] },
            manifests: { dir: "/m", select: "*.json", record: "json-file", mediaType: "application/json", schema: "/m/x.schema.json" }
          }
        },
        accept: true,
        diagnostics: [],
        why: "a list of media types, and mediaType beside a structured record (permitted and redundant), both accept"
      },
      {
        name: "layoutFrom adopts an owner-pinned default",
        layout: { version: 1, layoutFrom: { app: "github:immediately-run/grove", commit: "0123abc" } },
        accept: true,
        diagnostics: [],
        why: "the \xA74a.1 alternative \u2014 a provider default instead of an own recordSets/tree block"
      },
      {
        name: 'unknown version degrades to "no layout"',
        layout: { version: 2, recordSets: {} },
        accept: false,
        diagnostics: ["unsupported-version"],
        why: "\xA74a.5 \u2014 a grammar the parser does not know is refused whole, the bundle still opens"
      },
      {
        name: "not an object",
        layout: "layout",
        accept: false,
        diagnostics: ["layout-not-object"],
        why: "a non-object layout is malformed"
      },
      {
        name: "neither recordSets nor layoutFrom",
        layout: { version: 1 },
        accept: false,
        diagnostics: ["missing-record-sets"],
        why: "a layout that declares nothing is malformed"
      },
      {
        name: "recordSets not an object",
        layout: { version: 1, recordSets: "roadmap" },
        accept: false,
        diagnostics: ["record-sets-not-object"],
        why: "recordSets must be an object"
      },
      {
        name: "layoutFrom and recordSets are mutually exclusive",
        layout: { version: 1, recordSets: { a: { dir: "/a", select: "*", record: "opaque" } }, layoutFrom: { app: "github:immediately-run/grove", commit: "0123abc" } },
        accept: true,
        diagnostics: ["layout-from-conflict"],
        why: '\xA74a.1 \u2014 layoutFrom is "instead of" an own block; a recordSets wins and layoutFrom is dropped'
      },
      {
        name: "layoutFrom and tree are mutually exclusive",
        layout: { version: 1, tree: { "/roadmap": { purpose: "x" } }, layoutFrom: { app: "github:immediately-run/grove", commit: "0123abc" } },
        accept: true,
        diagnostics: ["layout-from-conflict"],
        why: '\xA74a.1 \u2014 layoutFrom is "instead of" an own recordSets/tree block; a tree alone triggers the same conflict'
      },
      {
        name: "a trailing slash on a dir is a clamp, not a refusal",
        layout: { version: 1, recordSets: { roadmap: { dir: "/roadmap/", select: "R3-*.mdx", record: "opaque", mediaType: "text/md" } }, tree: { "/roadmap/": { purpose: "x" } } },
        accept: true,
        diagnostics: [],
        why: "dir/tree tolerate one trailing slash (the spec \xA73 `at: '/items/'` spelling) and normalize it away \u2014 the one accept-and-normalize clamp in the grammar"
      },
      {
        name: "layoutFrom with a revision refused",
        layout: { version: 1, layoutFrom: { app: "github:immediately-run/grove@main", commit: "0123abc" } },
        accept: true,
        diagnostics: ["bad-layout-from"],
        why: "layoutFrom.app is a revision-less identity; the revision lives in commit (\xA74a.1)"
      },
      {
        name: "reserved record-set name is dropped, the rest survive",
        layout: JSON.parse(
          '{"version":1,"recordSets":{"__proto__":{"dir":"/x","select":"*","record":"opaque"},"ok":{"dir":"/y","select":"*","record":"opaque"}}}'
        ),
        accept: true,
        diagnostics: ["reserved-key"],
        why: "\xA74a.5 key hygiene \u2014 `__proto__` as a record-set name refuses that set, the block still parses"
      },
      {
        name: "reserved wellKnown name refuses",
        layout: JSON.parse(
          '{"version":1,"recordSets":{"roadmap":{"dir":"/roadmap","select":"R3-*.mdx","record":"mdx-frontmatter","wellKnown":{"__proto__":"frontmatter.title"}}}}'
        ),
        accept: true,
        diagnostics: ["reserved-key"],
        why: "a `__proto__` wellKnown key is refused"
      },
      {
        name: "reserved `from` segment refuses",
        layout: JSON.parse(
          '{"version":1,"recordSets":{"roadmap":{"dir":"/roadmap","select":"R3-*.mdx","record":"mdx-frontmatter","id":{"from":"frontmatter.__proto__"}}}}'
        ),
        accept: true,
        diagnostics: ["reserved-key"],
        why: "a `from` path whose segment is `__proto__` is refused"
      },
      {
        name: "reserved record-set name `constructor` refuses",
        layout: JSON.parse(
          '{"version":1,"recordSets":{"constructor":{"dir":"/x","select":"*","record":"opaque","mediaType":"image/png"},"ok":{"dir":"/y","select":"*","record":"opaque","mediaType":"image/png"}}}'
        ),
        accept: true,
        diagnostics: ["reserved-key"],
        why: "\xA74a.5 \u2014 `constructor` in the record-set namespace is refused (the whole RESERVED_KEYS class, not only __proto__)"
      },
      {
        name: "reserved record-set name `prototype` refuses",
        layout: JSON.parse(
          '{"version":1,"recordSets":{"prototype":{"dir":"/x","select":"*","record":"opaque","mediaType":"image/png"}}}'
        ),
        accept: true,
        diagnostics: ["reserved-key"],
        why: "\xA74a.5 \u2014 `prototype` in the record-set namespace is refused"
      },
      {
        name: "the full closed wellKnown vocabulary accepts",
        layout: {
          version: 1,
          recordSets: {
            docs: {
              dir: "/docs",
              select: "*.mdx",
              record: "mdx-frontmatter",
              schema: "/docs/doc.schema.json",
              wellKnown: {
                title: "frontmatter.title",
                body: "content",
                status: { from: "frontmatter.status", values: ["draft", "published"] },
                order: { from: "frontmatter.order", meaning: "display" },
                labels: "frontmatter.tags",
                date: "frontmatter.date",
                summary: "frontmatter.summary"
              }
            }
          }
        },
        accept: true,
        diagnostics: [],
        why: "\xA74a.1 \u2014 every one of the seven well-known names parses (labels/date/summary are input here, not just favourites)"
      },
      {
        name: "schema $fs: refused",
        layout: {
          version: 1,
          recordSets: { roadmap: { dir: "/roadmap", select: "R3-*.mdx", record: "mdx-frontmatter", schema: "$fs:/x.json" } }
        },
        accept: true,
        diagnostics: ["bad-schema"],
        why: "\xA74a.1 \u2014 a schema MUST be bundle-intrinsic; `$fs:` is refused here"
      },
      {
        name: "schema on a mediaType-only (opaque) record set refused",
        layout: {
          version: 1,
          recordSets: { figures: { dir: "/figures", select: "*.png", mediaType: "image/png", schema: "/f.schema.json" } }
        },
        accept: true,
        diagnostics: ["schema-on-opaque"],
        why: "schema on an opaque record set is a refusal diagnostic (\xA74a.1)"
      },
      {
        name: "bad mediaType refused (uppercase + parameters)",
        layout: { version: 1, recordSets: { figures: { dir: "/figures", select: "*.png", mediaType: "Image/PNG; q=1" } } },
        accept: true,
        diagnostics: ["bad-media-type"],
        why: "\xA74a.1 \u2014 lowercase RFC 6838 token pair only, no parameters, no registry lookup"
      },
      {
        name: "bad directory refused (traversal)",
        layout: { version: 1, recordSets: { roadmap: { dir: "/../escape", select: "*", record: "opaque" } } },
        accept: true,
        diagnostics: ["bad-dir"],
        why: "a `dir` with `..` is refused, not clamped \u2014 a layout is a description"
      },
      {
        name: "bad select refused (separator)",
        layout: { version: 1, recordSets: { roadmap: { dir: "/roadmap", select: "../*.mdx", record: "mdx-frontmatter" } } },
        accept: true,
        diagnostics: ["bad-select"],
        why: "select is a non-recursive basename glob \u2014 separators and `..` are refused"
      },
      {
        name: "bad record grammar refused",
        layout: { version: 1, recordSets: { roadmap: { dir: "/roadmap", select: "R3-*.mdx", record: "yaml" } } },
        accept: true,
        diagnostics: ["bad-record"],
        why: "record must be one of the closed set"
      },
      {
        name: "a wellKnown name outside the closed vocabulary is refused",
        layout: JSON.parse(
          '{"version":1,"recordSets":{"roadmap":{"dir":"/roadmap","select":"R3-*.mdx","record":"mdx-frontmatter","wellKnown":{"banana":"frontmatter.title"}}}}'
        ),
        accept: true,
        diagnostics: ["bad-well-known"],
        why: "\xA74a.1 \u2014 wellKnown is a closed vocabulary; an unknown name is refused"
      },
      {
        name: "wellKnown structure on the wrong field is refused",
        layout: JSON.parse(
          '{"version":1,"recordSets":{"roadmap":{"dir":"/roadmap","select":"R3-*.mdx","record":"mdx-frontmatter","wellKnown":{"title":{"from":"frontmatter.title","values":["a"]}}}}}'
        ),
        accept: true,
        diagnostics: ["bad-well-known"],
        why: "`values`/`terminal` belong to status only, `meaning` to order only"
      },
      {
        name: "an opaque record set may only name filename/mtime/size in wellKnown",
        layout: {
          version: 1,
          recordSets: {
            figures: { dir: "/figures", select: "*.png", mediaType: "image/png", wellKnown: { title: "frontmatter.title" } }
          }
        },
        accept: true,
        diagnostics: ["bad-well-known"],
        why: "\xA74a.1 \u2014 there is no record to read on an opaque set, so the source is filename/mtime/size"
      },
      {
        name: "missing select refused",
        layout: { version: 1, recordSets: { roadmap: { dir: "/roadmap", record: "mdx-frontmatter" } } },
        accept: true,
        diagnostics: ["missing-select"],
        why: "\xA74a.1 \u2014 a record set is a directory plus a select glob"
      },
      {
        name: "missing record grammar (record/mediaType) refused",
        layout: { version: 1, recordSets: { roadmap: { dir: "/roadmap", select: "R3-*.mdx" } } },
        accept: true,
        diagnostics: ["missing-record"],
        why: "\xA74a.1 \u2014 a record set must declare record or mediaType; neither means the block does not say what a record is"
      },
      {
        name: "a schema alone names no grammar",
        layout: { version: 1, recordSets: { roadmap: { dir: "/roadmap", select: "R3-*.mdx", schema: "/roadmap/item.schema.json" } } },
        accept: true,
        diagnostics: ["missing-record"],
        why: "a schema with no record grammar is refused \u2014 the consumer could not choose mdx-frontmatter vs json-file"
      },
      {
        name: "record set value not an object",
        layout: { version: 1, recordSets: { a: 42 } },
        accept: true,
        diagnostics: ["bad-record-set"],
        why: "a record set entry must be an object"
      },
      {
        name: "bad recursive refused",
        layout: { version: 1, recordSets: { a: { dir: "/a", select: "*.mdx", record: "mdx-frontmatter", recursive: "yes" } } },
        accept: true,
        diagnostics: ["bad-recursive"],
        why: "recursive must be a boolean"
      },
      {
        name: "bad id refused",
        layout: { version: 1, recordSets: { a: { dir: "/a", select: "*.mdx", record: "mdx-frontmatter", id: { from: 42 } } } },
        accept: true,
        diagnostics: ["bad-id"],
        why: "id.from must be a safe `from` path"
      },
      {
        name: "bad unique refused",
        layout: { version: 1, recordSets: { a: { dir: "/a", select: "*.mdx", record: "mdx-frontmatter", unique: "roadmap-archive" } } },
        accept: true,
        diagnostics: ["bad-unique"],
        why: "unique must be an array of safe record-set names"
      },
      {
        name: "bad wellKnown (not an object) refused",
        layout: { version: 1, recordSets: { a: { dir: "/a", select: "*.mdx", record: "mdx-frontmatter", wellKnown: "title" } } },
        accept: true,
        diagnostics: ["bad-well-known"],
        why: "wellKnown must be an object"
      },
      {
        name: "bad writable refused",
        layout: { version: 1, recordSets: { a: { dir: "/a", select: "*.mdx", record: "mdx-frontmatter", writable: "status" } } },
        accept: true,
        diagnostics: ["bad-writable"],
        why: "writable must be an array of strings"
      },
      {
        name: "bad frozen refused",
        layout: { version: 1, recordSets: { a: { dir: "/a", select: "*.mdx", record: "mdx-frontmatter", frozen: "yes" } } },
        accept: true,
        diagnostics: ["bad-frozen"],
        why: "frozen must be a boolean"
      },
      {
        name: "tree not an object",
        layout: { version: 1, recordSets: {}, tree: "roadmap" },
        accept: true,
        diagnostics: ["bad-tree"],
        why: "tree must be an object"
      },
      {
        name: "bad tree entry refused",
        layout: { version: 1, recordSets: {}, tree: { "/roadmap": "purpose" } },
        accept: true,
        diagnostics: ["bad-tree-entry"],
        why: "each tree entry must be an object"
      },
      ...limitCases()
    ];
    WIKILINK = /\[\[([^[\]]+)\]\]/g;
    remarkWikiLinks = () => (tree) => {
      walk(tree);
    };
    remarkWikiLinks_default = remarkWikiLinks;
    MARKER = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(\r?\n|$)/i;
    remarkAdmonitions = () => (tree) => {
      walk2(tree);
    };
    remarkAdmonitions_default = remarkAdmonitions;
  }
});

// src/mdastDeps.ts
var mdastDeps_exports = {};
__export(mdastDeps_exports, {
  fromMarkdown: () => fromMarkdown,
  gfm: () => gfm,
  gfmFromMarkdown: () => gfmFromMarkdown,
  mdxJsx: () => mdxJsx,
  mdxJsxFromMarkdown: () => mdxJsxFromMarkdown,
  remarkAdmonitions: () => remarkAdmonitions_default,
  remarkHeadingAnchors: () => remarkHeadingAnchors_default,
  remarkWikiLinks: () => remarkWikiLinks_default,
  toHast: () => toHast
});
import { fromMarkdown } from "mdast-util-from-markdown";
import { mdxJsx } from "micromark-extension-mdx-jsx";
import { mdxJsxFromMarkdown } from "mdast-util-mdx-jsx";
import { gfm } from "micromark-extension-gfm";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { toHast } from "mdast-util-to-hast";
var init_mdastDeps = __esm({
  "src/mdastDeps.ts"() {
    "use strict";
    init_dist();
  }
});

// src/SafeContent.tsx
import { useEffect, useMemo, useRef, useState } from "react";

// src/markdownTree.ts
var EXCERPT_SEPARATOR = "<More />";
var FrontmatterError = class extends Error {
  line;
  column;
  constructor(message, line, column) {
    super(`frontmatter${line === void 0 ? "" : ` (line ${line})`}: ${message}`);
    this.name = "FrontmatterError";
    this.line = line;
    this.column = column;
  }
};
async function splitFrontmatter(source) {
  const { parseFrontmatter: parseFrontmatter2 } = await Promise.resolve().then(() => (init_frontmatterDeps(), frontmatterDeps_exports));
  const { data, content, error } = parseFrontmatter2(source);
  if (error?.kind === "yaml") throw new FrontmatterError(error.message, error.line, error.column);
  const at = content.indexOf(EXCERPT_SEPARATOR);
  return { data, content: at > 0 ? content.slice(at + EXCERPT_SEPARATOR.length).trimStart() : content };
}
var isLineBreak = (node) => node?.type === "text" && !node.value?.trim();
function dropRawHtml(page) {
  const drop = (node) => {
    if (!node.children) return;
    node.children = node.children.filter((child) => child.type !== "raw");
    node.children.forEach(drop);
  };
  drop(page);
  const blocks = page.children ?? [];
  while (isLineBreak(blocks[0])) blocks.shift();
  while (isLineBreak(blocks.at(-1))) blocks.pop();
}

// src/parseSafeMdast.ts
var depsPromise = null;
function loadDeps() {
  if (!depsPromise) {
    depsPromise = Promise.resolve().then(() => (init_mdastDeps(), mdastDeps_exports)).then((m) => {
      const d = m;
      return {
        fromMarkdown: d.fromMarkdown,
        mdxJsx: d.mdxJsx,
        mdxJsxFromMarkdown: d.mdxJsxFromMarkdown,
        gfm: d.gfm,
        gfmFromMarkdown: d.gfmFromMarkdown,
        toHast: d.toHast,
        remarkAdmonitions: d.remarkAdmonitions,
        remarkWikiLinks: d.remarkWikiLinks,
        remarkHeadingAnchors: d.remarkHeadingAnchors
      };
    });
  }
  return depsPromise;
}
async function parseSafeMdast(source, options = {}) {
  const {
    fromMarkdown: fromMarkdown2,
    mdxJsx: mdxJsx2,
    mdxJsxFromMarkdown: mdxJsxFromMarkdown2,
    gfm: gfm2,
    gfmFromMarkdown: gfmFromMarkdown2,
    toHast: toHast2,
    remarkAdmonitions: remarkAdmonitions2,
    remarkWikiLinks: remarkWikiLinks2,
    remarkHeadingAnchors: remarkHeadingAnchors2
  } = await loadDeps();
  const markdown = options.format === "md";
  const { data, content } = markdown ? await splitFrontmatter(source) : { data: {}, content: source };
  const tree = fromMarkdown2(content, {
    // `mdxJsx()` WITHOUT an acorn option → JSX tags + literal attrs; expressions are
    // raw strings, never estree. The mdx *expression* extension is intentionally
    // absent, so `{…}` in body text stays literal. GFM for tables/task-lists.
    extensions: markdown ? [gfm2()] : [mdxJsx2(), gfm2()],
    mdastExtensions: markdown ? [gfmFromMarkdown2()] : [mdxJsxFromMarkdown2(), gfmFromMarkdown2()]
  });
  remarkAdmonitions2()(tree);
  remarkWikiLinks2()(tree);
  remarkHeadingAnchors2({ sectionIds: options.sectionIds !== false && data.sectionIds !== false })(tree);
  if (!markdown) return tree;
  const page = toHast2(tree, {
    allowDangerousHtml: true,
    passThrough: ["mdxJsxFlowElement", "mdxJsxTextElement"]
  });
  dropRawHtml(page);
  page.format = "md";
  return page;
}

// src/renderMdast.tsx
import { createElement, Fragment } from "react";

// src/sanitizeUrl.ts
var SCHEME = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
var ALLOWED_SCHEMES = /* @__PURE__ */ new Set(["http", "https", "mailto"]);
var CONTROL_CHARS = /[\u0000-\u001F\u007F]/g;
function sanitizeUrl(url) {
  if (typeof url !== "string") return void 0;
  const cleaned = url.replace(CONTROL_CHARS, "").trim();
  if (cleaned === "") return void 0;
  const m = SCHEME.exec(cleaned);
  if (!m) return cleaned;
  return ALLOWED_SCHEMES.has(m[1].toLowerCase()) ? cleaned : void 0;
}

// src/htmlElement.ts
var TAGS = new Set(
  "a blockquote br code del em h1 h2 h3 h4 h5 h6 hr img input li ol p pre section strong sup table tbody td th thead tr ul".split(" ")
);
var htmlTag = (node) => typeof node.tagName === "string" && TAGS.has(node.tagName) ? node.tagName : void 0;
var text = (v) => typeof v === "string" ? v : void 0;
var flag = (v) => typeof v === "boolean" ? v : void 0;
var count = (v) => typeof v === "number" ? v : void 0;
var words = (v) => Array.isArray(v) ? v.join(" ") : void 0;
var mark = (v) => v === true || v === "" ? v : void 0;
var PROPS = {
  href: ["href", sanitizeUrl],
  src: ["src", sanitizeUrl],
  id: ["id", text],
  "data-slug": ["data-slug", text],
  title: ["title", text],
  alt: ["alt", text],
  start: ["start", count],
  className: ["className", words],
  type: ["type", (v) => v === "checkbox" ? v : void 0],
  checked: ["checked", flag],
  disabled: ["disabled", flag],
  // The compiler writes a table cell's alignment as a style (`tableCellAlignToStyle`).
  align: ["style", (v) => v === "left" || v === "center" || v === "right" ? { textAlign: v } : void 0],
  dataFootnotes: ["data-footnotes", mark],
  dataFootnoteRef: ["data-footnote-ref", mark],
  dataFootnoteBackref: ["data-footnote-backref", mark],
  ariaDescribedBy: ["aria-describedby", words],
  ariaLabel: ["aria-label", text]
};
function htmlProps(node) {
  const props = {};
  for (const [name, value] of Object.entries(node.properties ?? {})) {
    const rule = Object.hasOwn(PROPS, name) ? PROPS[name] : void 0;
    const converted = rule?.[1](value);
    if (rule && converted !== void 0) props[rule[0]] = converted;
  }
  return props;
}
var holdsNoText = (tag) => /^(table|thead|tbody|tr)$/.test(tag);

// src/wikilink.ts
var WIKILINK2 = /\[\[([^[\]]+)\]\]/g;
function parseWikiInner(inner) {
  const pipe = inner.indexOf("|");
  let target;
  let label;
  if (pipe === -1) {
    target = inner.trim();
  } else {
    label = inner.slice(0, pipe).trim();
    target = inner.slice(pipe + 1).trim();
  }
  if (target === "") return null;
  return label ? { target, label } : { target };
}
function splitWikiLinks(value) {
  if (value.indexOf("[[") === -1) return null;
  const out = [];
  let lastIndex = 0;
  let produced = false;
  WIKILINK2.lastIndex = 0;
  let match;
  while ((match = WIKILINK2.exec(value)) !== null) {
    const token = parseWikiInner(match[1]);
    if (!token) continue;
    if (match.index > lastIndex) out.push({ text: value.slice(lastIndex, match.index) });
    out.push({ wiki: token });
    lastIndex = match.index + match[0].length;
    produced = true;
  }
  if (!produced) return null;
  if (lastIndex < value.length) out.push({ text: value.slice(lastIndex) });
  return out;
}

// src/renderMdast.tsx
init_dist();
function literalProps(attributes) {
  const props = {};
  for (const attr of attributes ?? []) {
    if (attr.type !== "mdxJsxAttribute") continue;
    if (typeof attr.name !== "string") continue;
    if (typeof attr.value === "string") props[attr.name] = attr.value;
    else if (attr.value === null || attr.value === void 0) props[attr.name] = "";
  }
  return props;
}
var keyCounter = 0;
var nextKey = () => `sc-${keyCounter++}`;
function elementFor(tag, components) {
  return components?.[tag] ?? tag;
}
function renderWiki(token, opts) {
  const label = token.label ?? token.target;
  if (resolveLinkTarget(token.target).state === "invalid") return label;
  const href = opts.resolveWikiLink?.(token.target);
  const safe = href !== void 0 ? sanitizeUrl(href) : void 0;
  if (safe === void 0) return label;
  return createElement(
    elementFor("a", opts.components),
    { href: safe, "data-wikilink": token.target, key: nextKey() },
    label
  );
}
function renderText(value, opts) {
  const parts = splitWikiLinks(value);
  if (!parts) return value;
  return parts.map(
    (p, i) => "text" in p ? createElement(Fragment, { key: `t${i}` }, p.text) : createElement(Fragment, { key: `w${i}` }, renderWiki(p.wiki, opts))
  );
}
function renderChildren(node, opts) {
  return (node.children ?? []).map((c, i) => renderNode(c, opts, i));
}
function renderElement(node, opts, key) {
  const tag = htmlTag(node);
  const children = renderChildren(node, opts);
  if (!tag) return createElement(Fragment, { key }, ...children);
  const props = htmlProps(node);
  if (tag === "a" && props.href === void 0) return createElement(Fragment, { key }, ...children);
  if (tag === "img" && props.src === void 0) {
    return createElement(Fragment, { key }, props.alt);
  }
  const inner = holdsNoText(tag) ? children.filter((child) => typeof child !== "string") : children;
  return createElement(opts.components?.[tag] ?? tag, { key, ...props }, ...inner);
}
var HEADING_TAGS = ["h1", "h2", "h3", "h4", "h5", "h6"];
function renderNode(node, opts, index = 0) {
  const key = `n${index}`;
  switch (node.type) {
    case "root":
      return createElement(Fragment, { key }, ...renderChildren(node, opts));
    case "text":
      return opts.markdown ? node.value : renderText(node.value ?? "", opts);
    case "element":
      return renderElement(node, opts, key);
    case "paragraph":
      return createElement("p", { key }, ...renderChildren(node, opts));
    case "heading": {
      const tag = HEADING_TAGS[Math.min(Math.max((node.depth ?? 1) - 1, 0), 5)];
      const hp = node.data?.hProperties;
      const headingProps = {};
      if (typeof hp?.id === "string") headingProps.id = hp.id;
      if (typeof hp?.["data-slug"] === "string") headingProps["data-slug"] = hp["data-slug"];
      return createElement(tag, { key, ...headingProps }, ...renderChildren(node, opts));
    }
    case "strong":
      return createElement("strong", { key }, ...renderChildren(node, opts));
    case "emphasis":
      return createElement("em", { key }, ...renderChildren(node, opts));
    case "delete":
      return createElement("del", { key }, ...renderChildren(node, opts));
    case "inlineCode":
      return createElement("code", { key }, node.value ?? "");
    case "code":
      return createElement("pre", { key }, createElement("code", null, node.value ?? ""));
    case "blockquote":
      return createElement("blockquote", { key }, ...renderChildren(node, opts));
    case "list":
      return createElement(node.ordered ? "ol" : "ul", { key }, ...renderChildren(node, opts));
    case "listItem":
      return createElement("li", { key }, ...renderChildren(node, opts));
    case "thematicBreak":
      return createElement("hr", { key });
    case "break":
      return createElement("br", { key });
    case "link": {
      const href = sanitizeUrl(node.url);
      if (href === void 0) return createElement(Fragment, { key }, ...renderChildren(node, opts));
      return createElement(
        elementFor("a", opts.components),
        { key, href, title: node.title ?? void 0 },
        ...renderChildren(node, opts)
      );
    }
    case "image": {
      const src = sanitizeUrl(node.url);
      if (src === void 0) return node.alt ? createElement(Fragment, { key }, node.alt) : null;
      return createElement(elementFor("img", opts.components), {
        key,
        src,
        alt: node.alt ?? "",
        title: node.title ?? void 0
      });
    }
    // GFM tables.
    case "table":
      return createElement("table", { key }, createElement("tbody", null, ...renderChildren(node, opts)));
    case "tableRow":
      return createElement("tr", { key }, ...renderChildren(node, opts));
    case "tableCell":
      return createElement("td", { key }, ...renderChildren(node, opts));
    // Raw HTML (`<script>`, `<div onclick>` at block level) → INERT TEXT. No
    // `rehype-raw`, never `dangerouslySetInnerHTML`. The literal markup is shown, not run.
    case "html":
      return createElement(Fragment, { key }, node.value ?? "");
    // JSX `<Component/>` syntax → registry lookup by NAME, literal props only.
    case "mdxJsxFlowElement":
    case "mdxJsxTextElement": {
      const name = typeof node.name === "string" ? node.name : "";
      const Component = name ? opts.components?.[name] : void 0;
      const children = renderChildren(node, opts);
      if (!Component) {
        if (name === "WikiLink") {
          const props = literalProps(node.attributes);
          if (!props.target) return null;
          return createElement(
            Fragment,
            { key },
            renderWiki({ target: props.target, label: props.label || void 0 }, opts)
          );
        }
        return createElement(Fragment, { key }, ...children);
      }
      return createElement(Component, { key, ...literalProps(node.attributes) }, ...children);
    }
    // Inert expression nodes (should not occur — expression extension is off — but be
    // defensive if a tree from elsewhere carries them): render nothing.
    case "mdxFlowExpression":
    case "mdxTextExpression":
    case "mdxjsEsm":
      return null;
    default:
      return node.children ? createElement(Fragment, { key }, ...renderChildren(node, opts)) : null;
  }
}
function renderMdast(tree, options = {}) {
  keyCounter = 0;
  return renderNode(tree, { ...options, markdown: tree.format === "md" });
}

// src/SafeContent.tsx
function SafeContent({ source, format, fallback = null, onError, ...options }) {
  const [tree, setTree] = useState(null);
  const runId = useRef(0);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  });
  useEffect(() => {
    const id = ++runId.current;
    setTree(null);
    let cancelled = false;
    parseSafeMdast(source, { format }).then((parsed) => {
      if (!cancelled && runId.current === id) setTree(parsed);
    }).catch((error) => {
      if (cancelled || runId.current !== id) return;
      setTree(null);
      onErrorRef.current?.(error);
    });
    return () => {
      cancelled = true;
    };
  }, [source, format]);
  const rendered = useMemo(
    () => tree ? renderMdast(tree, options) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tree, options.components, options.resolveWikiLink]
  );
  return tree ? rendered : fallback;
}
export {
  SafeContent,
  parseSafeMdast,
  parseWikiInner,
  renderMdast,
  sanitizeUrl,
  splitWikiLinks
};
