// R3-46 — the ir.* vocabulary allowlist + the ir.interactive precedence rule
// (LOAD_PROFILING_SPEC §3/§3.1, LP-5 + LP2-3). The two required adversarial cases.
import { validateMarker, resolveInteractive, isAllowedMarkerName, IR_MARKERS } from './irMarkers';

describe('validateMarker — the LP-5 host vocabulary allowlist', () => {
  it('accepts a defined marker with in-schema attributes', () => {
    const m = { name: 'ir.fetch', at: 12.5, attrs: { source: 'zip', bytes: 1024 } };
    expect(validateMarker(m)).toEqual(m);
  });

  it('accepts a bare defined mark with no attrs', () => {
    expect(validateMarker({ name: 'ir.fmp', at: 1 })).toEqual({ name: 'ir.fmp', at: 1 });
  });

  it('takes a module or package as an attribute value, never as a name (§3.1, IR-148)', () => {
    const mod = { name: 'ir.transpile', at: 2, attrs: { module: '/src/App.tsx', bytesIn: 9 } };
    const pkg = { name: 'ir.deps', at: 3, attrs: { package: 'react@18.2.0', bytes: 9 } };
    expect(validateMarker(mod)).toEqual(mod);
    expect(validateMarker(pkg)).toEqual(pkg);
    for (const name of ['ir.transpile.mod[../../x]', 'ir.transpile.mod[/src/App.tsx]', 'ir.deps.pkg[react@18.2.0]']) {
      expect(isAllowedMarkerName(name)).toBe(false);
      expect(validateMarker({ name, at: 1 })).toBeNull();
    }
    // Each belongs to its own phase.
    expect(validateMarker({ name: 'ir.deps', at: 1, attrs: { module: '/src/App.tsx' } })).toBeNull();
  });

  it.each([
    ['ir.transpile', { module: 7 }],
    ['ir.transpile', { moduleCount: '<img>' }],
    ['ir.transpile', { moduleCount: Number.NaN }],
    ['ir.transpile', { cacheHit: 'yes' }],
    ['ir.deps', { package: ['react'] }],
    ['ir.deps', { bytes: null }],
    ['ir.interactive', { cold: 1 }],
  ])('DROPS %s carrying a value of the wrong type: %j', (name, attrs) => {
    expect(validateMarker({ name, at: 1, attrs })).toBeNull();
  });

  // One wrong entry in the type table would refuse a real marker, or let a wrong value in.
  it('checks every attribute of every marker against its own type', () => {
    const samples = { string: 'x', number: 1, boolean: true };
    const TYPES: Record<string, keyof typeof samples> = {
      url: 'string',
      provider: 'string',
      ns: 'string',
      repo: 'string',
      ref: 'string',
      refKind: 'string',
      source: 'string',
      bytes: 'number',
      requestCount: 'number',
      cacheHit: 'boolean',
      httpStatus: 'number',
      phantomCount: 'number',
      writablePrimed: 'boolean',
      moduleCount: 'number',
      bytesIn: 'number',
      bytesOut: 'number',
      module: 'string',
      depCount: 'number',
      cdn: 'string',
      package: 'string',
      cold: 'boolean',
      result: 'string',
      blocking: 'boolean',
    };
    for (const [name, keys] of Object.entries(IR_MARKERS)) {
      for (const key of keys) {
        const accepted = Object.entries(samples).filter(([, v]) =>
          validateMarker({ name, at: 1, attrs: { [key]: v } }),
        );
        expect([name, key, accepted.map(([type]) => type)]).toEqual([name, key, [TYPES[key]]]);
      }
    }
  });

  // The adversarial core: an untrusted sandbox must not mint arbitrary names/values
  // into the host timeline.
  it("DROPS an unknown marker name (a sandbox can't invent vocabulary)", () => {
    expect(validateMarker({ name: 'ir.evil', at: 1 })).toBeNull();
    expect(validateMarker({ name: 'ir.fetch.evil', at: 1 })).toBeNull();
    expect(validateMarker({ name: 'totally.made.up', at: 1, attrs: { x: 1 } })).toBeNull();
  });

  it('DROPS a defined marker carrying an out-of-schema attribute (no smuggled payload)', () => {
    // ir.fetch's schema has no `evil` key → the whole marker is dropped, not trimmed.
    expect(validateMarker({ name: 'ir.fetch', at: 1, attrs: { source: 'zip', evil: '<script>' } })).toBeNull();
    // ir.fmp takes NO attributes at all.
    expect(validateMarker({ name: 'ir.fmp', at: 1, attrs: { cold: true } })).toBeNull();
  });

  it('DROPS structurally invalid markers (missing/non-finite timestamp, bad shape)', () => {
    expect(validateMarker(null)).toBeNull();
    expect(validateMarker({ name: 'ir.fmp', at: Number.NaN })).toBeNull();
    expect(validateMarker({ name: 'ir.fmp', at: Infinity })).toBeNull();
    // @ts-expect-error — exercising a malformed payload from the wire
    expect(validateMarker({ name: 'ir.fmp' })).toBeNull();
    // @ts-expect-error — non-object attrs
    expect(validateMarker({ name: 'ir.fmp', at: 1, attrs: 'nope' })).toBeNull();
  });

  it('every vocabulary name is itself an allowed name (table ↔ predicate agree)', () => {
    for (const name of Object.keys(IR_MARKERS)) {
      expect(isAllowedMarkerName(name)).toBe(true);
    }
    expect(isAllowedMarkerName('ir.nope')).toBe(false);
  });
});

describe('resolveInteractive — ir.interactive = max(commit, reportReady) (LP2-3)', () => {
  it('uses the commit alone when the app never reports', () => {
    expect(resolveInteractive(100)).toBe(100);
  });

  it('DELAYS interactive when reportReady fires after the commit', () => {
    expect(resolveInteractive(100, 150)).toBe(150);
  });

  // The spoofed-early-interactive case: a reportReady() BEFORE the root-render
  // commit cannot advance interactive — it binds to the later commit, so an app
  // can't declare itself ready before it has rendered anything.
  it('CANNOT advance interactive before the root-render commit (spoofed-early-ready)', () => {
    expect(resolveInteractive(100, 40)).toBe(100); // early report is ignored for the bound
    expect(resolveInteractive(100, 0)).toBe(100);
  });
});
