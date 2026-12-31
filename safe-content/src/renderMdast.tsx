import { createElement, Fragment, type ComponentType, type JSX, type ReactNode } from 'react';
import { sanitizeUrl } from './sanitizeUrl';
import { holdsNoText, htmlProps, htmlTag, type MarkdownTag } from './htmlElement';
import { splitWikiLinks, type WikiLinkToken } from './wikilink';
import { resolveLinkTarget } from '@immediately-run/mdx-plugins';
import type { SafeMdastNode, SafeMdxAttribute } from './parseSafeMdast';

// The mdast→React renderer for the safe content path (TRUST_MODES_SPEC §5.1). PURE
// and synchronous — it only reads `node.type` off an already-parsed tree, so it
// carries no ESM dep and is exhaustively unit-testable. Every security property lives
// here:
//
//  - **JSX tags resolve ONLY to a component registry, by name.** A `<Component/>`
//    node becomes `registry[name]` with **literal string props only**; an unknown tag
//    renders its children inert (a Fragment, no element) — so author-written `<div
//    onclick=…>`, `<img onerror=…>`, `<script>` never become an intrinsic element with
//    attacker attributes. (Block-level raw HTML arrives as an `html` node, below.)
//    ONE carve-out (R3-1068): an unregistered `<WikiLink>` — the childless element this
//    package's own parser emits for every `[[…]]` — renders through `renderWiki` (inert
//    text, or a sanitizeUrl-gated in-mount anchor), because the children-fallback would
//    erase the link text; it receives no author attributes beyond the literal
//    `target`/`label` strings, and no other unknown tag is excepted.
//  - **Expression attributes are dropped.** `f={fetch("/x")}` / `{...spread}` are
//    `mdxJsxExpressionAttribute` or object-valued `mdxJsxAttribute`s — never passed to
//    a component, never evaluated. (There is also no evaluator to reach — parse used
//    no acorn.)
//  - **Raw HTML is inert text.** `html` nodes render as their literal string via a
//    text node — never `dangerouslySetInnerHTML` (no `rehype-raw`).
//    Markdown mode drops them while parsing instead, as the compiled page does.
//  - **`element` nodes (Markdown mode) pass two allowlists**, of tags and of attributes
//    (`htmlElement.ts`), and their URLs pass the sanitizer below.
//  - **URL-scheme sanitizer** on every `link`/`image` URL (`sanitizeUrl`).
//  - **Wikilinks resolve in-mount only** via an injected resolver; the renderer never
//    fetches.

export interface SafeContentComponents {
  /** Safe components an app exposes to `<Component/>` syntax (host/app-provided).
   *  Looked up by the JSX tag name; anything not here renders inert. */
  [tag: string]: React.ComponentType<Record<string, string>>;
}

/** Host overrides for Markdown elements. The compiler emits `ol.start` as a string. */
export type SafeContentMarkdownComponents = {
  [Tag in MarkdownTag]?: ComponentType<
    Tag extends 'ol' ? Omit<JSX.IntrinsicElements['ol'], 'start'> & { start?: string } : JSX.IntrinsicElements[Tag]
  >;
};

export interface RenderMdastOptions {
  /** Registry for literal JSX and plugin components. Also provides the legacy `a`/`img` overrides. */
  components?: SafeContentComponents;
  /** Intrinsic tag overrides in Markdown mode. These take precedence over `components.a` and `components.img`. */
  markdownComponents?: SafeContentMarkdownComponents;
  /**
   * Resolve a wikilink target to an href, **within the granted mount only** — a pure,
   * synchronous, mount-scoped lookup that MUST NOT fetch or reach out of the mount.
   * Return `undefined` for an unresolvable/out-of-mount target (rendered as inert
   * text). Absent ⇒ every wikilink renders as inert text.
   */
  resolveWikiLink?: (target: string) => string | undefined;
}

type RenderState = RenderMdastOptions & {
  /** The tree was parsed in Markdown mode. */
  markdown?: boolean;
};

/** Extract the literal string props of a JSX element — `mdxJsxAttribute`s whose value
 *  is a plain string. Expression attributes (object value) and spreads are DROPPED. */
function literalProps(attributes: SafeMdxAttribute[] | undefined): Record<string, string> {
  const props: Record<string, string> = {};
  for (const attr of attributes ?? []) {
    if (attr.type !== 'mdxJsxAttribute') continue; // drop `{...spread}`
    if (typeof attr.name !== 'string') continue;
    // A literal attribute's value is a string (or null → boolean-ish `true`). An
    // expression value is an object (`mdxJsxAttributeValueExpression`) — DROP it: it
    // is an inert raw string, never a real value, and must never reach a component.
    if (typeof attr.value === 'string') props[attr.name] = attr.value;
    else if (attr.value === null || attr.value === undefined) props[attr.name] = '';
    // object-valued (expression) → skipped
  }
  return props;
}

let keyCounter = 0;
const nextKey = () => `sc-${keyCounter++}`;

