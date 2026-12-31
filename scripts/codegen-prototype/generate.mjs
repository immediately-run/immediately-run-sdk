// PROTOTYPE generator — one capability-descriptor set → three projections.
//
// Demonstrates §3 of docs/specs/SDK_SIMPLIFICATION_SPEC.md: from the SINGLE source
// we emit
//   (1) the typed wrappers .ts (the human / authoring-agent surface)
//   (2) the generated error-code unions + named types (from json-schema)
//   (3) the llms.txt fragment (the doc surface)
// The catalog (the embedded-agent surface) is host-derived from the same names, so
// it is shown as a manifest rather than re-emitted.
//
// Run:  node scripts/codegen-prototype/generate.mjs [./descriptors.<family>.mjs]
//   (default ./descriptors.spaces.mjs; also ./descriptors.streams.mjs)
//
// Dependency-free: ships a tiny json-schema→TS for the shapes the families use
// (object/enum/const/string/number/boolean/array/record/unknown/$ref/oneOf/void).
// In the real impl this step is `json-schema-to-typescript`.

import { mkdirSync, writeFileSync } from 'node:fs';

/** A TS string literal in the repo's quote style. `JSON.stringify` emits double
 *  quotes; the hand-written surface (and prettier's `singleQuote`) uses single, and
 *  the migration's acceptance test is that the emitted `.d.ts` does not change —
 *  so quote style is not cosmetic here, it is diff noise that hides real changes. */
const strLit = (v) => `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, 'generated');
// R3-166 migration: `--emit-src` writes the wrappers into the real SDK source tree
// (`src/generated/<family>.ts`) instead of the prototype's sandbox, with the import
// specifier adjusted for that depth. The doc/catalog projections still go to
// `generated/` — they are artifacts, not shipped modules.
const emitSrc = process.argv.includes('--emit-src');
const srcOutDir = join(here, '../../src/generated');
const catalogImport = emitSrc ? '../catalog' : '../../../src/catalog';
const descPath = process.argv[2] ?? './descriptors.spaces.mjs';
const { family } = await import(pathToFileURL(resolve(here, descPath)).href);

// ── tiny json-schema → TS type ────────────────────────────────────────────────
function tsType(schema) {
  if (!schema) return 'void';
  if (schema.$ref) return schema.$ref;
  if (schema.const !== undefined)
    return typeof schema.const === 'string' ? strLit(schema.const) : JSON.stringify(schema.const);
  if (Array.isArray(schema.oneOf)) return schema.oneOf.map(tsType).join(' | ');
  switch (schema.type) {
    case 'null':
      return 'null';
    case 'void':
      return 'void';
    case 'unknown':
      return 'unknown';
    case 'record':
      return 'Record<string, unknown>';
    case 'string':
      return Array.isArray(schema.enum) ? schema.enum.map((v) => strLit(v)).join(' | ') : 'string';
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    // `T[]`, not `Array<T>`: type-identical to TypeScript, but the hand-written
    // surface uses `T[]`, and the migration's acceptance test is that the emitted
    // `.d.ts` does not change. Cosmetic churn in a "no-op swap" is noise that hides
    // the real diffs. Parenthesise unions so `A | B` becomes `(A | B)[]`.
    case 'array': {
      const inner = tsType(schema.items);
      return /[|&]/.test(inner) ? `(${inner})[]` : `${inner}[]`;
    }
    case 'object': {
      const props = schema.properties ?? {};
      const required = new Set(schema.required ?? []);
      const lines = Object.entries(props).map(([k, v]) => `${k}${required.has(k) ? '' : '?'}: ${tsType(v)}`);
      return lines.length ? `{ ${lines.join('; ')} }` : 'Record<string, never>';
    }
    default:
      return 'unknown';
  }
}

function emitNamedType(name, def) {
  const { schema, description } = def;
  const doc = description ? `/** ${description} */\n` : '';
  if (schema.type === 'object') {
    const props = schema.properties ?? {};
    const required = new Set(schema.required ?? []);
    const lines = Object.entries(props).map(([k, v]) => {
      const fieldDoc = v.description ? `  /** ${v.description} */\n` : '';
      return `${fieldDoc}  ${k}${required.has(k) ? '' : '?'}: ${tsType(v)};`;
    });
    return `${doc}export interface ${name} {\n${lines.join('\n')}\n}`;
  }
  // oneOf unions / enums / aliases
  const u = tsType(schema);
  return `${doc}export type ${name} =\n  | ${u.split(' | ').join('\n  | ')};`;
}

const cap1 = (s) => s.replace(/^(\w)/, (c) => c.toUpperCase());
const errUnionName = (m) => cap1(m.alias.fn) + 'Error';

function wrap(text, width) {
  const words = text.split(/\s+/);
  const out = [];
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length > width) {
      out.push(line.trim());
      line = w;
    } else line += ' ' + w;
  }
  if (line.trim()) out.push(line.trim());
  return out;
}

function jsdoc(m) {
  const lines = ['/**'];
  for (const l of wrap(m.doc, 74)) lines.push(` * ${l}`);
  lines.push(' *');
  lines.push(` * Capability: \`${m.capability}\`. Catalog name: \`${m.name}\`.`);
  if (m.kind === 'stream') {
    lines.push(` * @throws \`StreamError & { code: ${errUnionName(m)} }\` if the host rejects the stream.`);
  } else {
    lines.push(` * @throws \`Error & { code: ${errUnionName(m)} }\` on host refusal.`);
  }
  lines.push(' */');
  return lines.join('\n');
}

