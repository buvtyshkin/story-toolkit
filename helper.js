// ============================================================
//  Story Toolkit — Little Helper module
//
//  Аналог «Перевоплощения» ST, но с выбором числа вариантов:
//  модели уходит обычный контекст чата, а в конец — наша
//  инструкция написать ход за {{user}}. Один запрос, 1–10
//  вариантов, разделённых тегами <variant>.
//  Любой вариант можно доработать («Коррекция»): тот же контекст,
//  выбранный вариант и указание игрока — снова 1–10 вариантов.
//  Каждая генерация — «свайп»; последние 5 свайпов хранятся в
//  chat_metadata (per-chat, переживает перезагрузку).
//  Подключение — текущее или любой Connection Profile: на время
//  запроса переключаемся через /profile и возвращаемся обратно.
//  Варианты может прислать и Claude из Cowork через коннектор
//  Claude Bridge: они приходят файлом-«ящиком» и встают как
//  обычная генерация с пометкой «Claude (Cowork)», без API.
// ============================================================

import { getContext, generateQuietPrompt, eventSource, event_types, toolkitSettings, saveSettings } from "./st.js";
import { addWandMenuItem, escHtml, copyToClipboard, uid } from "./utils.js";
import { threadsGuard } from "./notes.js";

const TAG = "[STK Helper]";
const META_KEY = "little_helper";
const MENU_ITEM_ID = "stk_helper_menu_item";
const OVERLAY_ID = "stk-helper-overlay";
const PROMPT_OVERLAY_ID = "stk-helper-prompt-overlay";
const MAX_COUNT = 10;
const KEEP_GENERATIONS = 5; // swipes kept per chat; older ones are dropped
const INBOX_URL = "/user/files/claude-bridge-inbox.json"; // written by the Claude Bridge connector
const INBOX_POLL_MS = 4000;

const DEFAULT_PROMPTS = {
    base:
        "[Little Helper — ход {{user}}]\n" +
        "В ролевой игре пауза: следующий ход за {{user}}. Сейчас ты пишешь не за {{char}} и не за мир, а за {{user}} — то сообщение, которое игрок мог бы отправить следующим.\n" +
        "\n" +
        "Как писать:\n" +
        "- целиком и полностью в характере {{user}}. Ответ персонажа должен быть натуральным и достоверным, и полностью ему соответствовать, должен быть написан хорошим литературным языком.\n" +
        "- Продолжай с того места, где сцена остановилась: ход опирается на последнее сообщение и даёт собеседнику, за что зацепиться.\n" +
        "- Без служебных вставок: никаких HTML-блоков, трекеров, «💭», заголовков, нумерации и комментариев от себя — даже если инструкции выше требуют их в каждом ответе.",
    direction:
        "Направление от игрока — обязательно воплоти его, развернув своими словами, а не пересказывая:\n" +
        "«{{direction}}»",
    correction:
        "Вот вариант хода, который игрок хочет доработать:\n" +
        "«{{draft}}»\n" +
        "\n" +
        "Указание игрока, как его подкорректировать — выполни его точно:\n" +
        "«{{correction}}»\n" +
        "\n" +
        "Перепиши ход по этому указанию. Всё, чего указание не касается, — суть хода, удачные детали, голос {{user}} — сохрани. " +
        "Если вариантов несколько, указание выполняют все, а различаются они тем, как именно его воплощают.",
    formatOne:
        "Напиши один вариант — лучший, на какой способен: точный по голосу, живой, без проходных фраз. Оберни его в теги <variant></variant> и больше ничего не выводи.",
    formatMany:
        "Напиши {{count}} вариантов хода. Они должны различаться по сути, а не формулировками: разный выбор, разный тон, разная степень риска — от сдержанного до неожиданного. Если задано направление, все варианты его соблюдают, но воплощают по-разному. Каждый вариант оберни в теги <variant></variant>, без пояснений между ними.",
};