/**
 * The element to build for a link/image: the host's registered override when it has one,
 * else the intrinsic tag.
 *
 * **Why this is safe.** `components` is the HOST's registry — the same one `<Component/>`
 * syntax resolves against — never author input. An author cannot add to it or choose one
 * here, because the lookup is by a FIXED key (`'a'`/`'img'`), not by anything read out of
 * the document. The URL is still `sanitizeUrl`'d before it is handed over, and only props
 * this renderer controls are passed. The trust boundary is unchanged: author text still
 * reaches nothing but children and a sanitized URL.
 *
 * **Why it is needed.** Without it, a safe-rendered document's links are raw `<a href>`,
 * so a click performs a REAL navigation. Inside an app's sandboxed iframe that is fatal —
 * the frame navigates away from the app, and in a routed host app it dies with
 * `Failed to construct 'URL': Invalid URL`. Hosts route links through a component for
 * exactly this reason, and the compiled-MDX path has always honoured that component; the
 * safe path silently ignored it, so one document behaved differently on the two renderers.
 */
function elementFor(tag: 'a' | 'img', opts: RenderState): React.ElementType {
  return (
    (opts.markdown ? opts.markdownComponents?.[tag] : undefined) ?? (opts.components?.[tag] as React.ElementType) ?? tag
  );
}

/** Render a wikilink token via the in-mount resolver, or inert text when it can't
 *  resolve (never a network call — resolution is the injected mount-scoped callback). */
function renderWiki(token: WikiLinkToken, opts: RenderState): ReactNode {
  const label = token.label ?? token.target;
  // R3-273: a malformed `$fs:` target (not mount-absolute — catches scheme
  // smuggling) is inert BEFORE the injected resolver ever sees it, so every
  // consumer fails closed identically. Consumers implement their resolver on the
  // same shared `resolveLinkTarget` for well-formed targets.
  if (resolveLinkTarget(token.target).state === 'invalid') return label;
  const href = opts.resolveWikiLink?.(token.target);
  const safe = href !== undefined ? sanitizeUrl(href) : undefined;
  if (safe === undefined) return label; // inert text — unresolved or out-of-mount
  return createElement(elementFor('a', opts), { href: safe, 'data-wikilink': token.target, key: nextKey() }, label);
}

/** Render a `text` node, splitting any `[[…]]` wikilinks out of it. */
function renderText(value: string, opts: RenderState): ReactNode {
  const parts = splitWikiLinks(value);
  if (!parts) return value;
  return parts.map((p, i) =>
    'text' in p
      ? createElement(Fragment, { key: `t${i}` }, p.text)
      : createElement(Fragment, { key: `w${i}` }, renderWiki(p.wiki, opts)),
  );
}

function renderChildren(node: SafeMdastNode, opts: RenderState): ReactNode[] {
  return (node.children ?? []).map((c, i) => renderNode(c, opts, i));
}

/**
 * Build an `element` node of Markdown mode. The host's component for the tag is used when it
 * has one, for every tag, because the compiled page does that. An author cannot use this to
 * reach a component of their choice: the tag is one of a fixed list.
 */
function renderElement(node: SafeMdastNode, opts: RenderState, key: string): ReactNode {
  const tag = htmlTag(node);
  const children = renderChildren(node, opts);
  if (!tag) return createElement(Fragment, { key }, ...children);
  const props = htmlProps(node);
  // A rejected URL: the link's text or the image's alternative text, as for Markdown nodes.
  if (tag === 'a' && props.href === undefined) return createElement(Fragment, { key }, ...children);
  if (tag === 'img' && props.src === undefined) {
    return createElement(Fragment, { key }, props.alt as string | undefined);
  }
  const inner = holdsNoText(tag) ? children.filter((child) => typeof child !== 'string') : children;
  const Element =
    tag === 'a' || tag === 'img'
      ? elementFor(tag, opts)
      : (opts.markdown ? opts.markdownComponents?.[tag] : undefined) ?? tag;
  return createElement(Element as React.ElementType, { key, ...props }, ...inner);
}

// Standard mdast block/inline nodes → a FIXED, safe React element. We control every
// attribute; author input only reaches text content and (sanitized) URLs.
const HEADING_TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;

