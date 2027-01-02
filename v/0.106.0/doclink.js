import "./chunk-VHAA22YE.js";
import { protocolRequest } from "./sandboxUtils.js";
import { throwOnRefusal } from "./protocolRefusal.js";
import { PROTOCOL_DOCLINK } from "./generated/protocol.js";
import { SCHEMES } from "./protocolSchemes.js";
async function copyDoclink(record) {
  const res = await protocolRequest(
    SCHEMES[PROTOCOL_DOCLINK],
    "copy",
    [record]
  );
  const reply = res?.code === "invalid-params" ? { ...res, code: "invalid" } : res;
  throwOnRefusal(reply, "Could not copy the link.");
}
export {
  copyDoclink
};
//# sourceMappingURL=doclink.js.map