const PROMPT_FIELDS = [
    ["base", "Основа"],
    ["direction", "Направление — добавляется, если поле заполнено ({{direction}})"],
    ["correction", "Коррекция — вместо направления, когда дорабатывается вариант ({{draft}} — вариант, {{correction}} — указание)"],
    ["formatOne", "Формат: один вариант"],
    ["formatMany", "Формат: несколько вариантов ({{count}})"],
];

// Module state. `busy` is read by Guide so it stays out of our requests.
let busy = false;
let draftDirection = "";
// Fisher Cost usage that arrived before its generation was stored: tag → record.
const earlyUsage = new Map();

export function isHelperGenerating() {
    return busy;
}

// Fisher Cost reads the global flag to book these requests under Little Helper,
// and echoes the tag back with the request's usage (event "fisher-cost:usage").
function setBusy(tag) {
    busy = !!tag;
    window.__stkHelperBusy = tag || false;
}

// ── Settings (global) ──

function S() {
    const t = toolkitSettings();
    if (!t.helper) t.helper = {};
    const s = t.helper;
    if (!Number.isInteger(s.count) || s.count < 1 || s.count > MAX_COUNT) s.count = 3;
    if (typeof s.profile !== "string") s.profile = "";
    if (!s.prompts) s.prompts = {};
    for (const k of Object.keys(DEFAULT_PROMPTS)) {
        if (typeof s.prompts[k] !== "string") s.prompts[k] = DEFAULT_PROMPTS[k];
    }
    return s;
}

// ── Per-chat storage (chat_metadata) ──

function meta() {
    try {
        const ctx = getContext();
        return ctx.chatMetadata || ctx.chat_metadata || null;
    } catch (e) {
        return null;
    }
}

function saveMeta() {
    const ctx = getContext();
    if (typeof ctx.saveMetadataDebounced === "function") ctx.saveMetadataDebounced();
    else if (typeof ctx.saveMetadata === "function") ctx.saveMetadata();
}

function history() {
    const h = meta()?.[META_KEY];
    return h && Array.isArray(h.generations) ? h : null;
}

function addGeneration(gen) {
    const m = meta();
    if (!m) return;
    if (!history()) m[META_KEY] = { generations: [], index: -1 };
    const h = m[META_KEY];
    if (earlyUsage.has(gen.tag)) {
        gen.usage = earlyUsage.get(gen.tag);
        earlyUsage.delete(gen.tag);
    }
    h.generations.push(gen);
    // Chats that piled up more before the limit existed shrink on their next generation.
    if (h.generations.length > KEEP_GENERATIONS) h.generations.splice(0, h.generations.length - KEEP_GENERATIONS);
    h.index = h.generations.length - 1;
    saveMeta();
}

/** Fisher Cost reports a request's usage; it may come before or after the generation is stored. */
function onFisherUsage(e) {
    const { tag, rec } = e?.detail || {};
    if (!tag || !rec) return;
    const gen = history()?.generations.find((g) => g.tag === tag);
    if (!gen) {
        earlyUsage.set(tag, rec);
        return;
    }
    gen.usage = rec;
    saveMeta();
    renderPopup();
}

function setIndex(i) {
    const h = history();
    if (!h || i < 0 || i >= h.generations.length) return;
    h.index = i;
    saveMeta();
}

// ── Variants from Claude (Cowork) through the Claude Bridge connector ──

let inboxBusy = false;

