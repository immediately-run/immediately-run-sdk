# @immediately-run/safe-content

The immediately.run **safe renderer**: untrusted Markdown/MDX-syntax content rendered
as **data**, with no evaluator anywhere in the pipeline (TRUST_MODES_SPEC §5.1).

- `parseSafeMdast` — MDX-syntax → mdast using the micromark/mdast tree with **no
  acorn**: expression nodes carry their source as inert strings, never evaluated.
- `renderMdast` — mdast → React elements. JSX tags resolve **only** through a
  component registry by name, with literal string props only; unknown tags render
  their children inert; URLs pass an allowlist; wiki-links resolve through the
  shared link-space resolver (`@immediately-run/mdx-plugins`).
- `SafeContent` — the React component wiring the two.

### Markdown mode

By default the source is read as MDX syntax. An `<https://…>` autolink, an HTML comment or a
tag that is not closed is then a parse error, which many plain READMEs run into. For a file
that the platform would compile as `.md`, ask for Markdown:

```tsx
<SafeContent
  source={readme}
  format="md"
  components={components}
  markdownComponents={{ td: ({ style, children }) => <td style={style}>{children}</td> }}
  onError={() => setAsText(true)}
/>
```

The output is the same as that of the compiled `.md` page: the frontmatter is taken off, raw
HTML tags and comments are dropped, and lists, tables, references and footnotes come out as the
compiler writes them. Two things differ, both on purpose. A link or an image whose URL scheme
is not allowed (or whose URL is empty) shows as its text. And nothing is ever evaluated.

Use `markdownComponents` for intrinsic Markdown tags: its overrides receive the same
prop types as the compiler emits, such as a string `ol.start`, a table cell `style` object,
or a boolean `input.checked` (omitted for unchecked tasks). Keep literal JSX and plugin
components such as `WikiLink` in `components`. If there is no `markdownComponents.a`
or `markdownComponents.img`, the renderer still honors
`components.a` or `components.img`, respectively.

`onError` is called when the source cannot be parsed, in both modes. In Markdown mode that is
only frontmatter that is not valid YAML. `fallback` stays on screen after an error.

This is the S3 content-framework tier's first extraction from `@immediately-run/sdk`
(PLATFORM_LAYERING_SPEC §4, R3-279). The SDK re-exports everything byte-compatibly
(`@immediately-run/sdk/safeContent/*` keeps working); depend on this package directly
only when you want the renderer without the platform client.

`@immediately-run/mdx-plugins` is a deliberate dependency (the anti-drift coupling):
the compiled and interpreted paths share one grammar, so a wiki-link or heading anchor
means the same byte on both sides.

**A T2 tool, not a platform gate:** it stops content executing as code; it certifies
nothing to the host.
