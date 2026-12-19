// ============================================================
//  Story Toolkit — Notes module (заметки для модели)
//
//  Вклейки в историю чата: «Нити» (скрытая правда мира, игрок видит
//  только размытый текст) и «Справка» (сведения о месте, людях,
//  каноне). Вклейка стоит сразу после своего сообщения-якоря и
//  никогда не двигается, поэтому для кэша она — часть истории.
//  На экране чата и в тексте сообщений её нет.
//
//  Хранение — chat_metadata.story_inserts, якорь — поле stk_anchor у
//  сообщения. Как вклейка попадает в одну и ту же точку промпта и
//  когда она действует — в inserts-data.js.
//
//  Вклейки идут во все запросы, которые собирает сама Таверна: ход,
//  свайп, продолжение, тихие запросы (Little Helper, Forge),
//  impersonate, подсчёт токенов. Исключать их из части запросов
//  нельзя: промпты разойдутся, и чат ниже оплатится заново.
//  Memory Books шлёт свой запрос в обход Таверны, туда вклейки не
//  попадают — и нити не утекают в воспоминания.
//
//  Модуль сам ничего не генерирует. Справки присылает коннектор
//  Claude Bridge через очередь правок (window.storyToolkitNotes).
// ============================================================

import { getContext, eventSource, event_types, toolkitSettings, saveSettings, getPopupClass } from "./st.js";
import { addRailButton, addWandMenuItem, escHtml, uid } from "./utils.js";
import { estimateTokens, tokenLabel } from "./lore-data.js";
import {
    META_KEY, ANCHOR_FIELD, KINDS, ROLES, DEFAULT_HEADERS, DEFAULT_GUARD, STATE_WORDS,
    normalizeInserts, anchorIndex, lastVisibleIndex, placeInserts, activeThreads, historyIndices, planHistory,
    markHistory, swapMarks, depthOf, blockText, countsText,
} from "./inserts-data.js";

const TAG = "[STK Notes]";
const MENU_ITEM_ID = "stk_notes_menu_item";
const INDICATOR_ID = "stk_notes_indicator";
const OVERLAY_ID = "stk-notes-overlay";
const INTERCEPTOR = "storyToolkitInserts";   // имя из manifest.json, generate_interceptor
const COUNT_KEY = "stk_insert_";             // штатные вклейки только для подсчёта токенов
const CACHE_WARNING = "Сбросит кэш от этого места и до конца чата.";

let ready = false;
let assembling = false;          // собирается промпт настоящего запроса
let blocks = new Map();          // id → текст для промпта, который собирается
let countKeys = 0;               // сколько вклеек стоит сейчас для подсчёта токенов
let carried = null;              // якорь ответа, который «Регенерировать» удалила
let editingId = null;

// ── Settings (global) ──

// Имена ключей новые: настройки прежних заметок со сроком лежат рядом и не читаются.
function S() {
    const t = toolkitSettings();
    if (!t.notes) t.notes = {};
    const s = t.notes;
    if (!ROLES.includes(s.insertRole)) s.insertRole = "system";
    if (!s.insertHeaders || typeof s.insertHeaders !== "object") s.insertHeaders = {};
    for (const kind of Object.keys(KINDS)) {
        if (typeof s.insertHeaders[kind] !== "string") s.insertHeaders[kind] = DEFAULT_HEADERS[kind];
    }
    if (typeof s.threadsGuard !== "string") s.threadsGuard = DEFAULT_GUARD;
    return s;
}

/** {{char}}, {{user}} и прочие макросы Таверны. */
function substitute(text) {
    try {
        const fn = getContext().substituteParams;
        return typeof fn === "function" ? fn(text) : text;
    } catch {
        return text;
    }
}

// ── Per-chat storage (chat_metadata) ──

function meta() {
    try {
        const ctx = getContext();
        return ctx.chatMetadata || ctx.chat_metadata || null;
    } catch {
        return null;
    }
}

function currentChatId() {
    const ctx = getContext();
    return ctx.getCurrentChatId?.() ?? ctx.chatId ?? null;
}

function getInserts() {
    return normalizeInserts(meta()?.[META_KEY]);
}

function placed() {
    return placeInserts(getInserts(), getContext().chat ?? []);
}