// ── (1)+(2) the typed wrappers + types ────────────────────────────────────────
/** The `.try()` Result variant (SDK_SIMPLIFICATION_SPEC §5, O3 resolution): every
 *  request-kind wrapper also exposes `.try(...)` returning
 *  `Promise<{ ok: true; value } | { ok: false; code }>` instead of throwing. The
 *  throwing form stays canonical (it is what `api:check` pins); `.try` is the
 *  additive sibling (R-SDKS-2). `fallback` is the code a non-typed error maps to
 *  — every generated error union contains 'unknown'. Stream-kind wrappers get no
 *  `.try`: their failure mode is a mid-iteration throw, which a partial Result
 *  cannot represent. */
function emitWithTryHelper() {
  return [
    'const withTry = <Args extends unknown[], R, E extends string>(',
    '  fn: (...args: Args) => Promise<R>,',
    '  fallback: E,',
    '): ((...args: Args) => Promise<R>) & { try: (...args: Args) => Promise<{ ok: true; value: R } | { ok: false; code: E }> } =>',
    '  Object.assign(fn, {',
    '    try: async (...args: Args) => {',
    '      try {',
    '        return { ok: true as const, value: await fn(...args) };',
    '      } catch (e) {',
    '        return { ok: false as const, code: (e as { code?: E }).code ?? fallback };',
    '      }',
    '    },',
    '  });',
  ].join('\n');
}

function emitWrappers() {
  const out = [];
  out.push('// GENERATED by scripts/codegen-prototype/generate.mjs — DO NOT EDIT.');
  out.push(`// Source of truth: descriptors.${family.scheme}.mjs`);
  out.push(`// Family: ${family.scheme} — ${family.doc.split('.')[0]}.`);
  out.push('');
  const anyStream = family.methods.some((m) => m.kind === 'stream');
  const anyReq = family.methods.some((m) => m.kind !== 'stream');
  const imports = [anyReq && 'invoke', anyStream && 'invokeStream'].filter(Boolean).join(', ');
  out.push(`import { ${imports} } from '${catalogImport}';`);
  if (anyStream) out.push("import type { StreamError } from '../../../src/protocolStream';");
  out.push('');
  if (anyReq) {
    out.push(emitWithTryHelper());
    out.push('');
  }

  for (const [name, def] of Object.entries(family.types)) {
    out.push(emitNamedType(name, def));
    out.push('');
  }

  for (const m of family.methods) {
    out.push(`export type ${errUnionName(m)} =`);
    out.push('  ' + m.errors.map((e) => strLit(e)).join(' | ') + ';');
    out.push('');
    out.push(jsdoc(m));

    // The host may omit visit fields. The SDK supplies defaults on the inventory
    // method, so both public call forms can promise a complete row.
    const resultType = tsType(m.visitDefaults ?? m.result);
    const fn = m.alias.fn;
    const positional = m.alias.positional ?? [];

    // constParams is HONORED ONLY in the positional branch below — refuse to
    // generate when a descriptor declares it anywhere else, so a wire constant
    // can never be silently dropped (review round 1, R3-723: the drift check
    // regenerates from this same generator and could not see the omission).
    if (m.constParams && !(m.kind !== 'stream' && positional.length && positional[0] !== 'opts')) {
      throw new Error(
        `generate: ${m.name} declares constParams but is not a positional request — ` +
          `the opts/no-arg/stream branches have no injection site. Restructure the alias or extend the generator.`,
      );
    }

    if (m.kind === 'stream') {
      const eventType = tsType(m.event);
      const paramsType = tsType(m.params);
      out.push(`export function ${fn}(req: ${paramsType}): AsyncGenerator<${eventType}, ${resultType}, void> {`);
      out.push(`  return invokeStream<${eventType}, ${resultType}>(${JSON.stringify(m.name)}, req);`);
      out.push('}');
      out.push('');
      continue;
    }

    // Request kind: the throwing wrapper (canonical) wrapped in withTry so the
    // `.try()` Result variant rides along as a property (§5, O3).
    const errType = errUnionName(m);
    if (positional.length && positional[0] !== 'opts') {
      const sigParams = positional.map((p) => `${p}: ${tsType(m.params.properties[p])}`).join(', ');
      const tupleTypes = positional.map((p) => tsType(m.params.properties[p])).join(', ');
      // `constParams` (R3-723): wire fields the WRAPPER injects rather than takes —
      // the T22 `confirm: true` on the space lifecycle verbs. The app's explicit
      // call is the intent; the constant keeps the host gate's shape satisfied
      // without a junk parameter on the public signature.
      const constEntries = Object.entries(m.constParams ?? {}).map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
      const objLit = `{ ${[...positional, ...constEntries].join(', ')} }`;
      const call = `invoke<${resultType === 'void' ? 'void' : resultType}>(${JSON.stringify(m.name)}, ${objLit})`;
      const impl =
        resultType === 'void'
          ? `async (${sigParams}): Promise<void> => { await ${call}; }`
          : `(${sigParams}): Promise<${resultType}> =>\n    ${call}`;
      out.push(`export const ${fn} = withTry<[${tupleTypes}], ${resultType}, ${errType}>(`);
      out.push(`  ${impl},`);
      out.push(`  'unknown',`);
      out.push(`);`);
    } else if (positional[0] === 'opts') {
      const paramsType = tsType(m.params);
      out.push(`export const ${fn} = withTry<[opts?: ${paramsType}], ${resultType}, ${errType}>(`);
      out.push(`  (opts: ${paramsType} = {}): Promise<${resultType}> =>`);
      out.push(`    invoke<${resultType}>(${JSON.stringify(m.name)}, opts),`);
      out.push(`  'unknown',`);
      out.push(`);`);
    } else {
      out.push(`export const ${fn} = withTry<[], ${resultType}, ${errType}>(`);
      out.push(`  (): Promise<${resultType}> =>`);
      const defaults = m.visitDefaults
        ? '.then(rows => rows.map(row => ({ ...row, lastVisitedAt: row.lastVisitedAt ?? null, changedSinceVisit: row.lastVisitedAt != null && row.changedSinceVisit === true })))'
        : '';
      out.push(`    invoke<${tsType(m.result)}>(${JSON.stringify(m.name)}, {})${defaults},`);
      out.push(`  'unknown',`);
      out.push(`);`);
    }
    out.push('');
  }
  return out.join('\n');
}

