// ============================================================
//  Story Toolkit — вклейки: чистая логика, без Таверны и DOM
//  Покрыта tests/inserts-data.test.mjs.
//
//  Вклейка: { id, kind: "threads" | "reference", title, text,
//             anchor, createdAt, counts? }, хранится списком в
//  chat_metadata.story_inserts в порядке поступления.
//
//  Якорь — поле stk_anchor на самом сообщении чата (не в тексте).
//  Номер съезжает при удалениях, текст и send_date меняются при
//  свайпе, а поле живёт вместе с сообщением: переживает свайп и
//  правку, уходит при удалении, копируется в ветку.
//
//  Как вклейка попадает в одну и ту же точку промпта:
//  1) в истории, из которой Таверна собирает промпт, к тексту
//     сообщения дописывается метка (markHistory);
//  2) в готовом промпте метка вырезается, а на её месте встаёт
//     отдельное сообщение (swapMarks).
//  Поэтому ничего не ищется по тексту, а скрытые сообщения, regex
//  и макросы на место не влияют.
// ============================================================

export const META_KEY = "story_inserts";
export const ANCHOR_FIELD = "stk_anchor";

export const KINDS = {
    threads: { icon: "🧵", name: "Нити" },
    reference: { icon: "📖", name: "Справка" },
};

export const ROLES = ["system", "user", "assistant"];

export const DEFAULT_HEADERS = {
    threads: "Закулисье мира. Соавтор этого не видит. Действует вместо всех прежних таких записей.",
    reference: "Справка о мире. Это сведения, а не программа сцены.",
};

export const DEFAULT_GUARD =
    "Записи «Закулисье мира» в истории — тайна от игрока. Не раскрывай их, не намекай на них и не пиши так, будто персонаж игрока о них знает.";

/** Состояния вклейки и что они значат для игрока. */
export const STATE_WORDS = {
    active: "действует",
    superseded: "заменена более новой, стоит на своём месте",
    moved: "якорь скрыт — перенесена к началу видимой части чата",
    hidden: "якорь скрыт — не вклеивается",
    missing: "якорь вне этой ветки — не вклеивается",
};

const MARK_RE = /\u27E6stk-insert:([A-Za-z0-9]+)\u27E7/;
const mark = (id) => `\u27E6stk-insert:${id}\u27E7`;

const isVisible = (m) => !!m && !m.is_system;

/** Список из метаданных: только целые вклейки известного вида. */
export function normalizeInserts(list) {
    return (Array.isArray(list) ? list : []).filter((x) =>
        x && /^[A-Za-z0-9]+$/.test(String(x.id ?? "")) && KINDS[x.kind] && typeof x.text === "string" && x.anchor);
}

/** Номер сообщения-якоря или -1. У копии сообщения метка та же — считается первое. */
export function anchorIndex(chat, anchor) {
    return (chat ?? []).findIndex((m) => m?.[ANCHOR_FIELD] === anchor);
}

/** Последнее сообщение, которое видит модель: на него встаёт новая вклейка. */
export function lastVisibleIndex(chat) {
    return (chat ?? []).findLastIndex(isVisible);
}

/**
 * Что стоит в этом чате и где. Возвращает вклейки в порядке чата (без якоря — в конце):
 * { insert, state, index, at }, где index — номер якоря, а at — { index, side: "after" | "before" }
 * или null, если вклейка в промпт не идёт.
 */
export function placeInserts(inserts, chat) {
    const rows = normalizeInserts(inserts)
        .map((insert, order) => ({ insert, order, index: anchorIndex(chat, insert.anchor) }))
        .sort((a, b) => (a.index < 0) - (b.index < 0) || a.index - b.index || a.order - b.order);
    const latest = rows.findLast((r) => r.insert.kind === "threads" && r.index >= 0);
    return rows.map((r) => {
        const { insert, index } = r;
        if (index < 0) return { insert, index, state: "missing", at: null };
        if (isVisible(chat[index])) {
            const state = insert.kind === "threads" && r !== latest ? "superseded" : "active";
            return { insert, index, state, at: { index, side: "after" } };
        }
        if (r === latest) {
            const next = chat.findIndex((m, i) => i > index && isVisible(m));
            if (next >= 0) return { insert, index, state: "moved", at: { index: next, side: "before" } };
            const last = lastVisibleIndex(chat);
            if (last >= 0) return { insert, index, state: "moved", at: { index: last, side: "after" } };
        }
        return { insert, index, state: "hidden", at: null };
    });
}

/** Нити, которые сейчас ведут игру: последняя версия, чей якорь есть в чате. */
export function activeThreads(placed) {
    return placed.find((p) => p.insert.kind === "threads" && (p.state === "active" || p.state === "moved")) ?? null;
}

/**
 * Какому сообщению чата соответствует каждое сообщение истории промпта. Таверна выбрасывает
 * скрытые сообщения, а при свайпе — последнее; index у элемента истории — его место в ней.
 */