function renderNode(node: SafeMdastNode, opts: RenderState, index = 0): ReactNode {
  const key = `n${index}`;
  switch (node.type) {
    case 'root':
      return createElement(Fragment, { key }, ...renderChildren(node, opts));
    case 'text':
      // In Markdown mode the plugin has made every wiki link an element, and text can also be
      // the content of a code block, where `[[…]]` is not a link.
      return opts.markdown ? node.value : renderText(node.value ?? '', opts);
    case 'element':
      return renderElement(node, opts, key);
    case 'paragraph':
      return createElement('p', { key }, ...renderChildren(node, opts));
    case 'heading': {
      const tag = HEADING_TAGS[Math.min(Math.max((node.depth ?? 1) - 1, 0), 5)];
      // R3-213: the no-acorn path has no hast stage, so the heading id the shared
      // `remarkHeadingAnchors` plugin sets via `data.hProperties.id` (+ the `data-slug`
      // fallback, R3-211) must be translated to React props HERE, or headings render
      // id-less and deep-linking (`#sec-8-9`) breaks in the safe path. These are
      // plugin-computed literal strings, not author input — safe to pass through.
      const hp = (node.data as { hProperties?: Record<string, unknown> } | undefined)?.hProperties;
      const headingProps: Record<string, string> = {};
      if (typeof hp?.id === 'string') headingProps.id = hp.id;
      if (typeof hp?.['data-slug'] === 'string') headingProps['data-slug'] = hp['data-slug'];
      return createElement(tag, { key, ...headingProps }, ...renderChildren(node, opts));
    }
    case 'strong':
      return createElement('strong', { key }, ...renderChildren(node, opts));
    case 'emphasis':
      return createElement('em', { key }, ...renderChildren(node, opts));
    case 'delete':
      return createElement('del', { key }, ...renderChildren(node, opts));
    case 'inlineCode':
      return createElement('code', { key }, node.value ?? '');
    case 'code':
      return createElement('pre', { key }, createElement('code', null, node.value ?? ''));
    case 'blockquote':
      return createElement('blockquote', { key }, ...renderChildren(node, opts));
    case 'list':
      return createElement(node.ordered ? 'ol' : 'ul', { key }, ...renderChildren(node, opts));
    case 'listItem':
      return createElement('li', { key }, ...renderChildren(node, opts));
    case 'thematicBreak':
      return createElement('hr', { key });
    case 'break':
      return createElement('br', { key });
    case 'link': {
      const href = sanitizeUrl(node.url);
      // A rejected scheme → render the link TEXT only (inert), never an <a href>.
      if (href === undefined) return createElement(Fragment, { key }, ...renderChildren(node, opts));
      return createElement(
        elementFor('a', opts),
        { key, href, title: node.title ?? undefined },
        ...renderChildren(node, opts),
      );
    }
    case 'image': {
      const src = sanitizeUrl(node.url);
      if (src === undefined) return node.alt ? createElement(Fragment, { key }, node.alt) : null;
      return createElement(elementFor('img', opts), {
        key,
        src,
        alt: node.alt ?? '',
        title: node.title ?? undefined,
      });
    }
    // GFM tables.
    case 'table':
      return createElement('table', { key }, createElement('tbody', null, ...renderChildren(node, opts)));
    case 'tableRow':
      return createElement('tr', { key }, ...renderChildren(node, opts));
    case 'tableCell':
      return createElement('td', { key }, ...renderChildren(node, opts));
    // Raw HTML (`<script>`, `<div onclick>` at block level) → INERT TEXT. No
    // `rehype-raw`, never `dangerouslySetInnerHTML`. The literal markup is shown, not run.
    case 'html':
      return createElement(Fragment, { key }, node.value ?? '');
    // JSX `<Component/>` syntax → registry lookup by NAME, literal props only.
    case 'mdxJsxFlowElement':
    case 'mdxJsxTextElement': {
      const name = typeof node.name === 'string' ? node.name : '';
      const Component = name ? opts.components?.[name] : undefined;
      const children = renderChildren(node, opts);
      // Unknown tag (not in the registry) OR a fragment `<>` → render children inert,
      // NO element, NO author attributes. This is what neutralizes `<script>`/`<div
      // onclick>`/`<img onerror>` written as JSX.
      if (!Component) {
        // R3-1068: ONE exception — the `<WikiLink target label?>` this package's own
        // parser (remarkWikiLinks in parseSafeMdast) emits for every `[[…]]`. It is
        // childless, so the children-fallback renders NOTHING and the link text
        // vanishes for every consumer that passes no WikiLink component. Route it
        // through renderWiki — the documented inert-text/anchor contract the
        // text-node path already implements. literalProps drops an expression-valued
        // target as it does for any component; no usable target renders nothing.
        // Every OTHER unknown tag keeps the children-fallback: this is not a general
        // "print unknown tags" rule, which would put author-controlled attributes
        // where the escaped-children rule holds.
        if (name === 'WikiLink') {
          const props = literalProps(node.attributes);
          if (!props.target) return null;
          return createElement(
            Fragment,
            { key },
            renderWiki({ target: props.target, label: props.label || undefined }, opts),
          );
        }
        return createElement(Fragment, { key }, ...children);
      }
      return createElement(Component, { key, ...literalProps(node.attributes) }, ...children);
    }
    // Inert expression nodes (should not occur — expression extension is off — but be
    // defensive if a tree from elsewhere carries them): render nothing.
    case 'mdxFlowExpression':
    case 'mdxTextExpression':
    case 'mdxjsEsm':
      return null;
    default:
      // Unknown node → render its children (never its raw value as markup).
      return node.children ? createElement(Fragment, { key }, ...renderChildren(node, opts)) : null;
  }
}

/**
 * Render a safe-parsed mdast tree to React. Pure and synchronous; carries every §5.1
 * security property (registry-only JSX, dropped expressions, inert raw HTML, URL
 * sanitizing, in-mount wikilinks). Feed it a tree from {@link parseSafeMdast}.
 */
export function renderMdast(tree: SafeMdastNode, options: RenderMdastOptions = {}): ReactNode {
  keyCounter = 0;
  return renderNode(tree, { ...options, markdown: tree.format === 'md' });
}