// ── (3) llms.txt fragment ─────────────────────────────────────────────────────
function emitLlmsTxt() {
  const out = [`## ${family.scheme} — ${family.doc}`, ''];
  out.push('| function | catalog name | capability | kind | params | yields → returns |');
  out.push('|---|---|---|---|---|---|');
  for (const m of family.methods) {
    const params = m.params.properties ? Object.keys(m.params.properties).join(', ') || '—' : '—';
    const ret =
      m.kind === 'stream'
        ? `${m.event.$ref ?? 'event'} → ${m.result.$ref ?? tsType(m.result)}`
        : tsType(m.visitDefaults ?? m.result).replace(/\s+/g, ' ');
    out.push(`| \`${m.alias.fn}\` | \`${m.name}\` | \`${m.capability}\` | ${m.kind} | ${params} | \`${ret}\` |`);
  }
  // The O3 compact note — ONE line, not a per-row duplicate: the `.try()` surface
  // doubles nothing in the docs (spec §5's guard against the O4 bloat concern).
  if (family.methods.some((m) => m.kind !== 'stream')) {
    out.push('');
    out.push(
      'Every request-kind wrapper above also exposes `.try(...)` → `Promise<{ ok: true; value } | { ok: false; code }>` — the same call without the throw.',
    );
  }
  return out.join('\n') + '\n';
}

function emitCatalogManifest() {
  return JSON.stringify(
    family.methods.map((m) => ({
      name: m.name,
      capability: m.capability,
      stream: m.kind === 'stream' ? true : undefined,
    })),
    null,
    2,
  );
}

mkdirSync(outDir, { recursive: true });
if (emitSrc) {
  mkdirSync(srcOutDir, { recursive: true });
  writeFileSync(join(srcOutDir, `${family.scheme}.ts`), emitWrappers() + '\n');
} else {
  writeFileSync(join(outDir, `${family.scheme}.generated.ts`), emitWrappers() + '\n');
}
writeFileSync(join(outDir, `${family.scheme}.llms.txt`), emitLlmsTxt());
writeFileSync(join(outDir, `${family.scheme}.catalog.json`), emitCatalogManifest() + '\n');

console.log(`Generated ${family.scheme} from 1 descriptor set:`);
console.log(
  emitSrc
    ? `  src/generated/${family.scheme}.ts        (typed wrappers + types + error unions — SHIPPED)`
    : `  generated/${family.scheme}.generated.ts   (typed wrappers + types + error unions)`,
);
console.log(`  generated/${family.scheme}.llms.txt       (doc projection)`);
console.log(`  generated/${family.scheme}.catalog.json   (catalog manifest — host-derived twin)`);
console.log(`\n${family.methods.length} methods, ${Object.keys(family.types).length} shared types — one edit each.`);