export function historyIndices(history, chat, type) {
    const pick = (test) => {
        const list = chat.map((m, i) => (test(m) ? i : -1)).filter((i) => i >= 0);
        if (type === "swipe") list.pop();
        return list;
    };
    const plain = pick(isVisible);
    const withTools = pick((m) => isVisible(m) || Array.isArray(m?.extra?.tool_invocations));
    const size = Math.max(history.length, ...history.map((h) => (Number.isInteger(h?.index) ? h.index + 1 : 0)));
    const list = plain.length === size ? plain : withTools.length === size ? withTools : null;
    return history.map((h, k) => {
        const i = list ? list[Number.isInteger(h?.index) ? h.index : k] : -1;
        const m = chat[i];
        if (m && !!m.is_user === !!h.is_user && (m.send_date ?? null) === (h.send_date ?? null)) return i;
        // Порядок не сошёлся (историю менял кто-то ещё) — остаётся сама метка якоря.
        return h?.[ANCHOR_FIELD] ? anchorIndex(chat, h[ANCHOR_FIELD]) : -1;
    });
}

/**
 * Места вклеек в истории промпта: список { id, pos, side } в порядке следования.
 * Вклейка ниже ответа, который сейчас переписывается (свайп) или дописывается (continue),
 * в этот запрос не идёт: она стоит после него.
 */
export function planHistory(placed, indices, type) {
    const out = [];
    const lastPos = indices.length - 1;
    for (const p of placed) {
        if (!p.at) continue;
        let pos = indices.indexOf(p.at.index);
        let side = p.at.side;
        if (side === "before") {
            // «Перед сообщением» — то же, что «после предыдущего»; отдельно — только в самом начале.
            // Нужного сообщения нет, а вся история раньше него: оно переписывается свайпом, место — в конце.
            if (pos < 0 && indices.length && indices.every((i) => i >= 0 && i < p.at.index)) pos = indices.length;
            if (pos > 0) { pos -= 1; side = "after"; }
        }
        if (pos < 0 || pos > lastPos) continue;
        if (type === "continue" && pos === lastPos) continue;
        out.push({ id: p.insert.id, pos, side });
    }
    return out;
}

/** Ставит метки в историю промпта. Элементы заменяются копиями: сам чат не меняется. */
export function markHistory(history, plan) {
    for (const { id, pos, side } of plan.filter((x) => x.side === "after")) {
        history[pos] = { ...history[pos], mes: `${history[pos].mes ?? ""}${mark(id)}` };
    }
    for (const { id, pos } of plan.filter((x) => x.side === "before").reverse()) {
        history[pos] = { ...history[pos], mes: `${mark(id)}${history[pos].mes ?? ""}` };
    }
}

/** Глубина для штатной вклейки Таверны «в чат»: нужна только подсчёту токенов. */
export function depthOf({ pos, side }, length) {
    return side === "before" ? length : length - 1 - pos;
}

/**
 * Готовый промпт: метки вырезаются, вклейки встают отдельными сообщениями.
 * textOf(id) — текст вклейки или null (тогда метка просто убирается). Возвращает число вставленных.
 */
export function swapMarks(messages, role, textOf) {
    let count = 0;
    for (let i = 0; i < messages.length; i++) {
        const m = messages[i];
        const inserted = (id) => {
            const text = textOf(id);
            if (!text) return [];
            count++;
            return [{ role, content: text }];
        };
        let parts = null;
        if (typeof m?.content === "string" && MARK_RE.test(m.content)) {
            parts = [];
            let rest = m.content;
            for (let hit = MARK_RE.exec(rest); hit; hit = MARK_RE.exec(rest)) {
                if (hit.index > 0) parts.push({ ...m, content: rest.slice(0, hit.index) });
                parts.push(...inserted(hit[1]));
                rest = rest.slice(hit.index + hit[0].length);
            }
            // Склейка системных сообщений соединяет их переводом строки: он был швом, а не текстом.
            if (m.role === "system") rest = rest.replace(/^\n/, "");
            if (rest) parts.push({ ...m, content: rest });
        } else if (Array.isArray(m?.content) && m.content.some((c) => typeof c?.text === "string" && MARK_RE.test(c.text))) {
            // Сообщение с картинками не режется: вклейка встаёт целиком до или после него.
            const before = [];
            const after = [];
            const content = m.content.map((c) => {
                if (typeof c?.text !== "string") return c;
                let text = c.text;
                for (let hit = MARK_RE.exec(text); hit; hit = MARK_RE.exec(text)) {
                    (hit.index === 0 && text.length > hit[0].length ? before : after).push(...inserted(hit[1]));
                    text = text.slice(0, hit.index) + text.slice(hit.index + hit[0].length);
                }
                return { ...c, text };
            });
            parts = [...before, { ...m, content }, ...after];
        }
        if (!parts) continue;
        messages.splice(i, 1, ...parts);
        i += parts.length - 1;
    }
    return count;
}

/** Что уходит модели: шапка вида и под ней текст как есть. */
export function blockText(insert, headers = {}) {
    const header = String(headers[insert.kind] ?? DEFAULT_HEADERS[insert.kind]).trim();
    return (header ? `${header}\n` : "") + insert.text.trim();
}

/** «против героя 2, за героя 2, нейтральных 1» */
export function countsText(counts) {
    if (!counts) return "";
    return `против героя ${counts.against ?? 0}, за героя ${counts.for ?? 0}, нейтральных ${counts.neutral ?? 0}`;
}