/** Вклейки и якорь на сообщении сохраняются вместе, одним сохранением чата. */
async function store(list) {
    const m = meta();
    if (!m) throw new Error("откройте чат");
    if (list.length) m[META_KEY] = list;
    else delete m[META_KEY];
    await getContext().saveChat();
    refresh();
}

/** Ждёт конца генерации: вклейка должна встать после нового ответа, а не под него. */
function whenIdle() {
    if (!document.body.dataset.generating) return Promise.resolve();
    return new Promise((resolve) => {
        const timer = setInterval(() => {
            if (document.body.dataset.generating) return;
            clearInterval(timer);
            resolve();
        }, 300);
    });
}

/** Новая вклейка — после последнего сообщения, которое видит модель. */
async function addInsert({ id, kind, title = "", text, counts }) {
    if (!ready) throw new Error("модуль Notes выключен в Story Toolkit");
    if (!KINDS[kind]) throw new Error(`неизвестный вид вклейки «${kind}»`);
    if (!String(text ?? "").trim()) throw new Error("пустой текст");
    const chatId = currentChatId();
    if (!chatId || !meta()) throw new Error("откройте чат");
    await whenIdle();
    if (currentChatId() !== chatId) throw new Error("чат сменился, пока шла генерация");
    const chat = getContext().chat;
    const at = lastVisibleIndex(chat);
    if (at < 0) throw new Error("в чате нет сообщений, которые видит модель");
    const anchor = (chat[at][ANCHOR_FIELD] ||= uid());
    const insert = {
        id: id || uid(), kind, title: String(title).trim(), text: String(text).trim(), anchor, createdAt: Date.now(),
        ...(counts ? { counts } : {}),
    };
    await store([...getInserts(), insert]);
    console.log(`${TAG} ${kind} встала после сообщения #${at}`);
    return { insert, index: at };
}

async function updateInsert(id, patch) {
    await store(getInserts().map((x) => (x.id === id ? { ...x, ...patch } : x)));
}

async function removeInsert(id) {
    const list = getInserts();
    const gone = list.find((x) => x.id === id);
    if (!gone) return false;
    const rest = list.filter((x) => x.id !== id);
    if (!rest.some((x) => x.anchor === gone.anchor)) {
        const mes = getContext().chat?.[anchorIndex(getContext().chat, gone.anchor)];
        if (mes) delete mes[ANCHOR_FIELD];
    }
    await store(rest);
    return true;
}

// ── Injection ──

function textFor(insert) {
    return substitute(blockText(insert, S().insertHeaders));
}

/** Таверна отдаёт историю до сборки промпта: здесь у сообщений-якорей ставятся метки. */
function onHistory(history, _contextSize, _abort, type) {
    clearCounting();
    blocks = new Map();
    const ctx = getContext();
    if (ctx.mainApi !== "openai") return;   // метки снимаются только в промптах Chat Completion
    const rows = placed();
    if (!rows.some((r) => r.at)) return;
    const plan = planHistory(rows, historyIndices(history, ctx.chat, type), type);
    for (const { id } of plan) blocks.set(id, textFor(rows.find((r) => r.insert.id === id).insert));
    assembling = true;
    markHistory(history, plan);
}

/** Первым из всех: остальные расширения уже видят промпт с вклейками и без меток. */
function onPromptReady(data) {
    if (!data || !Array.isArray(data.chat)) return;
    if (data.dryRun) {
        clearCounting();
        return;
    }
    assembling = false;
    const count = swapMarks(data.chat, S().insertRole, (id) => blocks.get(id) ?? null);
    if (count) console.log(`${TAG} ✓ вклеек в промпте: ${count}`);
}

/**
 * При подсчёте токенов Таверна историю расширениям не отдаёт. Этот промпт никуда не уходит,
 * важен только объём, поэтому здесь хватает штатной вклейки «в чат на глубине».
 */
function onCounting(type, _options, dryRun) {
    if (!dryRun || assembling) return;
    clearCounting();
    const ctx = getContext();
    if (ctx.mainApi !== "openai") return;
    const rows = placed();
    const history = (ctx.chat ?? []).filter((m) => !m.is_system);
    for (const p of planHistory(rows, historyIndices(history, ctx.chat ?? [], type), type)) {
        const text = textFor(rows.find((r) => r.insert.id === p.id).insert);
        ctx.setExtensionPrompt(COUNT_KEY + countKeys++, text, 1, depthOf(p, history.length), false, ROLES.indexOf(S().insertRole));
    }
}

