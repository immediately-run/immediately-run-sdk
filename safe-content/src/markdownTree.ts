// The parts of Markdown mode that are not parsing: the frontmatter, and the step from the
// Markdown tree to the HTML tree. Both follow the compiled `.md` path, which is
// `compileMdx` in `@immediately-run/transpiler`; `test/markdownParity.test.tsx` compares
// the two outputs.
import type { SafeMdastNode } from './parseSafeMdast';

const EXCERPT_SEPARATOR = '<More />';

/** The YAML block of a page is not valid. The compiled path fails on it too. */
export class FrontmatterError extends Error {
  readonly line?: number;
  readonly column?: number;

  constructor(message: string, line?: number, column?: number) {
    super(`frontmatter${line === undefined ? '' : ` (line ${line})`}: ${message}`);
    this.name = 'FrontmatterError';
    this.line = line;
    this.column = column;
  }
}

/**
 * Take the frontmatter off a page. The parser is the shared one. What is added here is what
 * the transpiler's `splitFrontmatter` adds to it: text before a first `<More />` is the
 * page's excerpt, which the compiled page does not show.
 */
export async function splitFrontmatter(source: string): Promise<{ data: Record<string, unknown>; content: string }> {
  const { parseFrontmatter } = await import('./frontmatterDeps');
  const { data, content, error } = parseFrontmatter(source);
  // A block that is valid YAML but not usable as metadata gives no data, and the page renders.
  if (error?.kind === 'yaml') throw new FrontmatterError(error.message, error.line, error.column);
  const at = content.indexOf(EXCERPT_SEPARATOR);
  return { data, content: at > 0 ? content.slice(at + EXCERPT_SEPARATOR.length).trimStart() : content };
}

const isLineBreak = (node?: SafeMdastNode): boolean => node?.type === 'text' && !node.value?.trim();

/**
 * Remove the author's HTML that `mdast-util-to-hast` kept as `raw` nodes: tags and comments,
 * not the text between them. Like the compiler, it leaves the line breaks around a removed
 * node, except at the start and the end of the page.
 */
export function dropRawHtml(page: SafeMdastNode): void {
  const drop = (node: SafeMdastNode): void => {
    if (!node.children) return;
    node.children = node.children.filter((child) => child.type !== 'raw');
    node.children.forEach(drop);
  };
  drop(page);
  const blocks = page.children ?? [];
  while (isLineBreak(blocks[0])) blocks.shift();
  while (isLineBreak(blocks.at(-1))) blocks.pop();
}