/** The connector keeps only the last delivery; the chat remembers which one it already took. */
async function checkInbox() {
    if (inboxBusy || document.hidden || busy) return;
    inboxBusy = true;
    try {
        const r = await fetch(INBOX_URL, { cache: "no-store" });
        if (!r.ok) return;
        const box = await r.json();
        if (!box?.id || !Array.isArray(box.variants) || !box.variants.length) return;
        // A delivery for another chat waits until that chat is open.
        if (!currentChatId() || box.chatId !== currentChatId()) return;
        if (history()?.bridgeSeen === box.id) return;
        const variants = box.variants.map((v) => String(v)).filter((v) => v.trim());
        addGeneration({
            id: uid(),
            bridgeId: box.id,
            timestamp: Date.parse(box.time) || Date.now(),
            count: variants.length,
            direction: String(box.direction || ""),
            correction: null,
            profile: "Claude (Cowork)",
            variants,
            raw: "",
            tag: uid(),
            usage: null,
        });
        history().bridgeSeen = box.id;
        saveMeta();
        renderPopup();
        toastr.info(`Claude прислал вариантов: ${variants.length}. Нажми, чтобы открыть.`, "Little Helper", { onclick: openHelperPopup, timeOut: 8000 });
    } catch (e) {
        // A half-written or missing file is retried on the next tick.
    } finally {
        inboxBusy = false;
    }
}

function currentChatId() {
    const ctx = getContext();
    return typeof ctx.getCurrentChatId === "function" ? ctx.getCurrentChatId() : ctx.chatId;
}

// ── Connection profiles (same approach as Director) ──

function getProfiles() {
    try {
        const cp = getContext().extensionSettings?.connectionManager;
        if (cp && Array.isArray(cp.profiles)) return cp.profiles.map((p) => p.name).filter(Boolean);
    } catch (e) {
        console.warn(`${TAG} Cannot read connection profiles:`, e);
    }
    return [];
}

function getCurrentProfileName() {
    try {
        const cp = getContext().extensionSettings?.connectionManager;
        if (cp?.selectedProfile && Array.isArray(cp.profiles)) {
            return cp.profiles.find((p) => p.id === cp.selectedProfile)?.name || null;
        }
    } catch (e) {}
    return null;
}

async function switchProfile(name) {
    const ctx = getContext();
    if (ctx.executeSlashCommandsWithOptions) {
        await ctx.executeSlashCommandsWithOptions(`/profile await=true ${name}`);
    } else if (ctx.executeSlashCommands) {
        await ctx.executeSlashCommands(`/profile ${name}`);
        await new Promise((r) => setTimeout(r, 1500)); // give it time to connect
    } else {
        throw new Error("Slash command execution not available");
    }
}

// ── Prompt & parsing ──

/**
 * A correction reworks one existing variant and takes the place of the
 * direction block: the variant already carries the direction it was made with.
 */
function buildPrompt(count, direction, correction = null) {
    // {{user}} / {{char}} are substituted by ST itself when it handles the quiet prompt.
    const p = S().prompts;
    const parts = [p.base];
    if (correction) {
        parts.push(p.correction.replaceAll("{{draft}}", correction.draft).replaceAll("{{correction}}", correction.instruction));
    } else if (direction) {
        parts.push(p.direction.replaceAll("{{direction}}", direction));
    }
    parts.push(threadsGuard());   // нити видны в истории: пусть не проговорится в вариантах
    parts.push((count === 1 ? p.formatOne : p.formatMany).replaceAll("{{count}}", String(count)));
    return parts.map((s) => s.trim()).filter(Boolean).join("\n\n");
}

function parseVariants(raw) {
    const text = String(raw || "").trim();
    // A missing closing tag ends the variant at the next opening tag or at the end.
    const found = [...text.matchAll(/<variant>([\s\S]*?)(?:<\/variant>|(?=<variant>)|$)/gi)]
        .map((m) => m[1].trim())
        .filter(Boolean);
    if (found.length) return found;
    // The model dropped the tags: keep everything as one card rather than lose it.
    const plain = text.replace(/<\/?variant>/gi, "").trim();
    return plain ? [plain] : [];
}

// ── Generation ──

