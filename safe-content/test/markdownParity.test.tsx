// @vitest-environment node
//
// Markdown mode against the compiled `.md` path (REPO_CONTENT_DISPATCH_SPEC §10.6, R3-1417).
// The left side is the platform's real compiler, `compileMdx` of `@immediately-run/transpiler`,
// run and rendered with the same components as the right side. Nothing here says what the
// HTML should be: the compiler does.
import { describe, expect, it } from 'vitest';
import { createElement, type ComponentType, type ReactNode } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { transformSync } from 'esbuild';
import { compileMdx } from '@immediately-run/transpiler';
import { FrontmatterError } from '../src/markdownTree';
import { parseSafeMdast, type ParseSafeMdastOptions } from '../src/parseSafeMdast';
import {
  renderMdast,
  type RenderMdastOptions,
  type SafeContentComponents,
  type SafeContentMarkdownComponents,
} from '../src/renderMdast';

// Each component prints its name and props, so a missing or a changed prop shows.
const printed = (name: string) => (props: { children?: ReactNode }) => {
  const { children, ...rest } = props;
  return createElement('ir-component', { name, 'data-props': JSON.stringify(rest) }, children);
};
const components: SafeContentComponents = {
  Admonition: printed('Admonition'),
  WikiLink: printed('WikiLink'),
  HeadingAnchor: printed('HeadingAnchor'),
  Widget: printed('Widget'),
};

async function compiled(source: string, map: Record<string, unknown> = components): Promise<string> {
  const { code } = transformSync(await compileMdx(source, '/page.md'), {
    loader: 'jsx',
    jsx: 'automatic',
    format: 'cjs',
  });
  const module = { exports: {} as { default: ComponentType } };
  const load = (id: string) => (id === 'react/jsx-runtime' ? jsxRuntime : { useMDXComponents: () => map });
  new Function('module', 'exports', 'require', code)(module, module.exports, load);
  return renderToStaticMarkup(createElement(module.exports.default));
}

async function safe(
  source: string,
  options: ParseSafeMdastOptions,
  overrides: RenderMdastOptions = {},
): Promise<string> {
  return renderToStaticMarkup(renderMdast(await parseSafeMdast(source, options), { components, ...overrides }));
}

const markdown: ParseSafeMdastOptions = { format: 'md' };

const CASES: Record<string, string> = {
  'an autolink': 'See <https://example.org/a?b=c&d> and <me@example.org>.',
  'an HTML comment': 'a <!-- inline --> b\n\n<!-- a\nblock -->\n\nc',
  'raw HTML':
    '<div align="center">\n\n**x** <b>y</b>\n\n</div>\n\n<img src="a.png" onerror="x()">\n\n<script>x()</script>',
  'an unclosed tag': 'one<br>two\n\n<p align="center">\nthree\n\nfour <img src="a.png">',
  'a component, which is raw HTML in Markdown': 'a <Widget x="1">b</Widget>\n\n<Widget />',
  'List<String>': 'A `Map<K>` and a List<String> of them.',
  frontmatter: '---\ntitle: "A: b"\ntags: [x]\n---\n\n# Heading\n',
  'frontmatter with sectionIds: false': '---\nsectionIds: false\n---\n## 1.2 Scope\n',
  'frontmatter that is a list': '---\n- a\n---\nbody',
  'an excerpt after frontmatter that is a list': '---\n- a\n---\nshort\n\n<More />\n\nlong',
  'an excerpt': '---\na: 1\n---\nshort\n\n<More />\n\nlong',
  'a rule at the top that is not frontmatter': '---\n\ntext\n',
  'literal braces': 'a {b} {1 + 1} `{c}` {/* d */} <T {e}> <p title={f}>',
  'an admonition': '> [!WARNING]\n> Hot *stuff*.\n\n:::tip[Title]\nInside.\n:::',
  'wiki links': '[[a.md]] and [[Label|b.md#sec-1]], not `[[c.md]]`\n\n```\n[[d.md]]\n```',
  'headings with ids': '# A `b` c\n\n## 1. Scope\n\n## Two\n\n## Two',
  'reference links': '[a][r] ![i][r] [r] [missing][no]\n\n[r]: https://example.org/x "t"',
  footnotes: 'x[^1] y[^b] z[^1]\n\n[^1]: note *b*\n[^b]: other',
  'lists, tight, loose, numbered and with tasks':
    '- a\n- b\n\n<!-- -->\n\n- a\n\n- b\n\n3. c\n4. d\n\n* [x] e\n* [ ] f',
  'a table': '| a | b | c |\n|:--|--:|---|\n| 1 | `x` | [[y.md]] |',
  code: '```js title="x"\nlet a = "<b>";\n```\n\n    indented',
  'URLs that need encoding': '[x](<a b.md>) ![z](é.png) www.example.org',
  'the rest': '> quote\n\n***\n\na  \nb ~~c~~ **d** _e_ &copy; \\*f\\*',
};

