// What the renderer accepts of an `element` node (TRUST_MODES_SPEC §5.1).
//
// Only the Markdown mode of `parseSafeMdast` makes these nodes: `mdast-util-to-hast` builds
// them from Markdown constructs, and raw HTML is dropped, so an author cannot name a tag or
// an attribute. The two lists below do not rely on that. They hold for any tree that
// `renderMdast` is given, so a wrong or forged node cannot bring in a `<script>`, an event
// handler or an unchecked URL.
import type { SafeMdastNode } from './parseSafeMdast';
import { sanitizeUrl } from './sanitizeUrl';

const TAG_NAMES = [
  'a',
  'blockquote',
  'br',
  'code',
  'del',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'img',
  'input',
  'li',
  'ol',
  'p',
  'pre',
  'section',
  'strong',
  'sup',
  'table',
  'tbody',
  'td',
  'th',
  'thead',
  'tr',
  'ul',
] as const;

/** Intrinsic elements that the safe Markdown renderer can produce. */
export type MarkdownTag = (typeof TAG_NAMES)[number];
const TAGS: ReadonlySet<string> = new Set(TAG_NAMES);
const isMarkdownTag = (tag: unknown): tag is MarkdownTag => typeof tag === 'string' && TAGS.has(tag);

/** The tag to build for an `element` node, or `undefined` when it is not one Markdown makes. */
export const htmlTag = (node: SafeMdastNode): MarkdownTag | undefined =>
  isMarkdownTag(node.tagName) ? node.tagName : undefined;

type Convert = (value: unknown) => unknown;

const text: Convert = (v) => (typeof v === 'string' ? v : undefined);
// The compiled path omits false boolean attributes, including unchecked tasks.
const flag: Convert = (v) => (v === true ? true : undefined);
// The compiled JSX emits ordered-list starts as string attributes.
const count: Convert = (v) => (typeof v === 'number' ? String(v) : undefined);
// hast keeps a space-separated attribute as a list.
const words: Convert = (v) => (Array.isArray(v) ? v.join(' ') : undefined);
const mark: Convert = (v) => (v === true || v === '' ? v : undefined);

// hast property → React prop and the values it may have.
const PROPS: Record<string, [string, Convert]> = {
  href: ['href', sanitizeUrl],
  src: ['src', sanitizeUrl],
  id: ['id', text],
  'data-slug': ['data-slug', text],
  title: ['title', text],
  alt: ['alt', text],
  start: ['start', count],
  className: ['className', words],
  type: ['type', (v) => (v === 'checkbox' ? v : undefined)],
  checked: ['checked', flag],
  disabled: ['disabled', flag],
  // The compiler writes a table cell's alignment as a style (`tableCellAlignToStyle`).
  align: ['style', (v) => (v === 'left' || v === 'center' || v === 'right' ? { textAlign: v } : undefined)],
  dataFootnotes: ['data-footnotes', mark],
  dataFootnoteRef: ['data-footnote-ref', mark],
  dataFootnoteBackref: ['data-footnote-backref', mark],
  ariaDescribedBy: ['aria-describedby', words],
  ariaLabel: ['aria-label', text],
};

/** The React props of an `element` node. `href` and `src` are missing when their scheme is not allowed. */
export function htmlProps(node: SafeMdastNode): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(node.properties ?? {})) {
    const rule = Object.hasOwn(PROPS, name) ? PROPS[name] : undefined;
    const converted = rule?.[1](value);
    if (rule && converted !== undefined) props[rule[0]] = converted;
  }
  return props;
}

/** The tags inside which HTML has no text, only other tags. The compiler drops line breaks there. */
export const holdsNoText = (tag: string): boolean => /^(table|thead|tbody|tr)$/.test(tag);
