const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { now } = require("./db");

/**
 * Picture uploads for listing photos and profile pictures.
 *
 * The browser shrinks each picture before sending it as a base64 data URL. The server only keeps
 * real JPEG, PNG or WebP files (checked by their first bytes, not just the name), stores them in
 * the uploads folder under random names, and remembers who uploaded each one so nobody can attach
 * someone else's picture. Pictures that are never attached to a listing or profile are deleted
 * after a day.
 */

const MAX_BYTES = 3 * 1024 * 1024;
const UNUSED_LIFETIME_MS = 24 * 60 * 60 * 1000;
const URL_PATTERN = /^\/uploads\/([a-f0-9]{32})\.(jpg|png|webp)$/;

const SIGNATURES = [
    { ext: "jpg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    { ext: "png", test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
    { ext: "webp", test: (b) => b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP" },
];

class UploadError extends Error {
    /**
     * @param {string} message
     * @param {number} [status]
     */
    constructor(message, status = 400) {
        super(message);
        this.name = "UploadError";
        this.status = status;
    }
}

class Uploads {
    /**
     * @param {Object} opts
     * @param {import("node:sqlite").DatabaseSync} opts.db
     * @param {string} opts.dir - Folder to keep the files in.
     */
    constructor({ db, dir }) {
        this.db = db;
        this.dir = path.resolve(dir);
        fs.mkdirSync(this.dir, { recursive: true });
        db.exec(`CREATE TABLE IF NOT EXISTS uploads (
            file TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL,
            used INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )`);
        /** @type {Map<number, number[]>} Recent upload times per user, for a simple rate limit. */
        this.recent = new Map();
    }

    /**
     * Save a picture sent as a data URL.
     * @param {number} userId
     * @param {string} dataUrl - data:image/jpeg|png|webp;base64,...
     * @returns {string} The picture's URL, e.g. /uploads/abc....jpg
     */
    save(userId, dataUrl) {
        const times = (this.recent.get(userId) || []).filter((t) => t > Date.now() - 60 * 60 * 1000);
        if (times.length >= 60) throw new UploadError("Too many pictures uploaded. Try again later.", 429);

        const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ""));
        if (!match) throw new UploadError("That isn't a JPEG, PNG or WebP picture.");
        const bytes = Buffer.from(match[2], "base64");
        if (bytes.length === 0) throw new UploadError("That picture is empty.");
        if (bytes.length > MAX_BYTES) throw new UploadError("That picture is too big (3 MB at most).");
        const kind = SIGNATURES.find((s) => s.test(bytes));
        if (!kind) throw new UploadError("That isn't a JPEG, PNG or WebP picture.");

        const file = `${crypto.randomBytes(16).toString("hex")}.${kind.ext}`;
        fs.writeFileSync(path.join(this.dir, file), bytes);
        this.db.prepare("INSERT INTO uploads (file, user_id, used, created_at) VALUES (?, ?, 0, ?)").run(file, userId, now());
        times.push(Date.now());
        this.recent.set(userId, times);
        return `/uploads/${file}`;
    }

    /**
     * Check pictures belong to this user. Throws if any does not.
     * @param {number} userId
     * @param {string[]} urls
     */
    check(userId, urls) {
        for (const url of urls) {
            const match = URL_PATTERN.exec(String(url));
            const row = match && this.db.prepare("SELECT user_id FROM uploads WHERE file = ?").get(`${match[1]}.${match[2]}`);
            if (!row || row.user_id !== userId) throw new UploadError("One of those pictures couldn't be found. Try adding it again.");
        }
    }

    /**
     * Mark pictures as in use so the clean-up never deletes them.
     * @param {string[]} urls - Already checked with check().
     */
    markUsed(urls) {
        for (const url of urls) {
            const [, id, ext] = URL_PATTERN.exec(url);
            this.db.prepare("UPDATE uploads SET used = 1 WHERE file = ?").run(`${id}.${ext}`);
        }
    }

    /** Delete pictures that were uploaded but never used. Called on a timer. */
    cleanUp() {
        const cutoff = new Date(Date.now() - UNUSED_LIFETIME_MS).toISOString();
        const stale = this.db.prepare("SELECT file FROM uploads WHERE used = 0 AND created_at < ?").all(cutoff);
        for (const { file } of stale) {
            try {
                fs.unlinkSync(path.join(this.dir, file));
            } catch {
                // Already gone.
            }
            this.db.prepare("DELETE FROM uploads WHERE file = ?").run(file);
        }
    }
}

module.exports = { Uploads, UploadError, URL_PATTERN };
