import "./chunk-VHAA22YE.js";
import { useEffect, useState } from "react";
import { throwOnRefusal } from "./protocolRefusal.js";
import { protocolRequest, sendMessage, addListener } from "./sandboxUtils.js";
import { DND_CANCEL, DROP_SUBSCRIPTION, DROPPED_ITEM, PROTOCOL_DND } from "./generated/protocol.js";
import { SCHEMES } from "./protocolSchemes.js";
const startItemDrag = async (item) => {
  const res = await protocolRequest(SCHEMES[PROTOCOL_DND], "startDrag", [item]);
  throwOnRefusal(res, "dnd startDrag failed");
};
const cancelItemDrag = () => {
  sendMessage(DND_CANCEL, {});
};
let dropListeners = 0;
const onItemDrop = (listener) => {
  const off = addListener(
    DROPPED_ITEM,
    (m) => listener({ item: m.item, from: m.from, position: m.position })
  );
  dropListeners += 1;
  if (dropListeners === 1) sendMessage(DROP_SUBSCRIPTION, { subscribed: true });
  let subscribed = true;
  return () => {
    if (!subscribed) return;
    subscribed = false;
    off();
    dropListeners -= 1;
    if (dropListeners > 0) return;
    try {
      sendMessage(DROP_SUBSCRIPTION, { subscribed: false });
    } catch {
    }
  };
};
const useDroppedItem = () => {
  const [dropped, setDropped] = useState(null);
  useEffect(() => onItemDrop(setDropped), []);
  return dropped;
};
export {
  cancelItemDrag,
  onItemDrop,
  startItemDrag,
  useDroppedItem
};
//# sourceMappingURL=dnd.js.map