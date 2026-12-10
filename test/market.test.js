const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../lib/db");
const { MockFormbar } = require("./fake-formbar");
const { Market } = require("../lib/market");

// The mock applies Formbar RC's 10% transfer tax to every digipog credit, like the real server.
const afterFormbarTax = (n) => (Math.floor(n * 0.9) > 1 ? Math.floor(n * 0.9) : 1);
const TAX_USER = 90;

/**
 * Fresh in-memory market with demo data.
 * @returns {Promise<{market: Market, formbar: MockFormbar, users: Object}>}
 */
async function setup() {
    const db = openDatabase(":memory:");
    const formbar = new MockFormbar(db);
    await formbar.init();
    const market = new Market({ db, formbar, taxPercent: 10, taxUserId: TAX_USER });
    const users = {};
    for (const u of formbar.listDemoUsers()) {
        market.rememberUser(u.id, u.displayName);
        users[u.id] = { id: u.id, displayName: u.displayName, auth: `demo-${u.id}` };
    }
    return { market, formbar, users };
}

/** Wait for queued deliveries to finish. */
async function flush(market) {
    await new Promise((r) => setImmediate(r));
    await market.processPayouts();
}

const pogs = (formbar, id) => formbar.db.prepare("SELECT digipogs FROM mock_users WHERE id = ?").get(id).digipogs;
const qty = (formbar, userId, itemId) => formbar.db.prepare("SELECT quantity FROM mock_inventory WHERE user_id = ? AND item_id = ?").get(userId, itemId)?.quantity ?? 0;

test("buy it now: item via escrow, 90% to seller, 10% sales tax to user 90", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 450, pin: "1234" });
    assert.equal(qty(formbar, 2, 4), 0);
    assert.equal(qty(formbar, 1, 4), 1, "item held in escrow");

    await market.buyNow(users[4], listing.id, "1234");
    await flush(market);
    assert.equal(qty(formbar, 4, 4), 1);
    assert.equal(pogs(formbar, 4), 2400 - 450, "buyer pays exactly the price");
    assert.equal(pogs(formbar, 2), 1500 + afterFormbarTax(405), "seller gets 405 minus Formbar's own tax");
    assert.equal(pogs(formbar, TAX_USER), afterFormbarTax(45), "tax account gets 45 minus Formbar's own tax");
    assert.equal(pogs(formbar, 1), 0, "escrow never holds digipogs");
    assert.equal(market.db.prepare("SELECT amount, status FROM taxes").get().amount, 45);
    await assert.rejects(market.buyNow(users[5], listing.id, "1234"), /ended/);
});

test("not enough digipogs is refused before anything moves", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 1000, pin: "1234" });
    await assert.rejects(market.buyNow(users[5], listing.id, "1234"), /only have 600/);
    assert.equal(pogs(formbar, 5), 600);
    assert.equal(market.detail(listing.id).status, "active");
});

test("wrong PIN leaves everything untouched", async () => {
    const { market, formbar, users } = await setup();
    await assert.rejects(market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 10, pin: "9999" }), /PIN/);
    assert.equal(qty(formbar, 2, 4), 1);
    assert.equal(market.browse({}).total, 0);
});

test("new listings do not accept uploaded photos", async () => {
    const { market, users } = await setup();
    const listing = await market.createListing(users[2], {
        type: "sale",
        itemId: 4,
        quantity: 1,
        price: 10,
        photos: ["/uploads/0123456789abcdef0123456789abcdef.jpg"],
        pin: "1234",
    });
    assert.deepEqual(listing.photos, []);
});

test("discounts active sale listings from the regular price", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 450, pin: "1234" });
    const firstDiscount = await market.setDiscount(users[2], listing.id, 10);
    assert.equal(firstDiscount.originalPrice, 450);
    assert.equal(firstDiscount.price, 405);
    assert.equal(firstDiscount.discountPercent, 10);

    const changedDiscount = await market.setDiscount(users[2], listing.id, 20);
    assert.equal(changedDiscount.price, 360, "changing a discount recalculates from the regular price");
    await market.buyNow(users[4], listing.id, "1234");
    assert.equal(pogs(formbar, 4), 2400 - 360, "the buyer pays the discounted price");
    assert.equal(market.db.prepare("SELECT amount FROM taxes WHERE listing_id = ?").get(listing.id).amount, 36);
    await assert.rejects(market.setDiscount(users[2], listing.id, 0), /listing has ended/);
});

test("only the seller can discount active fixed-price listings", async () => {
    const { market, users } = await setup();
    const sale = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 10, pin: "1234" });
    await assert.rejects(market.setDiscount(users[4], sale.id, 10), /Only the seller/);
    await assert.rejects(market.setDiscount(users[2], sale.id, 100), /Discount must be a whole number/);

    const auction = await market.createListing(users[3], { type: "auction", itemId: 2, quantity: 1, startPrice: 10, durationMinutes: 5, pin: "1234" });
    await assert.rejects(market.setDiscount(users[3], auction.id, 10), /fixed-price listings/);
});

