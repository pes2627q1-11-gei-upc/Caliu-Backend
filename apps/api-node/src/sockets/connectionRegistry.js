// Registre en memòria dels sockets autenticats, indexats per l'id de l'usuari (#262). Un usuari pot tenir
// diverses connexions obertes (p. ex. mòbil i web). La difusió als membres d'una sala (#263) el consultarà.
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

  // Còpia: qui la recorre pot tancar sockets sense alterar el registre mentre itera.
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