function clearCounting() {
    const ctx = getContext();
    while (countKeys > 0) ctx.setExtensionPrompt(COUNT_KEY + --countKeys, "", 1, 0, false, 0);
}

/**
 * Строка для Little Helper и Forge: они видят нити в истории и могли бы проговориться в
 * вариантах. Идёт в их собственную инструкцию, в хвост запроса, — кэш не задевает.
 */
export function threadsGuard() {
    return ready && activeThreads(placed()) ? substitute(S().threadsGuard).trim() : "";
}

// ── «Регенерировать»: якорь переходит на новый ответ ──
//
// Свайп оставляет сообщение на месте, а эта кнопка удаляет его и пишет новое.

function onGenerationStarted(type, _options, dryRun) {
    if (dryRun || type !== "regenerate") return;
    const last = getContext().chat?.at(-1);
    if (last && !last.is_user && last[ANCHOR_FIELD]) carried = last[ANCHOR_FIELD];
}

function handOver(mes) {
    const chat = getContext().chat ?? [];
    if (!carried || !mes) return;
    if (anchorIndex(chat, carried) < 0) {
        const own = mes[ANCHOR_FIELD];
        if (own) {
            // У сообщения уже есть свой якорь — вклейки переходят на него.
            const m = meta();
            if (m?.[META_KEY]) m[META_KEY] = getInserts().map((x) => (x.anchor === carried ? { ...x, anchor: own } : x));
        } else {
            mes[ANCHOR_FIELD] = carried;
        }
        getContext().saveMetadataDebounced();
    }
    carried = null;
    refresh();
}

function onReceived(id) {
    const mes = getContext().chat?.[Number(id)];
    if (carried && mes && !mes.is_user) handOver(mes);
    else refresh();
}

/** Новый ответ так и не появился, игрок пошёл дальше: место вклейки — перед его новым ходом. */
function onMessageSent(id) {
    if (carried) handOver(getContext().chat?.[Number(id) - 1]);
}

// ── UI: wand menu item + N on the rail ──

function addInputIndicator() {
    $(`#${INDICATOR_ID}`).remove();
    const $n = $(`<div id="${INDICATOR_ID}" class="interactable" tabindex="0">N</div>`);
    $n.on("click", openNotesPopup);
    addRailButton($n);
}

function updateIndicator() {
    const rows = placed();
    const threads = activeThreads(rows);
    const refs = rows.filter((r) => r.insert.kind === "reference" && r.state === "active").length;
    const title = [threads ? `нити действуют (после #${threads.index})` : "нитей нет", `справок: ${refs}`].join(", ");
    $(`#${INDICATOR_ID}`).toggleClass("stk-notes-on", !!threads).attr("title", `Notes: ${title}`);
    // На узком экране N спрятана (CSS) — о действующих нитях говорит точка на волшебной палочке.
    $("#extensionsMenuButton").toggleClass("stk-notes-armed", !!threads);
    const $item = $(`#${MENU_ITEM_ID}`);
    $item.toggleClass("stk-notes-active", !!threads);
    $item.find("span").text(threads ? "Notes ●" : "Notes");
}

/** Буква N и открытое окно — после любой перемены вклеек или сообщений. */
function refresh() {
    updateIndicator();
    if (document.getElementById(OVERLAY_ID) && !editingId) renderList();
}

function onChatChanged() {
    carried = null;
    closePopup();
    updateIndicator();
}

// ── UI: popup ──