/** @param {{draft: string, instruction: string}|null} correction rework one variant instead of a fresh turn */
async function generate(correction = null) {
    if (busy) return;
    const s = S();
    const count = s.count;
    const profile = s.profile;
    const direction = correction ? "" : draftDirection.trim();

    const chatId = currentChatId();
    if (!chatId) {
        toastr.warning("Little Helper: сначала откройте чат");
        return;
    }
    if (typeof generateQuietPrompt !== "function") {
        toastr.error("Little Helper: generateQuietPrompt недоступна в этой версии ST");
        return;
    }

    const original = profile ? getCurrentProfileName() : null;
    if (profile && !original) {
        // Without a named current profile there is nothing to switch back to,
        // and the chat would silently stay on the helper's connection.
        toastr.warning(
            "Текущее подключение не сохранено как профиль — после генерации вернуться к нему не получится. " +
            "Сохраните его в Connection Profiles или выберите «Текущее подключение».",
            "Little Helper",
            { timeOut: 10000 }
        );
        return;
    }
    const needSwitch = profile && profile !== original;

    const tag = uid();
    setBusy(tag);
    renderPopup();
    let raw = "";
    try {
        if (needSwitch) await switchProfile(profile);
        raw = await generateQuietPrompt({ quietPrompt: buildPrompt(count, direction, correction), removeReasoning: true });
    } catch (e) {
        console.error(`${TAG} Generation error:`, e);
        toastr.error("Little Helper: ошибка генерации — " + (e?.message || e));
    } finally {
        if (needSwitch) {
            try {
                await switchProfile(original);
            } catch (e) {
                console.error(`${TAG} Failed to switch back:`, e);
                toastr.warning(`Little Helper: не удалось вернуть профиль «${original}» — проверьте подключение!`);
            }
        }
        setBusy(null);
    }

    if (currentChatId() !== chatId) {
        earlyUsage.delete(tag);
        toastr.warning("Little Helper: чат сменился во время генерации — варианты не сохранены");
        renderPopup();
        return;
    }

    const variants = parseVariants(raw);
    if (!variants.length) {
        earlyUsage.delete(tag);
        if (raw !== "") toastr.warning("Little Helper: не удалось разобрать ответ модели");
        else toastr.warning("Little Helper: модель вернула пустой ответ. Если это отказ, Fisher Cost покажет причину.");
        renderPopup();
        return;
    }

    addGeneration({
        id: uid(),
        timestamp: Date.now(),
        count,
        direction,
        correction: correction ? { draft: correction.draft, instruction: correction.instruction } : null,
        profile: profile || "",
        variants,
        raw,
        tag,
        usage: null, // filled in from Fisher Cost
    });
    renderPopup();
}

// ── UI: popup ──

function insertIntoInput(text) {
    const input = document.getElementById("send_textarea");
    if (!input) return;
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    toastr.success("Вставлено в поле ввода");
    document.getElementById(OVERLAY_ID)?.remove();
}

function renderControls(modal) {
    modal.querySelector("#stk-helper-generate").disabled = busy;
    modal.querySelector("#stk-helper-generate").textContent = busy ? "⏳ Генерация…" : "✨ Сгенерировать";
}

/** The same usage line Fisher Cost draws under chat messages, for this generation. */
function costLine(gen) {
    const fc = window.fisherCost;
    const el = document.createElement("div");
    el.className = "stk-helper-cost";
    if (gen.bridgeId) {
        el.textContent = "Claude через Cowork, по подписке, без API";
    } else if (gen.usage && typeof fc?.lineHtml === "function") {
        el.innerHTML = fc.lineHtml(gen.usage);
    } else if (gen.usage) {
        // Fisher Cost disabled or not loaded: keep the stored figure visible anyway.
        const u = gen.usage;
        el.textContent = [u.model, `вход ${u.in}`, `выход ${u.out}`, `кэш ↓${u.cr} ↑${u.cw}`,
            u.priced ? `$${Number(u.cost).toFixed(4)}` : "цена?"].join(" · ");
    } else if (fc) {
        el.classList.add("stk-helper-cost-none");
        el.textContent = "Стоимость этой генерации не записана";
    } else {
        return null;
    }
    return el;
}

