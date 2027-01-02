// The shared frontmatter parser, behind its own dynamic `import()`. It brings `yaml` with
// it (~33 KB), so only a caller that renders in Markdown mode loads it.
export { parseFrontmatter } from '@immediately-run/mdx-plugins/frontmatter';