test("auction: bids cost nothing until the winner pays", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[3], { type: "auction", itemId: 2, quantity: 1, startPrice: 100, minIncrement: 10, durationMinutes: 5, pin: "1234" });
    await assert.rejects(market.placeBid(users[4], listing.id, 50, "1234"), /at least 100/);
    await assert.rejects(market.placeBid(users[5], listing.id, 700, "1234"), /only have 600/);
    await assert.rejects(market.placeBid(users[4], listing.id, 100, "0000"), /PIN/);
    await market.placeBid(users[4], listing.id, 100, "1234");
    await market.placeBid(users[6], listing.id, 200, "1234");
    assert.equal(pogs(formbar, 4), 2400, "outbid bidder was never charged");
    assert.equal(pogs(formbar, 6), 1200, "high bidder not charged yet");

    market.db.prepare("UPDATE listings SET ends_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), listing.id);
    await market.closeExpiredAuctions();
    assert.equal(market.detail(listing.id).status, "awaiting_payment");
    await assert.rejects(market.pay(users[4], listing.id, "1234"), /Only the winner/);

    await market.pay(users[6], listing.id, "1234");
    await flush(market);
    assert.equal(market.detail(listing.id).status, "sold");
    assert.equal(qty(formbar, 6, 2), 2, "winner already had one golden pog");
    assert.equal(pogs(formbar, 6), 1000);
    assert.equal(pogs(formbar, 3), 900 + afterFormbarTax(180));
    assert.equal(pogs(formbar, TAX_USER), afterFormbarTax(20));
});

test("unpaid auction: seller can cancel after the deadline and gets the item back", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[3], { type: "auction", itemId: 5, quantity: 2, startPrice: 10, durationMinutes: 5, pin: "1234" });
    await market.placeBid(users[5], listing.id, 10, "1234");
    market.db.prepare("UPDATE listings SET ends_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), listing.id);
    await market.closeExpiredAuctions();
    await assert.rejects(market.cancelUnpaid(users[3], listing.id), /still has time/);
    market.db.prepare("UPDATE listings SET pay_by = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), listing.id);
    await market.cancelUnpaid(users[3], listing.id);
    await flush(market);
    assert.equal(qty(formbar, 3, 5), 6);
    assert.equal(market.feedbackSummary(5).unpaid, 1);
});

test("trade: item-only offer completes on accept and other offers get their items back", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[6], { type: "trade", itemId: 8, quantity: 1, tradeWants: "cat", pin: "1234" });
    await market.makeOffer(users[2], listing.id, { items: [{ itemId: 4, quantity: 1 }], pin: "1234" });
    await market.makeOffer(users[5], listing.id, { items: [{ itemId: 11, quantity: 2 }], pin: "1234" });
    assert.equal(qty(formbar, 5, 11), 6, "offered items held in escrow");
    const first = market.detail(listing.id, 6).offers.find((o) => o.buyer.id === 2);
    await market.respondToOffer(users[6], first.id, "accept");
    await flush(market);
    assert.equal(qty(formbar, 2, 8), 1, "buyer got the holo card");
    assert.equal(qty(formbar, 6, 4), 1, "seller got the pixel cat");
    assert.equal(qty(formbar, 5, 11), 8, "losing offer returned");
    assert.equal(pogs(formbar, TAX_USER), 0, "no digipogs, no tax");
    assert.equal(market.detail(listing.id).status, "traded");
});

test("trade with digipogs: accept waits for payment, then everything is delivered", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[6], { type: "trade", itemId: 8, quantity: 1, tradeWants: "cat + pogs", pin: "1234" });
    await market.makeOffer(users[2], listing.id, { items: [{ itemId: 4, quantity: 1 }], pogs: 100, pin: "1234" });
    const offer = market.detail(listing.id, 6).offers[0];
    await market.respondToOffer(users[6], offer.id, "accept");
    assert.equal(market.detail(listing.id).status, "awaiting_payment");
    await market.pay(users[2], listing.id, "1234");
    await flush(market);
    assert.equal(qty(formbar, 2, 8), 1);
    assert.equal(qty(formbar, 6, 4), 1);
    assert.equal(pogs(formbar, 2), 1400);
    assert.equal(pogs(formbar, 6), 1200 + afterFormbarTax(90));
    assert.equal(pogs(formbar, TAX_USER), afterFormbarTax(10));
});

test("best offer on a sale: accept, pay, done", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[2], { type: "sale", itemId: 1, quantity: 2, price: 300, acceptOffers: true, pin: "1234" });
    await market.makeOffer(users[4], listing.id, { pogs: 200, pin: "1234" });
    await market.makeOffer(users[5], listing.id, { pogs: 150, pin: "1234" });
    assert.equal(pogs(formbar, 4), 2400, "offers are not charged");
    const offer = market.detail(listing.id, 2).offers.find((o) => o.buyer.id === 4);
    await market.respondToOffer(users[2], offer.id, "accept");
    assert.equal(market.detail(listing.id, 5).offers[0].status, "declined");
    await market.pay(users[4], listing.id, "1234");
    await flush(market);
    assert.equal(qty(formbar, 4, 1), 4);
    assert.equal(pogs(formbar, 4), 2200);
});

test("cancel returns the item and offered items", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[6], { type: "trade", itemId: 7, quantity: 2, tradeWants: "anything", pin: "1234" });
    await market.makeOffer(users[4], listing.id, { items: [{ itemId: 6, quantity: 1 }], pin: "1234" });
    assert.equal(qty(formbar, 4, 6), 1);
    await market.cancelListing(users[6], listing.id);
    await flush(market);
    assert.equal(qty(formbar, 6, 7), 3);
    assert.equal(qty(formbar, 4, 6), 2);
});

test("two buyers at once: only one gets charged", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 100, pin: "1234" });
    const results = await Promise.allSettled([market.buyNow(users[4], listing.id, "1234"), market.buyNow(users[5], listing.id, "1234")]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    await flush(market);
    assert.equal(pogs(formbar, 4) + pogs(formbar, 5), 2400 + 600 - 100);
});