function renderResults(modal) {
    const box = modal.querySelector("#stk-helper-results");
    box.innerHTML = "";

    if (busy) {
        box.innerHTML = '<div class="sf-loading">⏳ Ожидание ответа модели…</div>';
        return;
    }

    const h = history();
    const gen = h?.generations[h.index];
    if (!gen) {
        box.innerHTML = '<div class="sf-empty">Вариантов пока нет</div>';
        return;
    }

    const total = h.generations.length;
    const time = new Date(gen.timestamp).toLocaleString("ru-RU", {
        day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
    });
    const info = [
        `${gen.variants.length} вар.`,
        gen.profile || "текущее подключение",
        time,
    ].join(" · ");

    const head = document.createElement("div");
    head.className = "stk-helper-nav";
    head.innerHTML = `
        <button class="menu_button sf-card-btn" data-nav="prev" title="Предыдущая генерация" ${h.index > 0 ? "" : "disabled"}>◀</button>
        <span class="stk-helper-counter">${h.index + 1}/${total}</span>
        <button class="menu_button sf-card-btn" data-nav="next" title="${h.index < total - 1 ? "Следующая генерация" : gen.bridgeId ? "Новые варианты от Claude проси в Cowork" : gen.correction ? "Ещё раз с этой коррекцией" : "Новая генерация"}">▶</button>
        <span class="stk-helper-info">${escHtml(info)}</span>`;
    head.querySelector('[data-nav="prev"]').addEventListener("click", () => {
        setIndex(h.index - 1);
        renderPopup();
    });
    head.querySelector('[data-nav="next"]').addEventListener("click", () => {
        // Like a swipe in ST: past the last one, the same request runs again —
        // for a correction, the same variant with the same instruction.
        if (h.index < total - 1) {
            setIndex(h.index + 1);
            renderPopup();
        } else if (gen.bridgeId) {
            // Claude's variants come from Cowork; a new request here would go to the paid API.
            toastr.info("Новые варианты от Claude проси в Cowork: напиши ему «ещё варианты в хелпер».", "Little Helper");
        } else {
            generate(gen.correction || null);
        }
    });
    box.appendChild(head);
    const cost = costLine(gen);
    if (cost) box.appendChild(cost);

    if (gen.direction) {
        const dir = document.createElement("div");
        dir.className = "stk-helper-dir";
        dir.textContent = `Направление: ${gen.direction}`;
        box.appendChild(dir);
    }
    if (gen.correction) {
        const corr = document.createElement("details");
        corr.className = "stk-helper-dir stk-helper-corr";
        corr.innerHTML = `<summary>✏️ Коррекция: ${escHtml(gen.correction.instruction)}</summary>`;
        const draft = document.createElement("div");
        draft.className = "stk-helper-corr-draft";
        draft.textContent = gen.correction.draft;
        corr.appendChild(draft);
        box.appendChild(corr);
    }

    for (const text of gen.variants) {
        const card = document.createElement("div");
        card.className = "sf-card";

        const body = document.createElement("div");
        body.className = "sf-card-text";
        body.textContent = text;

        const actions = document.createElement("div");
        actions.className = "sf-card-actions";

        const copyBtn = document.createElement("button");
        copyBtn.className = "menu_button sf-card-btn";
        copyBtn.textContent = "📋";
        copyBtn.title = "Копировать";
        copyBtn.addEventListener("click", () => copyToClipboard(text));

        const insertBtn = document.createElement("button");
        insertBtn.className = "menu_button sf-card-btn";
        insertBtn.textContent = "📝";
        insertBtn.title = "В поле ввода";
        insertBtn.addEventListener("click", () => insertIntoInput(text));

        const fixBtn = document.createElement("button");
        fixBtn.className = "menu_button sf-card-btn";
        fixBtn.textContent = "✏️";
        fixBtn.title = "Коррекция: доработать этот вариант";
        fixBtn.addEventListener("click", () => toggleCorrection(card, text));

        actions.append(fixBtn, copyBtn, insertBtn);
        card.append(body, actions);
        box.appendChild(card);
    }
}