describe('Markdown mode renders what the compiled page renders', () => {
  it.each(Object.entries(CASES))('%s', async (_name, source) => {
    expect(await safe(source, markdown)).toBe(await compiled(source));
  });

  // The proof that the comparison can fail. The default syntax rejects these pages, or
  // renders them in another way.
  it.each(Object.entries(CASES))('%s, with the mode off: not the same', async (_name, source) => {
    const off = await safe(source, {}).catch(() => 'rejected');
    expect(off).not.toBe(await compiled(source));
  });

  it("uses the host's component for any tag, as the compiled page does", async () => {
    const markdownComponents = { pre: printed('pre'), td: printed('td'), a: printed('a') };
    const source = `${CASES['a table']}\n\n${CASES.code}\n\n${CASES['reference links']}`;
    const html = await safe(source, markdown, { markdownComponents });
    expect(html).toBe(await compiled(source, { ...components, ...markdownComponents }));
    expect(html).toContain('name="pre"');
  });

  it('passes compiled prop values to typed host overrides, omitting unchecked attributes', async () => {
    const markdownComponents: SafeContentMarkdownComponents = {
      ol: ({ start, children }) => createElement('ol', { 'data-start': start?.trim() }, children),
      input: (props) => {
        const checked: boolean | undefined = props.checked;
        return createElement('span', { 'data-checked': Object.hasOwn(props, 'checked') ? String(checked) : 'omitted' });
      },
      td: ({ style, children }) => createElement('td', { 'data-align': style?.textAlign }, children),
    };
    const source = '3. [ ] a\n4. [x] b\n\n| a |\n| :- |\n| b |';
    const html = await safe(source, markdown, { markdownComponents });
    expect(html).toBe(await compiled(source, markdownComponents));
    expect(html).toContain('data-start="3"');
    expect(html).toContain('data-checked="omitted"');
    expect(html).toContain('data-checked="true"');
    expect(html).toContain('data-align="left"');
  });

  it('fails on frontmatter that is not valid YAML, as the compiler does', async () => {
    const source = '---\na: b: c\n---\nbody';
    await expect(compiled(source)).rejects.toThrow(/frontmatter \(line 2/);
    await expect(safe(source, markdown)).rejects.toThrow(FrontmatterError);
    await expect(safe(source, markdown)).rejects.toMatchObject({ line: 2 });
  });
});

describe('Markdown mode differs from the compiled page only in URLs', () => {
  it('a link with a rejected or an empty address is its text, an image its alternative text', async () => {
    expect(await safe('[a](javascript:x) [b](data:x) [c]() ![d](data:x)', markdown)).toBe('<p>a b c d</p>');
  });
});

describe('the default is unchanged', () => {
  it('reads MDX syntax, keeps the Markdown tree, and `mdx` is the same as nothing', async () => {
    const source = '---\na: 1\n---\n\n<Widget x="1" />\n\n- [ ] a {b}';
    const tree = await parseSafeMdast(source);
    expect(tree).toEqual(await parseSafeMdast(source, { format: 'mdx' }));
    expect(tree.children?.map((n) => n.type)).toEqual(['thematicBreak', 'heading', 'mdxJsxFlowElement', 'list']);
    expect(tree.format).toBeUndefined();
    await expect(parseSafeMdast('<https://example.org>')).rejects.toThrow();
  });
});
