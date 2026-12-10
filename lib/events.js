const { EventEmitter } = require("node:events");

/**
 * In-process event bus that feeds the Server-Sent Events stream.
 * Channels:
 *  - "market": something changed that every shopper may care about (new listing, bid, sale).
 *  - "user:<id>": a notification or message for one user.
 */
const bus = new EventEmitter();
bus.setMaxListeners(0);

/**
 * Tell every connected client that a listing changed.
 * @param {number} listingId
 * @param {string} kind - e.g. "bid", "sold", "new", "ended".
 */
function emitMarket(listingId, kind) {
    bus.emit("market", { type: "listing", listingId, kind });
}

/**
 * Push an event to one user.
 * @param {number} userId
 * @param {Object} payload
 */
function emitUser(userId, payload) {
    bus.emit(`user:${userId}`, payload);
}

module.exports = { bus, emitMarket, emitUser };
