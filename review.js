// ============================================================
//  Story Toolkit — Review module (свайп с рецензией)
//
//  Guide, Notes и Director говорят модели, что делать дальше.
//  Рецензия говорит, что было не так с конкретным ответом: на одну
//  перегенерацию модель видит свой отклонённый вариант, замечание
//  игрока и сдвинутые им ползунки. В историю чата это не пишется,
//  постоянного правила не появляется.
//
//  Механика — как у Guide: перехват CHAT_COMPLETION_PROMPT_READY,
//  блок в самый хвост (ниже Director, Notes и Guide, перед префиллом),
//  ниже брейкпоинта кэша. Вставляется только в swipe/regenerate
//  целевого ответа; dry run, тихие запросы, Little Helper, impersonate
//  и новый ход блока не получают.
//
//  Рецензия — chat_metadata.story_review, одна на чат: новая заменяет
//  прежнюю. Снимается следующим сообщением игрока, пропажей целевого
//  ответа или кнопкой. Оценка пишется к оценённому свайпу:
//  swipe_info[n].extra.story_review, с отпечатком текста.
//  Набор ползунков — файл пользователя story-toolkit-review-scales.json.
// ============================================================

import { getContext, eventSource, event_types, toolkitSettings, saveSettings, getPopupClass } from "./st.js";
import { addRailButton, addWandMenuItem, escHtml, rewriteLast, readUserJson, writeUserJson } from "./utils.js";
import { isHelperGenerating } from "./helper.js";
import { generationType } from "./gen.js";
import {
    SCALES_FILE, STARTER_SCALES, DEFAULT_HEADER, normalizeScales, groupScales, clampValue, valueWord,
    movedScales, isEmptyReview, buildBlock, ratingRecord, collectRatings, newScaleId, textHash,
} from "./review-data.js";

const TAG = "[STK Review]";
const META_KEY = "story_review";
const EXTRA_KEY = "story_review";
const MENU_ITEM_ID = "stk_review_menu_item";
const INDICATOR_ID = "stk_review_indicator";
const OVERLAY_ID = "stk-review-overlay";

// ── Settings (global) ──

function S() {
    const t = toolkitSettings();
    if (!t.review) t.review = {};
    const s = t.review;
    if (!["system", "user", "assistant"].includes(s.role)) s.role = "system";
    if (typeof s.header !== "string") s.header = DEFAULT_HEADER;
    if (typeof s.showRejected !== "boolean") s.showRejected = true;
    if (!s.openGroups || typeof s.openGroups !== "object") s.openGroups = {};
    return s;
}

function substitute(text) {
    try {
        const fn = getContext().substituteParams;
        return typeof fn === "function" ? fn(text) : text;
    } catch {
        return text;
    }
}

// ── Набор ползунков: файл пользователя ──

let scales = normalizeScales(STARTER_SCALES);
let scalesLoaded = false;

/** Свежий набор с сервера. Стартовый засевается, только если файла точно нет (404). */
async function loadScales() {
    const r = await readUserJson(SCALES_FILE);
    if (r.ok) {
        const list = normalizeScales(r.data?.scales);
        if (Array.isArray(r.data?.scales)) {
            scales = list;
            scalesLoaded = true;
        } else {
            toastr.error("Рецензия: файл набора ползунков повреждён — не трогаю его");
        }
        return scales;
    }
    if (r.missing) {
        scales = normalizeScales(STARTER_SCALES);
        scalesLoaded = true;
        await saveScales();
        return scales;
    }
    console.warn(`${TAG} набор не прочитан: ${r.error}`);
    if (!scalesLoaded) toastr.warning("Рецензия: набор ползунков не прочитан, показываю стартовый");
    return scales;
}

