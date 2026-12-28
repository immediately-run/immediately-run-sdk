import "./chunk-VHAA22YE.js";
import { useEffect, useRef, useState } from "react";
import { openAppFs } from "./fs.js";
import { getHostRuntime } from "./hostRuntime.js";
import {
  affectsTokenLookup,
  dirOfFile,
  parseProseTokenFile,
  PROSE_TOKEN_FILE_MAX_BYTES,
  resolveTokenFile
} from "./proseTokens.js";
const warn = (message) => {
  console.warn(`[immediately.run] ${message}`);
};
const isAbsent = (error) => {
  const code = error?.code;
  return code === "not-found" || code === "unavailable";
};
const failed = (path, error) => new Error(`${path} could not be read (${error?.code ?? String(error)})`);
const probeOf = (fs) => ({
  async size(path) {
    try {
      const stat = await fs.stat(path);
      return stat.kind === "file" ? stat.size : null;
    } catch (error) {
      if (isAbsent(error)) return null;
      throw failed(path, error);
    }
  },
  async read(path) {
    try {
      return await fs.readFile(path, "utf8");
    } catch (error) {
      if (isAbsent(error)) return null;
      throw failed(path, error);
    }
  }
});
async function loadTokens(fs, startDir) {
  const resolved = await resolveTokenFile(startDir, probeOf(fs));
  resolved.warnings.forEach(warn);
  const { path, size, watch } = resolved;
  if (path === null) return { blocks: null, watch };
  if (size !== null && size > PROSE_TOKEN_FILE_MAX_BYTES) {
    warn(`${path} is larger than ${PROSE_TOKEN_FILE_MAX_BYTES} bytes; author tokens are off`);
    return { blocks: null, watch };
  }
  let text;
  try {
    text = await probeOf(fs).read(path);
  } catch (error) {
    warn(`${error instanceof Error ? error.message : String(error)}; author tokens are off`);
    return { blocks: null, watch };
  }
  if (text === null) {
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
function useProseTokens(filename) {
  const startDir = filename === void 0 ? null : dirOfFile(filename);
  const [change, setChange] = useState(0);
  const [loaded, setLoaded] = useState({
    blocks: null,
    key: null
  });
  const watched = useRef(null);
  const inFlight = useRef(null);
  useEffect(() => {
    if (startDir === null) return;
    let live = true;
    let read = inFlight.current;
    if (read === null || read.startDir !== startDir || read.change !== change) {
      const started = { startDir, change, result: loadTokens(openAppFs(), startDir), changed: /* @__PURE__ */ new Set() };
      const settled = (watch) => {
        if (inFlight.current !== started) return;
        inFlight.current = null;
        watched.current = { startDir, path: watch };
        if ([...started.changed].some((path) => affectsTokenLookup(path, startDir, watch))) setChange((n) => n + 1);
      };
      started.result.then(
        ({ watch }) => settled(watch),
        () => settled(null)
      );
      inFlight.current = read = started;
    }
    read.result.then(
      ({ blocks }) => {
        if (live) setLoaded({ blocks, key: startDir });
      },
      (error) => {
        if (!live) return;
        warn(`${error instanceof Error ? error.message : String(error)}; author tokens are off`);
        setLoaded({ blocks: null, key: startDir });
      }
    );
    return () => {
      live = false;
    };
  }, [startDir, change]);
  useEffect(() => {
    if (startDir === null) return;
    return getHostRuntime()?.onFilesChanged?.((paths) => {
      const named = watched.current?.startDir === startDir ? watched.current.path : null;
      if (paths.some((path) => affectsTokenLookup(path, startDir, named))) setChange((n) => n + 1);
      else for (const path of paths) inFlight.current?.changed.add(path);
    });
  }, [startDir]);
  return loaded.key === startDir ? loaded.blocks : null;
}
export {
  useProseTokens
};
//# sourceMappingURL=proseTokensHook.js.map