import "./chunk-VHAA22YE.js";
class PeerRoomError extends Error {
  constructor(code, reason, message) {
    super(message ?? (reason ? `${code}: ${reason}` : code));
    this.name = "PeerRoomError";
    this.code = code;
    this.reason = reason;
  }
}
export {
  PeerRoomError
};
//# sourceMappingURL=peerTypes.js.map