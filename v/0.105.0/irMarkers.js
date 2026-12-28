import "./chunk-VHAA22YE.js";
const IR_MARKERS = {
  "ir.open": ["url", "provider", "ns", "repo", "ref", "refKind"],
  "ir.fetch": ["source", "bytes", "requestCount", "cacheHit", "httpStatus"],
  "ir.mount": ["phantomCount", "writablePrimed"],
  "ir.sandbox.boot": [],
  "ir.transpile": ["moduleCount", "cacheHit", "bytesIn", "bytesOut", "module"],
  "ir.deps": ["depCount", "bytes", "requestCount", "cacheHit", "cdn", "package"],
  "ir.eval": ["moduleCount"],
  "ir.fmp": [],
  "ir.interactive": ["cold"],
  "ir.verify": ["result", "blocking"],
  "ir.refresh": ["bytes"]
};
const ATTR_TYPES = {
  url: "string",
  provider: "string",
  ns: "string",
  repo: "string",
  ref: "string",
  refKind: "string",
  source: "string",
  bytes: "number",
  requestCount: "number",
  cacheHit: "boolean",
  httpStatus: "number",
  phantomCount: "number",
  writablePrimed: "boolean",
  moduleCount: "number",
  bytesIn: "number",
  bytesOut: "number",
  module: "string",
  depCount: "number",
  cdn: "string",
  package: "string",
  cold: "boolean",
  result: "string",
  blocking: "boolean"
};
const isAttrOfType = (key, value) => typeof value === ATTR_TYPES[key] && (typeof value !== "number" || Number.isFinite(value));
const isIrMarkerName = (name) => Object.prototype.hasOwnProperty.call(IR_MARKERS, name);
const isAllowedMarkerName = (name) => isIrMarkerName(name);
function validateMarker(m) {
  if (!m || typeof m.name !== "string") return null;
  if (typeof m.at !== "number" || !Number.isFinite(m.at)) return null;
  if (!isIrMarkerName(m.name)) return null;
  const allowed = IR_MARKERS[m.name];
  const attrs = m.attrs;
  if (attrs !== void 0) {
    if (typeof attrs !== "object" || attrs === null) return null;
    for (const [key, value] of Object.entries(attrs)) {
      if (!allowed.includes(key) || !isAttrOfType(key, value)) return null;
    }
  }
  return { name: m.name, at: m.at, ...attrs !== void 0 ? { attrs } : {} };
}
function resolveInteractive(rootRenderCommitAt, reportReadyAt) {
  if (reportReadyAt === void 0) return rootRenderCommitAt;
  return Math.max(rootRenderCommitAt, reportReadyAt);
}
export {
  IR_MARKERS,
  isAllowedMarkerName,
  isIrMarkerName,
  resolveInteractive,
  validateMarker
};
//# sourceMappingURL=irMarkers.js.map