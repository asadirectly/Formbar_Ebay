const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openDatabase } = require("../lib/db");
const { Uploads } = require("../lib/uploads");

// A 1x1 transparent PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/** Fresh upload store in a temporary folder. */
function setup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fbay-uploads-"));
    return { uploads: new Uploads({ db: openDatabase(":memory:"), dir }), dir };
}

test("saves a real picture and serves it under /uploads", () => {
    const { uploads, dir } = setup();
    const url = uploads.save(1, `data:image/png;base64,${PNG}`);
    assert.match(url, /^\/uploads\/[a-f0-9]{32}\.png$/);
    assert.ok(fs.existsSync(path.join(dir, path.basename(url))));
});

test("refuses things that are not pictures, even if they claim to be", () => {
    const { uploads } = setup();
    const fake = Buffer.from("<script>alert(1)</script>").toString("base64");
    assert.throws(() => uploads.save(1, `data:image/png;base64,${fake}`), /JPEG, PNG or WebP/);
    assert.throws(() => uploads.save(1, `data:image/svg+xml;base64,${PNG}`), /JPEG, PNG or WebP/);
    assert.throws(() => uploads.save(1, "not a data url"), /JPEG, PNG or WebP/);
});

test("refuses pictures over 3 MB", () => {
    const { uploads } = setup();
    const big = Buffer.concat([Buffer.from(PNG, "base64"), Buffer.alloc(3 * 1024 * 1024)]).toString("base64");
    assert.throws(() => uploads.save(1, `data:image/png;base64,${big}`), /too big/);
});

test("only the uploader can use a picture", () => {
    const { uploads } = setup();
    const url = uploads.save(1, `data:image/png;base64,${PNG}`);
    assert.doesNotThrow(() => uploads.check(1, [url]));
    assert.throws(() => uploads.check(2, [url]), /couldn't be found/);
    assert.throws(() => uploads.check(1, ["/uploads/../../.env"]), /couldn't be found/);
});

test("unused pictures are cleaned up after a day, used ones are kept", () => {
    const { uploads, dir } = setup();
    const unused = uploads.save(1, `data:image/png;base64,${PNG}`);
    const used = uploads.save(1, `data:image/png;base64,${PNG}`);
    uploads.markUsed([used]);
    uploads.db.prepare("UPDATE uploads SET created_at = ?").run(new Date(Date.now() - 2 * 86400000).toISOString());
    uploads.cleanUp();
    assert.ok(!fs.existsSync(path.join(dir, path.basename(unused))));
    assert.ok(fs.existsSync(path.join(dir, path.basename(used))));
});
