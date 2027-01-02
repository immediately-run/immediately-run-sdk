import "./chunk-VHAA22YE.js";
import { APP_ROOT } from "./_workspace/platform-constants.js";
import { throwOnRefusal } from "./protocolRefusal.js";
import { useEffect, useState } from "react";
import { protocolRequest, sendMessage, addListener } from "./sandboxUtils.js";
import { createPushChannel } from "./pushChannel.js";
import { getHostRuntime } from "./hostRuntime.js";
import { mountMatches } from "./mountMatch.js";
import {
  listSpaces,
  listAllSpaces,
  describeEntries,
  getSpaceMembers,
  inviteToSpace,
  unshareSpace,
  setSpaceRole,
  lookupUser,
  listGrants,
  revokeGrant,
  listPendingInvites,
  revokeInvite,
  listMyInvites,
  acceptInvite,
  declineInvite,
  deleteSpace,
  restoreSpace,
  leaveSpace,
  renameSpace,
  convertSpaceToShared
} from "./generated/spaces.js";
import {
  INVITATIONS,
  MOUNT_ADD,
  MOUNT_REMOVE,
  PROTOCOL_LOCALSTORE,
  PROTOCOL_SETTINGS,
  PROTOCOL_SPACES,
  REQUEST_INVITATIONS,
  REQUEST_MOUNTS,
  REQUEST_SESSION_MOUNTS,
  SESSION_MOUNTS
} from "./generated/protocol.js";
import { SCHEMES } from "./protocolSchemes.js";
import { invoke } from "./catalog.js";
const getAppMountPath = () => getHostRuntime()?.appMountPath ?? APP_ROOT;
const mountKey = (m) => m.id ?? m.path;
const MOUNT_REMOVE_REASONS = /* @__PURE__ */ new Set([
  "revoked",
  "unshared",
  "signed-out",
  "unmounted",
  "deleted"
]);
const asMountRemoveReason = (value) => typeof value === "string" && MOUNT_REMOVE_REASONS.has(value) ? value : "revoked";
const injectedMountService = () => {
  try {
    const svc = module?.evaluation?.module?.bundler?.mounts;
    return svc && typeof svc.getMounts === "function" ? svc : null;
  } catch {
    return null;
  }
};
let transportSvc = null;
const transportMountService = () => {
  if (transportSvc) return transportSvc;
  let mounts = [];
  const listeners = /* @__PURE__ */ new Set();
  const fire = (removed) => {
    for (const l of [...listeners]) l(mounts, removed);
  };
  addListener(MOUNT_ADD, (msg) => {
    const mount2 = msg.mount;
    if (!mount2) return;
    const key = mountKey(mount2);
    mounts = [...mounts.filter((m) => mountKey(m) !== key), mount2];
    fire([]);
  });
  addListener(MOUNT_REMOVE, (msg) => {
    const key = msg.id ?? msg.path;
    if (key == null) return;
    const reason = asMountRemoveReason(msg.reason);
    const removed = mounts.filter((m) => mountKey(m) === key).map((m) => ({ ...m, reason }));
    if (removed.length === 0) return;
    mounts = mounts.filter((m) => mountKey(m) !== key);
    fire(removed);
  });
  try {
    sendMessage(REQUEST_MOUNTS);
  } catch {
  }
  transportSvc = {
    getMounts: () => mounts,
    onChange: (listener) => {
      listeners.add(listener);
      listener(mounts, []);
      return { dispose: () => listeners.delete(listener) };
    }
  };
  return transportSvc;
};
const mountService = () => injectedMountService() ?? transportMountService();
const matches = (mount2, query) => mountMatches(mount2, query);
const getMounts = () => mountService().getMounts();
const findMount = (query) => getMounts().find((m) => matches(m, query));
const onMountsChange = (listener) => {
  const disposable = mountService().onChange(listener);
  return () => disposable.dispose();
};
const waitForMount = (query, timeoutMs) => awaitMatchingMount(onMountsChange, query, timeoutMs);
const awaitMatchingMount = (subscribe, query, timeoutMs) => new Promise((resolve, reject) => {
  let unsubscribe;
  let settled = false;
  let timer;
  const stop = () => {
    settled = true;
    if (timer !== void 0) clearTimeout(timer);
    void Promise.resolve().then(() => unsubscribe?.());
  };
  unsubscribe = subscribe((mounts) => {
    if (settled) return;
    const found = mounts.find((m) => matches(m, query));
    if (found) {
      stop();
      resolve(found);
    }
  });
  if (!settled && timeoutMs !== void 0) {
    timer = setTimeout(() => {
      if (settled) return;
      stop();
      const err = new Error(
        `waitForMount timed out after ${timeoutMs}ms waiting for ${JSON.stringify(query)}`
      );
      err.code = "timeout";
      reject(err);
    }, timeoutMs);
  }
});
const useMounts = () => {
  const [mounts, setMounts] = useState(getMounts);
  useEffect(() => onMountsChange(setMounts), []);
  return mounts;
};
const sessionMountsChannel = createPushChannel({
  pushType: SESSION_MOUNTS,
  requestType: REQUEST_SESSION_MOUNTS,
  initial: [],
  parse: (msg) => Array.isArray(msg.mounts) ? msg.mounts : void 0
});
const getSessionMounts = () => sessionMountsChannel.get();
const onSessionMountsChange = (listener) => sessionMountsChannel.onChange(listener);
const useSessionMounts = () => sessionMountsChannel.use();
const request = async (method, query = {}) => {
  const res = await protocolRequest(SCHEMES[PROTOCOL_SPACES], method, [query]);
  throwOnRefusal(res, "space request failed");
  return res.data;
};
const requestMountInternal = async (method, query) => {
  const mount2 = await request(method, query);
  return waitForMount({ id: mount2.id ?? mount2.path });
};
const mount = (mountId) => requestMountInternal("mount", { mount: mountId });
const mountSpace = (query) => mount(`space:${query.spaceId}`);
const requestMount = () => requestMountInternal("request", {});
const requestSpace = requestMount;
const makeContentRef = (ref, opts) => ({
  $cap: "file",
  mountId: ref.mountId,
  relPath: ref.relPath,
  mode: opts.mode
});
const resolveContentRef = async (ref) => {
  const path = await request("resolveRef", { ref });
  return { path };
};
const resolveContentRefs = async (refs) => {
  const paths = await request("resolveRefs", { refs });
  return { paths };
};
const settingsRequest = async (method, query = {}) => {
  const res = await protocolRequest(SCHEMES[PROTOCOL_SETTINGS], method, [query]);
  throwOnRefusal(res, "settings request failed");
  return res.data;
};
const openSettings = async () => {
  const mount2 = await settingsRequest("open");
  return waitForMount({ id: mount2.id ?? mount2.path }, SETTINGS_MOUNT_TIMEOUT_MS);
};
const SETTINGS_MOUNT_TIMEOUT_MS = 15e3;
const importSettingsFromParent = async () => {
  try {
    const data = await settingsRequest("importFromParent");
    return { ok: true, copied: data.copied };
  } catch (e) {
    return { ok: false, code: e.code ?? "unknown" };
  }
};
const openSettingsOf = async (appKey) => {
  const mount2 = await settingsRequest("openOf", { appKey });
  return waitForMount({ id: mount2.id ?? mount2.path });
};
const listSettingsApps = () => settingsRequest("list");
const localStoreRequest = async (method, query = {}) => {
  const res = await protocolRequest(SCHEMES[PROTOCOL_LOCALSTORE], method, [query]);
  throwOnRefusal(res, "localstore request failed");
  return res.data;
};
const openLocalStore = async () => {
  const mount2 = await localStoreRequest("open");
  return waitForMount({ id: mount2.id ?? mount2.path }, LOCALSTORE_MOUNT_TIMEOUT_MS);
};
const LOCALSTORE_MOUNT_TIMEOUT_MS = 15e3;
const createSpace = (opts = {}) => requestMountInternal("create", opts);
const unmountSpace = async (query) => {
  await request("unmount", query);
};
const invitesChannel = createPushChannel({
  pushType: INVITATIONS,
  requestType: REQUEST_INVITATIONS,
  initial: [],
  parse: (msg) => Array.isArray(msg.invites) ? msg.invites : void 0
});
const getInvites = () => invitesChannel.get();
const onInvitesChange = (listener) => invitesChannel.onChange(listener);
const useInvites = () => invitesChannel.use();
const publishSpaceKey = async (spaceId) => {
  const r = await invoke("spaces:publishSpaceKey", { spaceId });
  return { kid: r.kid, created: r.created };
};
const listSpaceKeys = async (spaceId, uid) => {
  const params = { spaceId };
  if (uid !== void 0) params.uid = uid;
  const rows = await invoke("spaces:listSpaceKeys", params);
  return rows.map((row) => {
    const pub = row.pub;
    return {
      uid: row.uid,
      kid: row.kid,
      pub: { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y },
      alg: row.alg,
      addedAt: row.addedAt
    };
  });
};
export {
  acceptInvite,
  awaitMatchingMount,
  convertSpaceToShared,
  createSpace,
  declineInvite,
  deleteSpace,
  describeEntries,
  findMount,
  getAppMountPath,
  getInvites,
  getMounts,
  getSessionMounts,
  getSpaceMembers,
  importSettingsFromParent,
  inviteToSpace,
  leaveSpace,
  listAllSpaces,
  listGrants,
  listMyInvites,
  listPendingInvites,
  listSettingsApps,
  listSpaceKeys,
  listSpaces,
  lookupUser,
  makeContentRef,
  mount,
  mountSpace,
  onInvitesChange,
  onMountsChange,
  onSessionMountsChange,
  openLocalStore,
  openSettings,
  openSettingsOf,
  publishSpaceKey,
  renameSpace,
  requestMount,
  requestSpace,
  resolveContentRef,
  resolveContentRefs,
  restoreSpace,
  revokeGrant,
  revokeInvite,
  setSpaceRole,
  unmountSpace,
  unshareSpace,
  useInvites,
  useMounts,
  useSessionMounts,
  waitForMount
};
//# sourceMappingURL=mounts.js.map