/** Inline editor under a card: how to rework this variant. */
function toggleCorrection(card, draft) {
    const open = card.querySelector(".stk-helper-fix");
    if (open) {
        open.remove();
        return;
    }
    const box = document.createElement("div");
    box.className = "stk-helper-fix";
    box.innerHTML = `
        <textarea class="text_pole" rows="2" placeholder="Как подкорректировать? Например: резче, короче, без извинений, пусть промолчит…"></textarea>
        <div class="stk-helper-fix-actions">
            <button class="menu_button stk-helper-fix-go">🔁 Переделать</button>
            <button class="menu_button stk-helper-fix-cancel">Отмена</button>
        </div>`;
    const ta = box.querySelector("textarea");
    const go = () => {
        const instruction = ta.value.trim();
        if (!instruction) {
            toastr.warning("Little Helper: напишите, как подкорректировать вариант");
            return;
        }
        generate({ draft, instruction });
    };
    box.querySelector(".stk-helper-fix-go").addEventListener("click", go);
    ta.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            go();
        }
    });
    box.querySelector(".stk-helper-fix-cancel").addEventListener("click", () => box.remove());
    card.appendChild(box);
    if (!window.matchMedia("(max-width: 768px)").matches) ta.focus();
}

function renderPopup() {
    const modal = document.querySelector(`#${OVERLAY_ID} .stk-modal`);
    if (!modal) return;
    renderControls(modal);
    renderResults(modal);
}

function openHelperPopup() {
    document.getElementById(OVERLAY_ID)?.remove();
    const s = S();
    const userName = getContext().name1 || "персонажа";

    const profiles = getProfiles();
    if (s.profile && !profiles.includes(s.profile)) {
        // The saved profile was renamed or deleted in Connection Profiles.
        s.profile = "";
        saveSettings();
    }
    const profileOptions = ['<option value="">— Текущее подключение —</option>']
        .concat(profiles.map((n) => `<option value="${escHtml(n)}" ${n === s.profile ? "selected" : ""}>${escHtml(n)}</option>`))
        .join("");
    const countOptions = Array.from({ length: MAX_COUNT }, (_, i) => i + 1)
        .map((n) => `<option value="${n}" ${n === s.count ? "selected" : ""}>${n}</option>`)
        .join("");
    const overlay = document.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.className = "stk-modal-overlay";

    const modal = document.createElement("div");
    modal.className = "stk-modal stk-helper-modal";
    modal.innerHTML = `
        <div class="stk-helper-header">
            <h4>🪄 Little Helper — ход ${escHtml(userName)}</h4>
            <div class="stk-helper-header-btns">
                <button id="stk-helper-prompt" class="menu_button sf-card-btn" title="Промпт Little Helper">📝 Промпт</button>
                <button id="stk-helper-close" class="menu_button sf-card-btn" title="Закрыть">✖</button>
            </div>
        </div>
        <div class="stk-helper-row">
            <label class="stk-helper-field stk-helper-count">
                <span>Вариантов</span>
                <select id="stk-helper-count" class="text_pole">${countOptions}</select>
            </label>
            <label class="stk-helper-field stk-helper-profile">
                <span>Подключение</span>
                <select id="stk-helper-profile" class="text_pole">${profileOptions}</select>
            </label>
        </div>
        <textarea id="stk-helper-direction" class="text_pole" rows="3"
            placeholder="Направление (необязательно): что ${escHtml(userName)} должен сказать или сделать…">${escHtml(draftDirection)}</textarea>
        <button id="stk-helper-generate" class="menu_button stk-helper-generate">✨ Сгенерировать</button>
        <div id="stk-helper-results" class="stk-helper-results"></div>`;

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    modal.querySelector("#stk-helper-count").addEventListener("change", (e) => {
        S().count = parseInt(e.target.value, 10) || 1;
        saveSettings();
    });
    modal.querySelector("#stk-helper-profile").addEventListener("change", (e) => {
        S().profile = e.target.value;
        saveSettings();
    });
    modal.querySelector("#stk-helper-direction").addEventListener("input", (e) => {
        draftDirection = e.target.value;
    });
    modal.querySelector("#stk-helper-generate").addEventListener("click", () => generate());
    modal.querySelector("#stk-helper-prompt").addEventListener("click", openPromptEditor);
    modal.querySelector("#stk-helper-close").addEventListener("click", () => overlay.remove());
    overlay.addEventListener("click", (e) => {
        if (e.target === overlay) overlay.remove();
    });

    renderPopup();
}

