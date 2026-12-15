// In-memory registry of authenticated sockets, indexed by user id (#262). A user can have
// several open connections (e.g. phone and web). Broadcasting to a room's members (#263) will query it.
export class ConnectionRegistry {
  #byUser = new Map();

  add(userId, ws) {
    const sockets = this.#byUser.get(userId) ?? new Set();
    sockets.add(ws);
    this.#byUser.set(userId, sockets);
  }

  remove(userId, ws) {
    const sockets = this.#byUser.get(userId);
    if (!sockets) return;
    sockets.delete(ws);
    if (sockets.size === 0) this.#byUser.delete(userId);
  }

  // Copy: whoever iterates it can close sockets without altering the registry while iterating.
  getSockets(userId) {
    return [...(this.#byUser.get(userId) ?? [])];
  }

  isConnected(userId) {
    return this.#byUser.has(userId);
  }

  get userCount() {
    return this.#byUser.size;
  }
}
