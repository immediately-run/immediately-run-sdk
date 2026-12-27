// The I/O half of the author token file (MARKDOWN_SYNTAX_SPEC §16.6): read the file the
// lookup resolves for a routed Markdown file, and re-read it when the file, or a marker on
// the walked path, changes. The parse and the lookup are pure, in `proseTokens.ts`.

import { useEffect, useRef, useState } from 'react';

import { openAppFs, type MountFs } from './fs';
import { getHostRuntime } from './hostRuntime';
import {
  affectsTokenLookup,
  dirOfFile,
  parseProseTokenFile,
  PROSE_TOKEN_FILE_MAX_BYTES,
  resolveTokenFile,
  type ProseTokenBlocks,
  type ProseTokenProbe,
} from './proseTokens';

const warn = (message: string): void => {
  console.warn(`[immediately.run] ${message}`);
};

/**
 * "No file here" is a missing path, a directory, or no sandbox fs at all. Any other error
 * (a failed read, a permission error) is not an absence: it propagates with the path named,
 * and the hook warns rather than quietly dropping a marker's boundary or a token file.
 */
const isAbsent = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'not-found' || code === 'unavailable';
};

const failed = (path: string, error: unknown): Error =>
  new Error(`${path} could not be read (${(error as { code?: unknown } | null)?.code ?? String(error)})`);

const probeOf = (fs: MountFs): ProseTokenProbe => ({
  async size(path) {
    try {
      const stat = await fs.stat(path);
      return stat.kind === 'file' ? stat.size : null;
    } catch (error) {
      if (isAbsent(error)) return null;
      throw failed(path, error);
    }
  },
  async read(path) {
    try {
      return await fs.readFile(path, 'utf8');
    } catch (error) {
      if (isAbsent(error)) return null;
      throw failed(path, error);
    }
  },
});

interface Loaded {
  readonly blocks: ProseTokenBlocks | null;
  /** The token file to re-run the lookup for when it changes (`ResolvedTokenFile.watch`). */
  readonly watch: string | null;
}

/** A read that has not finished yet. */
interface Read {
  readonly startDir: string;
  readonly change: number;
  readonly result: Promise<Loaded>;
  /** The files that changed since it started, and that do not bear on the lookup as far as is known. */
  readonly changed: Set<string>;
}

/** Resolve, size-check, read and parse. Every refusal warns and yields no tokens. */
async function loadTokens(fs: MountFs, startDir: string): Promise<Loaded> {
  const resolved = await resolveTokenFile(startDir, probeOf(fs));
  resolved.warnings.forEach(warn);
  const { path, size, watch } = resolved;
  if (path === null) return { blocks: null, watch };
  if (size !== null && size > PROSE_TOKEN_FILE_MAX_BYTES) {
    warn(`${path} is larger than ${PROSE_TOKEN_FILE_MAX_BYTES} bytes; author tokens are off`);
    return { blocks: null, watch };
  }
  let text: string | null;
  try {
    text = await probeOf(fs).read(path);
  } catch (error) {
    // Keep the watch: fixing the file must restyle the page, even a `styles`-named one.
    warn(`${error instanceof Error ? error.message : String(error)}; author tokens are off`);
    return { blocks: null, watch };
  }
  if (text === null) {
    // Present at the lookup, gone at the read: a delete raced it, and its change re-runs us.
    warn(`${path} disappeared while it was being read; author tokens are off`);
    return { blocks: null, watch };
  }
  const parsed = parseProseTokenFile(text);
  if (!parsed.ok) {
    warn(`${path} is refused because ${parsed.reason}; author tokens are off`);
    return { blocks: null, watch };
  }
  parsed.warnings.forEach((w) => warn(`${path}: ${w}`));
  return { blocks: parsed.blocks, watch };
}

/**
 * The author token values for a routed Markdown file (repo-relative path), or `null` while
 * none apply or before the first read settles — the page renders with the defaults
 * meanwhile and is never suspended on the token file. `undefined` reads nothing.
 */
export function useProseTokens(filename: string | undefined): ProseTokenBlocks | null {
  const startDir = filename === undefined ? null : dirOfFile(filename);
  const [change, setChange] = useState(0);
  const [loaded, setLoaded] = useState<{ blocks: ProseTokenBlocks | null; key: string | null }>({
    blocks: null,
    key: null,
  });
  // The token file that the last finished read named. A ref, because a change can arrive after
  // that read and before React has rendered its result.
  const watched = useRef<{ startDir: string; path: string | null } | null>(null);

  // One read per (directory, change). A result that lands after unmount, or after a newer
  // read has started, is dropped. `boot` renders in StrictMode, which runs this effect twice
  // on mount: the second run takes over the read in flight, so its warnings appear once.
  const inFlight = useRef<Read | null>(null);
  useEffect(() => {
    if (startDir === null) return;
    let live = true;
    let read = inFlight.current;
    if (read === null || read.startDir !== startDir || read.change !== change) {
      const started: Read = { startDir, change, result: loadTokens(openAppFs(), startDir), changed: new Set() };
      const settled = (watch: string | null) => {
        if (inFlight.current !== started) return;
        inFlight.current = null;
        watched.current = { startDir, path: watch };
        // The name is new, so a change to that file during the read could not be recognised then.
        if ([...started.changed].some((path) => affectsTokenLookup(path, startDir, watch))) setChange((n) => n + 1);
      };
      started.result.then(
        ({ watch }) => settled(watch),
        () => settled(null),
      );
      inFlight.current = read = started;
    }
    read.result.then(
      ({ blocks }) => {
        if (live) setLoaded({ blocks, key: startDir });
      },
      (error: unknown) => {
        if (!live) return;
        warn(`${error instanceof Error ? error.message : String(error)}; author tokens are off`);
        setLoaded({ blocks: null, key: startDir });
      },
    );
    return () => {
      live = false;
    };
  }, [startDir, change]);

  useEffect(() => {
    if (startDir === null) return;
    // Not `openAppFs().onChange`: that is the `editor:read` channel, which a page in the
    // stage does not receive.
    return getHostRuntime()?.onFilesChanged?.((paths) => {
      const named = watched.current?.startDir === startDir ? watched.current.path : null;
      if (paths.some((path) => affectsTokenLookup(path, startDir, named))) setChange((n) => n + 1);
      else for (const path of paths) inFlight.current?.changed.add(path);
    });
  }, [startDir]);

  return loaded.key === startDir ? loaded.blocks : null;
}