// ── UI: prompt editor (opens over the main popup) ──

function openPromptEditor() {
    document.getElementById(PROMPT_OVERLAY_ID)?.remove();
    const s = S();

    const overlay = document.createElement("div");
    overlay.id = PROMPT_OVERLAY_ID;
    overlay.className = "stk-modal-overlay";

    const modal = document.createElement("div");
    modal.className = "stk-modal stk-helper-modal";
    modal.innerHTML = `
        <h4>📝 Промпт Little Helper</h4>
        <p class="stk-note">Склеивается из частей ниже и встаёт в самый конец контекста, после истории чата.
            {{user}} и {{char}} Таверна заменит на имена.</p>
        ${PROMPT_FIELDS.map(([key, label]) => `
            <label class="stk-helper-label">${escHtml(label)}</label>
            <textarea class="text_pole" data-prompt="${key}" rows="${key === "base" ? 12 : 4}">${escHtml(s.prompts[key])}</textarea>`
        ).join("")}
        <div class="stk-modal-actions">
            <button id="stk-helper-prompt-save" class="menu_button">💾 Сохранить</button>
            <button id="stk-helper-prompt-reset" class="menu_button">↺ По умолчанию</button>
            <button id="stk-helper-prompt-close" class="menu_button">✖ Закрыть</button>
        </div>`;

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    const fields = () => modal.querySelectorAll("textarea[data-prompt]");
    modal.querySelector("#stk-helper-prompt-save").addEventListener("click", () => {
        fields().forEach((ta) => {
            S().prompts[ta.dataset.prompt] = ta.value;
        });
        saveSettings();
        toastr.success("Промпт Little Helper сохранён");
        overlay.remove();
    });
    modal.querySelector("#stk-helper-prompt-reset").addEventListener("click", () => {
        // Only fills the fields; nothing is stored until «Сохранить».
        fields().forEach((ta) => {
            ta.value = DEFAULT_PROMPTS[ta.dataset.prompt];
        });
        toastr.info("Вставлен промпт по умолчанию — нажмите «Сохранить», чтобы применить");
    });
    modal.querySelector("#stk-helper-prompt-close").addEventListener("click", () => overlay.remove());
    overlay.addEventListener("click", (e) => {
        if (e.target === overlay) overlay.remove();
    });
}

// ── Init ──

export function initHelper() {
    S();
    addWandMenuItem(MENU_ITEM_ID, "fa-hand-sparkles", "Little Helper", openHelperPopup);
    // History is per-chat: an open popup must follow the chat switch.
    if (eventSource && event_types) eventSource.on(event_types.CHAT_CHANGED, () => {
        renderPopup();
        checkInbox();
    });
    setInterval(checkInbox, INBOX_POLL_MS);
    window.addEventListener("fisher-cost:usage", onFisherUsage);
    console.log(`${TAG} Little Helper module loaded`);
}