async function saveScales() {
    try {
        await writeUserJson(SCALES_FILE, { version: 1, scales });
        return true;
    } catch (e) {
        console.error(`${TAG} набор не сохранён`, e);
        toastr.error("Рецензия: не удалось сохранить набор ползунков");
        return false;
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

function saveMeta() {
    const ctx = getContext();
    if (typeof ctx.saveMetadataDebounced === "function") ctx.saveMetadataDebounced();
    else if (typeof ctx.saveMetadata === "function") ctx.saveMetadata();
}

function getReview() {
    const r = meta()?.[META_KEY];
    return r && Number.isInteger(r.mesId) ? r : null;
}

function setReview(review) {
    const m = meta();
    if (!m) return false;
    m[META_KEY] = review;
    saveMeta();
    updateIndicator();
    return true;
}

function clearReview(why = "") {
    const m = meta();
    if (m?.[META_KEY]) {
        delete m[META_KEY];
        saveMeta();
        if (why) toastr.info(`Рецензия: ${why}`);
    }
    updateIndicator();
}

/** Последний ответ персонажа, если последнее сообщение — он. */
function lastReply() {
    const chat = getContext().chat || [];
    const id = chat.length - 1;
    const mes = chat[id];
    return mes && !mes.is_user && !mes.is_system ? { id, mes } : null;
}

// ── Оценка у свайпа ──

function presetName() {
    try {
        const ctx = getContext();
        const p = ctx.chatCompletionSettings?.preset_settings_openai;
        if (p) return String(p);
    } catch { /* ниже — запасной путь */ }
    const t = $("#settings_preset_openai option:selected").text();
    return t ? String(t).trim() : "";
}

/** Пишет оценку к показанному свайпу сообщения. */
function saveRating(id, values, note, rewritten) {
    const ctx = getContext();
    const mes = ctx.chat?.[id];
    if (!mes) return false;
    const swipe = mes.swipe_id ?? 0;
    const info = Array.isArray(mes.swipe_info) ? mes.swipe_info[swipe] : null;
    const model = info?.extra?.model || mes.extra?.model || "";
    const rec = ratingRecord({ scales, values, note, text: mes.mes, model, preset: presetName(), rewritten });
    if (info) {
        info.extra = info.extra || {};
        info.extra[EXTRA_KEY] = rec;
    }
    // Копия в extra показанного свайпа: без swipe_info иначе негде, а унаследованную
    // новым свайпом копию отсеет отпечаток текста.
    mes.extra = mes.extra || {};
    mes.extra[EXTRA_KEY] = rec;
    try { ctx.saveChat?.(); } catch { /* сохранится со следующим сохранением чата */ }
    return true;
}

/** Оценка, уже стоящая у показанного свайпа, — чтобы открыть окно с ней. */
function ratingOf(mes) {
    if (!mes) return null;
    const info = Array.isArray(mes.swipe_info) ? mes.swipe_info[mes.swipe_id ?? 0] : null;
    const rec = info?.extra?.[EXTRA_KEY] ?? mes.extra?.[EXTRA_KEY];
    return rec && rec.hash === textHash(mes.mes) ? rec : null;
}

// ── Injection ──

function onPromptReady(data) {
    try {
        if (!data || data.dryRun) return;
        if (isHelperGenerating()) return;
        const r = getReview();
        if (!r) return;
        const chat = data.chat;
        if (!Array.isArray(chat) || !chat.length) return;
        // Только перегенерация целевого ответа. При свайпе он остаётся последним, при
        // «Регенерировать» Таверна сначала удаляет его, и целевой номер равен длине чата.
        const type = generationType();
        const length = getContext().chat?.length ?? 0;
        const target = (type === "swipe" && r.mesId === length - 1) || (type === "regenerate" && r.mesId === length);
        if (!target) return;

        let insertAt = chat.length;
        if (chat[chat.length - 1]?.role === "assistant" && chat.length > 1) insertAt = chat.length - 1;
        const s = S();
        const content = substitute(buildBlock({
            header: s.header,
            rejected: r.rejected,
            note: r.note,
            scales: r.scales || scales,
            values: r.values,
            showRejected: s.showRejected,
        }));
        chat.splice(insertAt, 0, { role: s.role, content });
        if (!r.consumed) {
            r.consumed = true;
            saveMeta();
        }
        console.log(`${TAG} ✓ Injected as ${s.role} at ${insertAt}/${chat.length} (${type})`);
    } catch (e) {
        console.error(`${TAG} onPromptReady error:`, e);
    }
}

// ── Lifecycle ──

function onMessageSent() {
    // Игрок двинулся дальше: рецензия была только для перегенерации того ответа.
    if (getReview()) clearReview("отработала и снята");
}

function onMessageDeleted(length) {
    const r = getReview();
    if (!r) return;
    const now = getContext().chat?.length ?? length;
    // «Регенерировать» удаляет целевой ответ перед тем, как написать его заново — это не пропажа.
    if (generationType() === "regenerate" && r.mesId === now) return;
    if (r.mesId >= now) clearReview("ответа, к которому она относилась, больше нет — снята");
}

function onChatChanged() {
    document.getElementById(OVERLAY_ID)?.remove();
    const r = getReview();
    const chat = getContext().chat || [];
    const mes = r ? chat[r.mesId] : null;
    if (r && (!mes || mes.is_user || mes.is_system)) clearReview();
    updateIndicator();
}

// ── UI: wand menu + R on the rail ──

function addRail() {
    $(`#${INDICATOR_ID}`).remove();
    const $r = $(`<div id="${INDICATOR_ID}" class="interactable" tabindex="0">R</div>`);
    $r.on("click", openReviewPopup);
    addRailButton($r);
}

function updateIndicator() {
    const on = !!getReview();
    $(`#${INDICATOR_ID}`)
        .toggleClass("stk-review-on", on)
        .attr("title", on ? "Рецензия взведена: уйдёт в перегенерацию последнего ответа" : "Рецензия на последний ответ");
    // На узком экране R спрятана (CSS) — о взведённой рецензии говорит точка на волшебной палочке.
    $("#extensionsMenuButton").toggleClass("stk-review-armed", on);
    const $item = $(`#${MENU_ITEM_ID}`);
    if (!$item.length) return;
    $item.toggleClass("stk-review-active", on);
    $item.find("span").text(on ? "Рецензия ●" : "Рецензия");
}

// ── UI: popup ──

function escAttr(s) {
    return escHtml(s).replace(/"/g, "&quot;");
}

function shortText(text, max = 140) {
    const t = String(text ?? "").replace(/\s+/g, " ").trim();
    return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}

async function openReviewPopup() {
    document.getElementById(OVERLAY_ID)?.remove();
    await loadScales();   // свежий набор: его могли поменять на другом устройстве

    const s = S();
    const last = lastReply();
    const armed = getReview();
    // Окно открывается с тем, что уже стоит у показанного свайпа: взведённая рецензия
    // на этот самый текст или сохранённая оценка. Новый свайп — с чистого листа.
    const sameText = armed && last && armed.mesId === last.id && armed.rejected === last.mes.mes;
    const saved = ratingOf(last?.mes);
    const values = { ...(sameText ? armed.values : saved?.values) };
    let note = sameText ? armed.note : (saved?.note ?? "");

    const overlay = document.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.className = "stk-modal-overlay";
    const modal = document.createElement("div");
    modal.className = "stk-modal stk-review-modal";
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    const swipeLabel = last && (last.mes.swipes?.length || 1) > 1
        ? `, вариант ${(last.mes.swipe_id ?? 0) + 1} из ${last.mes.swipes.length}` : "";
    modal.innerHTML = `
        <h4>📋 Рецензия на ответ</h4>
        <div class="stk-review-target">${last
            ? `<b>Ответ №${last.id}${swipeLabel}:</b> ${escHtml(shortText(last.mes.mes))}`
            : "Последнее сообщение — не ответ персонажа: оценивать нечего."}</div>
        ${armed ? `<div class="stk-review-armed-note">● Взведена рецензия на ответ №${armed.mesId}${armed.consumed ? ", уже ушла в перегенерацию" : ""}. Новая заменит её.</div>` : ""}
        <textarea id="stk-review-note" class="text_pole" rows="3"
            placeholder="Замечание своими словами. В историю чата не попадает: модель увидит его только в перегенерации этого ответа."></textarea>
        <div class="stk-review-bar">
            <span id="stk-review-count"></span>
            <button id="stk-review-reset" class="menu_button" title="Все ползунки — на «нормально»">↺ Сбросить все</button>
        </div>
        <div id="stk-review-groups"></div>
        <div class="stk-modal-actions stk-review-actions">
            <button id="stk-review-rewrite" class="menu_button" title="Новый свайп последнего ответа; модель увидит отклонённый вариант и рецензию" ${last ? "" : "disabled"}>↻ Переписать</button>
            <button id="stk-review-rate" class="menu_button" title="Сохранить оценку к этому варианту, ничего не генерируя" ${last ? "" : "disabled"}>💾 Только оценить</button>
            <button id="stk-review-clear" class="menu_button" ${armed ? "" : "disabled"}>🗑️ Снять</button>
            <button id="stk-review-close" class="menu_button">✖</button>
        </div>
        <details class="stk-review-settings">
            <summary>⚙ Настройки</summary>
            <div class="stk-notes-group">
                <span>Роль блока</span>
                ${["system", "user", "assistant"].map((r) => `
                <label><input type="radio" name="stk-review-role" value="${r}" ${s.role === r ? "checked" : ""}> ${r}</label>`).join("")}
            </div>
            <label class="stk-notes-field">Шапка блока <small>(макросы Таверны подставляются)</small>
                <textarea id="stk-review-header" class="text_pole" rows="4">${escHtml(s.header)}</textarea></label>
            <label class="checkbox_label"><input id="stk-review-show" type="checkbox" ${s.showRejected ? "checked" : ""}>
                <span>Показывать модели отклонённый вариант</span></label>
            <div class="stk-review-export">
                <button id="stk-review-export" class="menu_button">⇩ Экспорт оценок этого чата (JSON)</button>
            </div>
        </details>
        <details class="stk-review-editor" id="stk-review-editor">
            <summary>✎ Набор ползунков</summary>
            <div id="stk-review-editor-list"></div>
            <datalist id="stk-review-group-names"></datalist>
            <button id="stk-review-add" class="menu_button">＋ Новый ползунок</button>
        </details>`;

    const noteBox = document.getElementById("stk-review-note");
    noteBox.value = note;
    noteBox.addEventListener("input", () => { note = noteBox.value; });

    // ── ползунки ──

    function updateCounts() {
        const moved = movedScales(scales, values).length;
        document.getElementById("stk-review-count").textContent = moved ? `сдвинуто: ${moved}` : "все на «нормально»";
        modal.querySelectorAll(".stk-review-group").forEach((g) => {
            const ids = [...g.querySelectorAll("input[type=range]")].map((x) => x.dataset.id);
            const n = ids.filter((id) => clampValue(values[id]) !== 0).length;
            const badge = g.querySelector(".stk-review-group-count");
            badge.textContent = n ? `сдвинуто ${n}` : "";
        });
    }

    function scaleHtml(sc) {
        const v = clampValue(values[sc.id]);
        return `
            <div class="stk-review-scale${v ? " moved" : ""}${v < 0 ? " bad" : v > 0 ? " good" : ""}" data-id="${escAttr(sc.id)}">
                <div class="stk-review-scale-head">
                    <span class="stk-review-name" title="${escAttr(substitute(sc.hint))}">${escHtml(sc.name)}</span>
                    <span class="stk-review-word">${valueWord(v)}</span>
                </div>
                <input type="range" min="-2" max="2" step="1" value="${v}" data-id="${escAttr(sc.id)}" aria-label="${escAttr(sc.name)}">
                <div class="stk-review-hint">${escHtml(substitute(sc.hint))}</div>
            </div>`;
    }

    function renderGroups() {
        const open = S().openGroups;
        const box = document.getElementById("stk-review-groups");
        box.innerHTML = groupScales(scales).map(({ group, items }) => `
            <details class="stk-review-group" data-group="${escAttr(group)}" ${open[group] ? "open" : ""}>
                <summary><span>${escHtml(group)}</span><span class="stk-review-group-count"></span></summary>
                ${items.map(scaleHtml).join("")}
            </details>`).join("") || `<div class="stk-notes-empty">В наборе нет ползунков — добавьте их ниже.</div>`;
        updateCounts();
    }

    const groupsBox = document.getElementById("stk-review-groups");
    groupsBox.addEventListener("input", (e) => {
        const range = e.target.closest("input[type=range]");
        if (!range) return;
        const v = clampValue(range.value);
        if (v) values[range.dataset.id] = v;
        else delete values[range.dataset.id];
        const row = range.closest(".stk-review-scale");
        row.classList.toggle("moved", !!v);
        row.classList.toggle("bad", v < 0);
        row.classList.toggle("good", v > 0);
        row.querySelector(".stk-review-word").textContent = valueWord(v);
        updateCounts();
    });
    // Пояснение на телефоне: подсказок по наведению там нет — показывается нажатием на название.
    groupsBox.addEventListener("click", (e) => {
        const name = e.target.closest(".stk-review-name");
        if (name) name.closest(".stk-review-scale").classList.toggle("show-hint");
    });
    groupsBox.addEventListener("toggle", (e) => {
        const d = e.target;
        if (!d.classList?.contains("stk-review-group")) return;
        S().openGroups[d.dataset.group] = d.open;
        saveSettings();
    }, true);

    document.getElementById("stk-review-reset").addEventListener("click", () => {
        for (const k of Object.keys(values)) delete values[k];
        renderGroups();
    });

    // ── действия ──

    function collect() {
        if (!last) {
            toastr.warning("Рецензия: последнее сообщение — не ответ персонажа");
            return null;
        }
        if (isEmptyReview(scales, { note, values })) {
            toastr.warning("Рецензия пуста: напишите замечание или сдвиньте хотя бы один ползунок");
            return null;
        }
        return { note: note.trim(), values: Object.fromEntries(movedScales(scales, values).map((x) => [x.scale.id, x.value])) };
    }

    document.getElementById("stk-review-rewrite").addEventListener("click", async () => {
        const c = collect();
        if (!c) return;
        const now = lastReply();
        if (!now || now.id !== last.id) {
            toastr.warning("Рецензия: чат изменился, откройте окно заново");
            return;
        }
        saveRating(now.id, c.values, c.note, true);
        // Набор запоминается вместе с рецензией: правка набора не меняет то, что уже взведено.
        const used = movedScales(scales, c.values).map((x) => x.scale);
        if (!setReview({ mesId: now.id, swipeId: now.mes.swipe_id ?? 0, rejected: now.mes.mes, note: c.note, values: c.values, scales: used, consumed: false, createdAt: Date.now() })) {
            toastr.error("Рецензия: chat_metadata недоступна");
            return;
        }
        overlay.remove();
        await rewriteLast("Рецензия: не удалось запустить свайп — рецензия взведена, свайпните вручную", TAG);
    });

    document.getElementById("stk-review-rate").addEventListener("click", () => {
        const c = collect();
        if (!c) return;
        if (saveRating(last.id, c.values, c.note, false)) {
            toastr.success("Рецензия: оценка сохранена к этому варианту");
            overlay.remove();
        }
    });

    document.getElementById("stk-review-clear").addEventListener("click", () => {
        clearReview("снята");
        overlay.remove();
    });

    const close = () => overlay.remove();
    document.getElementById("stk-review-close").addEventListener("click", close);
    overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });

    // ── настройки ──

    modal.querySelectorAll('input[name="stk-review-role"]').forEach((r) => r.addEventListener("change", () => {
        S().role = r.value;
        saveSettings();
    }));
    document.getElementById("stk-review-header").addEventListener("input", (e) => {
        S().header = e.target.value;
        saveSettings();
    });
    document.getElementById("stk-review-show").addEventListener("change", (e) => {
        S().showRejected = e.target.checked;
        saveSettings();
    });
    document.getElementById("stk-review-export").addEventListener("click", exportRatings);

    // ── редактор набора ──

    const saveSoon = debounce(() => saveScales(), 600);

    function renderEditor() {
        const groups = [...new Set(scales.map((x) => x.group))];
        document.getElementById("stk-review-group-names").innerHTML = groups.map((g) => `<option value="${escAttr(g)}">`).join("");
        document.getElementById("stk-review-editor-list").innerHTML = scales.map((x, i) => `
            <div class="stk-review-edit" data-id="${escAttr(x.id)}">
                <div class="stk-review-edit-row">
                    <input type="text" class="text_pole" data-f="name" value="${escAttr(x.name)}" placeholder="название">
                    <button class="menu_button" data-move="-1" title="Выше" ${i ? "" : "disabled"}>↑</button>
                    <button class="menu_button" data-move="1" title="Ниже" ${i < scales.length - 1 ? "" : "disabled"}>↓</button>
                    <button class="menu_button" data-del title="Удалить">🗑️</button>
                </div>
                <input type="text" class="text_pole" data-f="group" value="${escAttr(x.group)}" list="stk-review-group-names" placeholder="группа">
                <input type="text" class="text_pole" data-f="hint" value="${escAttr(x.hint)}" placeholder="пояснение для модели; {{user}} подставится">
            </div>`).join("");
    }

    const editor = document.getElementById("stk-review-editor-list");
    editor.addEventListener("input", (e) => {
        const f = e.target.dataset.f;
        if (!f) return;
        const item = scales.find((x) => x.id === e.target.closest(".stk-review-edit").dataset.id);
        if (!item) return;
        item[f] = e.target.value;
        if (f === "name" && !item.name.trim()) return;   // пустое название не сохраняем
        saveSoon();
    });
    // Группа и название перерисовывают ползунки, когда поле отпущено: иначе фокус прыгает.
    editor.addEventListener("change", (e) => {
        if (!e.target.dataset.f) return;
        scales = normalizeScales(scales);
        renderGroups();
        renderEditor();
    });
    editor.addEventListener("click", async (e) => {
        const btn = e.target.closest("button");
        if (!btn) return;
        const id = btn.closest(".stk-review-edit").dataset.id;
        const i = scales.findIndex((x) => x.id === id);
        if (i < 0) return;
        if (btn.dataset.move) {
            const j = i + Number(btn.dataset.move);
            if (j < 0 || j >= scales.length) return;
            [scales[i], scales[j]] = [scales[j], scales[i]];
        } else if (btn.hasAttribute("data-del")) {
            if (!(await confirmDelete(scales[i]))) return;
            scales.splice(i, 1);
            delete values[id];
        }
        await saveScales();
        renderGroups();
        renderEditor();
    });
    document.getElementById("stk-review-add").addEventListener("click", async () => {
        const group = scales.at(-1)?.group || "Прочее";
        scales.push({ id: newScaleId(), name: "Новый ползунок", group, hint: "" });
        await saveScales();
        renderGroups();
        renderEditor();
        const inputs = editor.querySelectorAll('[data-f="name"]');
        inputs[inputs.length - 1]?.focus();
        inputs[inputs.length - 1]?.select();
    });

    renderGroups();
    renderEditor();
}

async function confirmDelete(item) {
    const P = getPopupClass();
    const q = `Удалить ползунок «${escHtml(item.name || "без названия")}»? Старые оценки по нему останутся в чатах.`;
    if (!P) return window.confirm(q);
    const popup = new P.Popup(q, P.POPUP_TYPE.CONFIRM, "", { okButton: "Удалить", cancelButton: "Отмена" });
    return !!(await popup.show());
}

/** Оценки этого чата одним JSON-файлом. */
function exportRatings() {
    const ctx = getContext();
    const ratings = collectRatings(ctx.chat, EXTRA_KEY);
    if (!ratings.length) {
        toastr.info("Рецензия: в этом чате оценок пока нет");
        return;
    }
    const data = {
        chat: ctx.getCurrentChatId?.() || ctx.chatId || "",
        character: ctx.name2 || "",
        exportedAt: new Date().toISOString(),
        scales: Object.fromEntries(scales.map((x) => [x.id, { name: x.name, group: x.group, hint: x.hint }])),
        ratings,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `ratings - ${String(data.chat || "chat").replace(/[\\/:*?"<>|]/g, "_")}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toastr.success(`Рецензия: выгружено оценок — ${ratings.length}`);
}

function debounce(fn, ms) {
    let t = null;
    return (...args) => {
        clearTimeout(t);
        t = setTimeout(() => fn(...args), ms);
    };
}

// ── Init ──

export function initReview() {
    S();
    addWandMenuItem(MENU_ITEM_ID, "fa-clipboard-check", "Рецензия", openReviewPopup);
    addRail();
    updateIndicator();

    if (eventSource && event_types) {
        if (event_types.CHAT_COMPLETION_PROMPT_READY) {
            eventSource.on(event_types.CHAT_COMPLETION_PROMPT_READY, (data) => onPromptReady(data));
        } else {
            console.error(`${TAG} CHAT_COMPLETION_PROMPT_READY not available!`);
        }
        if (event_types.MESSAGE_SENT) eventSource.on(event_types.MESSAGE_SENT, () => onMessageSent());
        if (event_types.MESSAGE_DELETED) eventSource.on(event_types.MESSAGE_DELETED, (n) => onMessageDeleted(n));
        eventSource.on(event_types.CHAT_CHANGED, () => onChatChanged());
    }
    console.log(`${TAG} Review module loaded`);
}