function escAttr(s) {
    return escHtml(s).replace(/"/g, "&quot;");
}

function dateLabel(at) {
    return at ? new Date(at).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
}

function itemHtml({ insert, state, index }) {
    const kind = KINDS[insert.kind];
    const threads = insert.kind === "threads";
    const info = [
        index >= 0 ? `после #${index}` : "без якоря",
        tokenLabel(estimateTokens(blockText(insert, S().insertHeaders)), false),
        dateLabel(insert.createdAt),
        countsText(insert.counts),
    ].filter(Boolean).join(" · ");
    const body = insert.id === editingId ? `
            <input class="text_pole stk-ins-title-input" value="${escAttr(insert.title)}" placeholder="Заголовок">
            <textarea class="text_pole stk-ins-text-input" rows="8">${escHtml(insert.text)}</textarea>
            <div class="stk-ins-warn">♻ ${CACHE_WARNING}</div>
            <div class="stk-ins-actions">
                <button class="menu_button" data-act="save">✓ Сохранить</button>
                <button class="menu_button" data-act="cancel">Отмена</button>
            </div>` : `
            <div class="stk-ins-text${threads ? " spoiler-blur" : ""}" ${threads ? 'data-act="reveal" title="Нажмите, чтобы открыть текст"' : ""}>${escHtml(insert.text)}</div>
            <div class="stk-ins-actions">
                <button class="menu_button" data-act="edit" title="${CACHE_WARNING}">✎ Править</button>
                <button class="menu_button" data-act="delete" title="${CACHE_WARNING}">🗑 Удалить</button>
            </div>`;
    return `
        <div class="stk-ins-item stk-ins-${state}" data-id="${escAttr(insert.id)}">
            <div class="stk-ins-head">${kind.icon} <b>${escHtml(insert.title || kind.name)}</b>${insert.title ? `<span>${kind.name}</span>` : ""}</div>
            <div class="stk-ins-info">${escHtml(info)}</div>
            <div class="stk-ins-state">${STATE_WORDS[state]}</div>
            ${body}
        </div>`;
}

function renderList() {
    const box = document.getElementById("stk-ins-list");
    if (!box) return;
    const rows = placed();
    box.innerHTML = rows.length ? rows.map(itemHtml).join("") : `<div class="stk-notes-empty">В этом чате вклеек нет.</div>`;
}

function closePopup() {
    editingId = null;
    document.getElementById(OVERLAY_ID)?.remove();
}

async function confirmDelete(insert) {
    const question = `Удалить «${insert.title || KINDS[insert.kind].name}»? ${CACHE_WARNING}`;
    const P = getPopupClass();
    if (!P) return window.confirm(question);
    const popup = new P.Popup(escHtml(question), P.POPUP_TYPE.CONFIRM, "", { okButton: "Удалить", cancelButton: "Отмена" });
    return (await popup.show()) === 1;
}

async function onListClick(e) {
    const act = e.target.closest("[data-act]")?.dataset.act;
    const item = e.target.closest(".stk-ins-item");
    if (!act || !item) return;
    const insert = getInserts().find((x) => x.id === item.dataset.id);
    if (!insert) return renderList();
    if (act === "reveal") {
        e.target.closest(".spoiler-blur").classList.toggle("revealed");
    } else if (act === "edit") {
        editingId = insert.id;
        renderList();
    } else if (act === "cancel") {
        editingId = null;
        renderList();
    } else if (act === "save") {
        const text = item.querySelector(".stk-ins-text-input").value.trim();
        const title = item.querySelector(".stk-ins-title-input").value.trim();
        if (!text) return toastr.warning("Notes: текст пустой. Чтобы убрать вклейку, удалите её.");
        editingId = null;
        if (text === insert.text && title === insert.title) return renderList();
        await updateInsert(insert.id, { text, title });
    } else if (act === "delete" && await confirmDelete(insert)) {
        if (editingId === insert.id) editingId = null;
        await removeInsert(insert.id);
    }
}

async function onAdd(modal, button) {
    const kind = modal.querySelector("#stk-ins-kind").value;
    const title = modal.querySelector("#stk-ins-new-title");
    const text = modal.querySelector("#stk-ins-new-text");
    if (!text.value.trim()) return toastr.warning("Notes: впишите текст");
    if (document.body.dataset.generating) toastr.info("Notes: идёт генерация, вклейка встанет после ответа");
    button.disabled = true;
    try {
        const { index } = await addInsert({ kind, title: title.value, text: text.value });
        title.value = "";
        text.value = "";
        toastr.success(`Notes: ${KINDS[kind].name.toLowerCase()} — после сообщения #${index}`);
    } catch (err) {
        console.error(`${TAG} add failed:`, err);
        toastr.error(`Notes: не добавлено — ${err.message}`);
    } finally {
        button.disabled = false;
    }
}

function openNotesPopup() {
    closePopup();
    const s = S();
    const overlay = document.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.className = "stk-modal-overlay";
    const modal = document.createElement("div");
    modal.className = "stk-modal stk-ins-modal";
    modal.innerHTML = `
        <h4>📝 Notes — заметки для модели</h4>
        <div id="stk-ins-list" class="stk-ins-list"></div>
        <div class="stk-ins-new">
            <div class="stk-ins-new-row">
                <select id="stk-ins-kind" class="text_pole">
                    <option value="reference">${KINDS.reference.icon} Справка</option>
                    <option value="threads">${KINDS.threads.icon} Нити</option>
                </select>
                <input id="stk-ins-new-title" class="text_pole" placeholder="Заголовок">
            </div>
            <textarea id="stk-ins-new-text" class="text_pole" rows="4" placeholder="Текст встанет после последнего сообщения чата. На экране чата его не будет."></textarea>
        </div>
        <div class="stk-modal-actions">
            <button id="stk-ins-add" class="menu_button">＋ Добавить</button>
            <button id="stk-ins-close" class="menu_button">✖ Закрыть</button>
        </div>
        <details class="stk-notes-settings">
            <summary>⚙ Настройки</summary>
            <div class="stk-ins-warn">♻ Роль и шапки общие для всех чатов и меняют уже стоящие вклейки: кэш каждого чата с ними сбросится от первой вклейки.</div>
            <div class="stk-notes-group">
                <span>Роль вклеек</span>
                ${ROLES.map((r) => `<label><input type="radio" name="stk-ins-role" value="${r}" ${s.insertRole === r ? "checked" : ""}> ${r}</label>`).join("")}
            </div>
            <label class="stk-notes-field">Шапка нитей
                <textarea class="text_pole" rows="2" data-header="threads">${escHtml(s.insertHeaders.threads)}</textarea></label>
            <label class="stk-notes-field">Шапка справки
                <textarea class="text_pole" rows="2" data-header="reference">${escHtml(s.insertHeaders.reference)}</textarea></label>
            <label class="stk-notes-field">Строка для Little Helper и Forge, пока в чате есть нити (кэш не трогает)
                <textarea class="text_pole" rows="3" id="stk-ins-guard">${escHtml(s.threadsGuard)}</textarea></label>
        </details>`;
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    renderList();

    modal.querySelector("#stk-ins-list").addEventListener("click", (e) => {
        onListClick(e).catch((err) => {
            console.error(TAG, err);
            toastr.error(`Notes: ${err.message}`);
        });
    });
    modal.querySelector("#stk-ins-add").addEventListener("click", (e) => onAdd(modal, e.currentTarget));
    modal.querySelector("#stk-ins-close").addEventListener("click", closePopup);
    modal.querySelectorAll('input[name="stk-ins-role"]').forEach((r) => r.addEventListener("change", () => {
        S().insertRole = r.value;
        saveSettings();
    }));
    modal.querySelectorAll("[data-header]").forEach((ta) => ta.addEventListener("change", () => {
        S().insertHeaders[ta.dataset.header] = ta.value;
        saveSettings();
    }));
    modal.querySelector("#stk-ins-guard").addEventListener("change", (e) => {
        S().threadsGuard = e.target.value;
        saveSettings();
    });
    overlay.addEventListener("click", (e) => {
        if (e.target === overlay) closePopup();
    });
}

// ── Init ──

export function initNotes() {
    S();
    ready = true;
    globalThis[INTERCEPTOR] = onHistory;
    // Для коннектора Claude Bridge: он кладёт сюда принятые справки и откатывает их.
    window.storyToolkitNotes = { add: addInsert, remove: removeInsert, list: getInserts, whenIdle };

    addWandMenuItem(MENU_ITEM_ID, "fa-note-sticky", "Notes", openNotesPopup);
    addInputIndicator();
    updateIndicator();

    eventSource.makeFirst(event_types.CHAT_COMPLETION_PROMPT_READY, onPromptReady);
    eventSource.on(event_types.GENERATION_AFTER_COMMANDS, onCounting);
    eventSource.on(event_types.GENERATION_STARTED, onGenerationStarted);
    eventSource.on(event_types.MESSAGE_RECEIVED, onReceived);
    eventSource.on(event_types.MESSAGE_SENT, onMessageSent);
    eventSource.on(event_types.MESSAGE_DELETED, refresh);
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    for (const name of ["GENERATION_ENDED", "GENERATION_STOPPED"]) {
        eventSource.on(event_types[name], () => { assembling = false; });
    }
    document.addEventListener("stk:refresh", refresh);

    console.log(`${TAG} Notes module loaded`);
}
