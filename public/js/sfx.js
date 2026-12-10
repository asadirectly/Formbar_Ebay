// Wii-style sound effects. Files live in /sounds (copied from the project's sound pack).

const SOUNDS = {
    start: { src: "/sounds/WII-START.wav", volume: 0.7 },
    welcome: { src: "/sounds/Welcome.wav", volume: 0.6 },
    hover: { src: "/sounds/Reverberate_Sound.wav", volume: 0.3 },
    click: { src: "/sounds/Click.wav", volume: 0.6 },
    click2: { src: "/sounds/Click2.wav", volume: 0.6 },
    select: { src: "/sounds/BOARD_SELECT.wav", volume: 0.55 },
    open: { src: "/sounds/Open.wav", volume: 0.55 },
    close: { src: "/sounds/Close.wav", volume: 0.55 },
    error: { src: "/sounds/Error.wav", volume: 0.45 },
    errorPopup: { src: "/sounds/Error_With_Message_Popup.wav", volume: 0.45 },
    notify: { src: "/sounds/Notification.wav", volume: 0.4 },
    success: { src: "/sounds/COPY-FINISH.wav", volume: 0.65 },
    page: { src: "/sounds/Page_Flip2.wav", volume: 0.55 },
    pageShort: { src: "/sounds/Page_flip_short.wav", volume: 0.55 },
    reverb: { src: "/sounds/Reverberate_Sound.wav", volume: 0.5 },
    homeOpen: { src: "/sounds/home/Sample_0000.wav", volume: 0.5 },
    homeClose: { src: "/sounds/home/Sample_0002.wav", volume: 0.5 },
    keyBack: { src: "/sounds/keyboard/Sample_0012.wav", volume: 0.5 },
    keyOk: { src: "/sounds/keyboard/Sample_0020.wav", volume: 0.5 },
};

const keyboardSample = (n) => `/sounds/keyboard/Sample_${n}.wav`;

// The real keyboard clicks; a random one plays for each key press.
const KEY_SOUNDS = ["0000", "0005", "0007", "0008"].map((n) => ({ src: keyboardSample(n), volume: 0.45 }));

// Two-tone telephone keypad beeps, used only while typing a password; picked at random.
const PHONE_SOUNDS = ["0017", "0018"].map(keyboardSample);

// Every sound is scaled by this, so the whole set stays quiet and balanced.
const MASTER_VOLUME = 0.2;

// Background shopping music: loops quietly under the sound effects once audio is allowed.
const MUSIC_SRC = "/music/shopping.mp3";
const MUSIC_VOLUME = 0.15;
const MUSIC_DELAY_MS = 1500; // let the start jingle play first
/** @type {HTMLAudioElement|null} */
let music = null;

const cache = new Map();
let muted = localStorage.getItem("fbay.muted") === "1";
let unlocked = false;
let lastHover = 0;

/**
 * Pick a random entry from a list.
 * @template T
 * @param {T[]} list
 * @returns {T}
 */
const pickRandom = (list) => list[Math.floor(Math.random() * list.length)];

/**
 * Get (and cache) the base audio element for a file.
 * @param {string} src
 * @returns {HTMLAudioElement}
 */
function base(src) {
    if (!cache.has(src)) {
        const a = new Audio(src);
        a.preload = "auto";
        cache.set(src, a);
    }
    return cache.get(src);
}

/**
 * Play a sound by name. Overlapping plays use clones so rapid clicks all sound.
 * @param {keyof SOUNDS} name
 * @param {{volume?: number}} [opts]
 */
export function play(name, opts = {}) {
    const def = SOUNDS[name];
    if (!def || muted || !unlocked) return;
    playSrc(def.src, opts.volume ?? def.volume);
}

/**
 * @param {string} src
 * @param {number} volume
 */
function playSrc(src, volume) {
    const node = base(src).cloneNode();
    node.volume = Math.max(0, Math.min(1, volume * MASTER_VOLUME));
    node.play().catch(() => {});
}

/** Key click for typing and the PIN pad. */
export function key() {
    if (muted || !unlocked) return;
    const sound = pickRandom(KEY_SOUNDS);
    playSrc(sound.src, sound.volume);
}

/** Telephone keypad beep, for password fields. */
export function phoneKey() {
    if (muted || !unlocked) return;
    playSrc(pickRandom(PHONE_SOUNDS), 0.45);
}

/** Hover blip, throttled so sweeping across a list is not a buzz. */
export function hover() {
    const t = performance.now();
    if (t - lastHover < 70) return;
    lastHover = t;
    play("hover");
}

/** Browsers only allow audio after a user gesture; the splash screen click calls this. */
export function unlock() {
    if (unlocked) return;
    unlocked = true;
    for (const def of Object.values(SOUNDS)) base(def.src);
    for (const src of [...KEY_SOUNDS.map((k) => k.src), ...PHONE_SOUNDS]) base(src);
    setTimeout(startMusic, MUSIC_DELAY_MS);
}

/** Start (or resume) the looping shopping music, unless sound is off. */
function startMusic() {
    if (muted || !unlocked || document.hidden) return;
    if (!music) {
        music = new Audio(MUSIC_SRC);
        music.loop = true;
        music.preload = "auto";
        music.volume = MUSIC_VOLUME;
    }
    music.play().catch(() => {});
}

/** Pause the music (it resumes from the same spot). */
function stopMusic() {
    music?.pause();
}

// Pause the music while the tab is hidden, and pick it back up when the shopper returns.
document.addEventListener("visibilitychange", () => (document.hidden ? stopMusic() : startMusic()));

export function isMuted() {
    return muted;
}

/**
 * @param {boolean} value
 */
export function setMuted(value) {
    muted = value;
    localStorage.setItem("fbay.muted", value ? "1" : "0");
    if (muted) stopMusic();
    else startMusic();
}

/**
 * Wire up hover/click/typing sounds for the whole page with event delegation.
 * Elements can pick a click sound with data-sfx="select" (or "none").
 */
export function attachGlobalSounds() {
    let lastHoverTarget = null;
    document.addEventListener("mouseover", (e) => {
        const el = e.target.closest("button, a, .card.hoverable, [data-hover]");
        if (el && el !== lastHoverTarget && !el.disabled) hover();
        lastHoverTarget = el;
    });
    document.addEventListener(
        "click",
        (e) => {
            const el = e.target.closest("button, a, [data-sfx]");
            if (!el || el.disabled) return;
            const sfx = el.dataset.sfx || (el.classList.contains("hoverable") ? "select" : "click");
            if (sfx !== "none") play(sfx);
        },
        true
    );
    document.addEventListener("keydown", (e) => {
        const t = e.target;
        if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement)) return;
        if (e.key === "Backspace") play("keyBack");
        else if (e.key === "Enter") play("keyOk");
        else if (e.key.length === 1) (t.type === "password" ? phoneKey : key)();
    });
}
