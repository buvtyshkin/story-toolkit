// ============================================================
//  Story Toolkit — Review: чистая логика, без Таверны и DOM
//
//  Набор ползунков, слова для оценок, отбор сдвинутых, сборка
//  блока для модели и запись оценки. Покрыто тестами
//  (tests/review-data.test.mjs).
// ============================================================

export const SCALES_FILE = "story-toolkit-review-scales.json";

/** Пять положений ползунка: от −2 до +2, по умолчанию 0 («нормально»). */
export const VALUE_WORDS = { "-2": "ужасно", "-1": "плохо", "0": "нормально", "1": "хорошо", "2": "отлично" };

export const DEFAULT_HEADER = "Соавтор прочитал твой вариант этого куска и вернул его с рецензией. В рассказ этот вариант не вошёл. Напиши кусок заново, а не правь старый: что отмечено как хорошее, сохрани по сути; что отмечено как плохое, сделай по-другому.";

const S = (id, group, name, hint) => ({ id, group, name, hint });
const WORLD = "Мир и события";
const PEOPLE = "Персонажи";
const HERO = "Отношение к герою";
const WRITING = "Письмо";
const ACCURACY = "Точность";
const FORM = "Форма";

/** Стартовый набор. id постоянные: по ним хранятся оценки в чате. */
export const STARTER_SCALES = [
    S("surprise", WORLD, "Неожиданность", "Случилось ли что-то, чего соавтор не ждал"),
    S("world_initiative", WORLD, "Инициатива мира", "Происходит ли что-нибудь само, без хода {{user}}"),
    S("resistance", WORLD, "Сопротивление", "Встречает ли заявка {{user}} препятствие, цену или отказ"),
    S("consequences", WORLD, "Последствия", "Срабатывает ли то, что было заведено раньше"),
    S("scene_motion", WORLD, "Движение сцены", "Сдвинулась ситуация или топчется на месте"),
    S("plausibility", WORLD, "Правдоподобие", "Бывает ли так в жизни"),
    S("ending", WORLD, "Концовка", "Чем кончился ответ: событием или подачей мяча {{user}}"),

    S("own_life", PEOPLE, "Своя жизнь", "Заняты ли люди своими делами, а не только {{user}}"),
    S("own_will", PEOPLE, "Своя воля", "Хотят ли своего, спорят ли, остаются ли при своём"),
    S("in_character", PEOPLE, "Верность характеру", "Похож ли человек на себя из карточки и на реального"),
    S("distinct_voices", PEOPLE, "Разные голоса", "Отличаются ли люди друг от друга речью и поведением"),
    S("depth", PEOPLE, "Глубина", "Есть ли у персонажа что-то кроме одного повторяющегося гэга"),
    S("thoughts", PEOPLE, "Мысли", "Живые ли они и о разном ли, а не только о {{user}}"),
    S("words_silence", PEOPLE, "Слова и молчание", "Говорит ли человек вслух то, что пора сказать"),
    S("feelings_measure", PEOPLE, "Чувства по мерке", "Соразмерны ли слёзы, восторги и темп близости"),
    S("background_people", PEOPLE, "Второй план", "Живые ли эпизодические люди, или это публика"),

    S("hero_sober", HERO, "Трезвость к герою", "Обходится ли ответ без восхищения {{user}} и рецензий на него"),
    S("hero_fallible", HERO, "Герой не всегда прав", "Могут ли слова {{user}} не попасть, задеть, быть не поняты"),
    S("hero_intact", HERO, "Герой цел", "Не дописано ли за {{user}} лишнего: мыслей, решений, жестов"),

    S("prose", WRITING, "Литературность", "Хороша ли проза сама по себе"),
    S("fresh_language", WRITING, "Свежесть языка", "Нет ли штампов и машинных оборотов"),
    S("novelty", WRITING, "Новизна", "Не повторяет ли приёмы, жесты и шутки прошлых ответов"),
    S("dialogue", WRITING, "Диалоги", "Звучит ли речь как живая"),
    S("humor", WRITING, "Юмор", "Смешно ли и к месту ли"),
    S("details", WRITING, "Детали", "Конкретны ли они и зримы"),
    S("tone", WRITING, "Тон", "Совпадает ли с настроением сцены"),

    S("memory", ACCURACY, "Память", "Помнит ли факты чата и лора"),
    S("logic", ACCURACY, "Логика", "Сходятся ли время, место и кто что знает"),

    S("brevity", FORM, "Краткость", "Не раздут ли ответ"),
    S("pace", FORM, "Темп", "Не затянуто ли и не скомкано ли"),
];

export function newScaleId() {
    return "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/** Ползунок из файла: всё приводится к строкам, без id или названия — выбрасывается. */
export function normalizeScales(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const x of list) {
        const id = String(x?.id ?? "").trim();
        const name = String(x?.name ?? "").trim();
        if (!id || !name || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, name, group: String(x?.group ?? "").trim() || "Прочее", hint: String(x?.hint ?? "").trim() });
    }
    return out;
}

/** Группы в порядке первого появления в наборе, внутри — порядок набора. */
export function groupScales(scales) {
    const groups = new Map();
    for (const s of scales) {
        if (!groups.has(s.group)) groups.set(s.group, []);
        groups.get(s.group).push(s);
    }
    return [...groups].map(([group, items]) => ({ group, items }));
}

/** Значение ползунка: целое от −2 до +2, всё прочее — 0. */
export function clampValue(v) {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.max(-2, Math.min(2, n)) : 0;
}

export function valueWord(v) {
    return VALUE_WORDS[String(clampValue(v))];
}

/** Сдвинутые ползунки в порядке набора. «Нормально» и ползунки, которых нет в наборе, не попадают. */
export function movedScales(scales, values = {}) {
    return scales
        .map((scale) => ({ scale, value: clampValue(values[scale.id]) }))
        .filter((x) => x.value !== 0);
}

/** Только сдвинутые значения: id → −2…+2. */
export function movedValues(scales, values = {}) {
    return Object.fromEntries(movedScales(scales, values).map((x) => [x.scale.id, x.value]));
}

export function isEmptyReview(scales, { note = "", values = {} } = {}) {
    return !String(note).trim() && !movedScales(scales, values).length;
}

/**
 * Блок для модели: шапка, отклонённый вариант, замечание, оценки словами.
 * Никаких цифр от модуля. Макросы ({{user}}) подставляет вызывающий.
 */
export function buildBlock({ header = DEFAULT_HEADER, rejected = "", note = "", scales = [], values = {}, showRejected = true }) {
    const parts = [];
    if (String(header).trim()) parts.push(String(header).trim());
    if (showRejected && String(rejected).trim()) parts.push(`Отклонённый вариант:\n«${String(rejected).trim()}»`);
    if (String(note).trim()) parts.push(`Замечание соавтора: ${String(note).trim()}`);
    const moved = movedScales(scales, values);
    if (moved.length) {
        parts.push("Оценки соавтора:\n" + moved.map(({ scale, value }) =>
            `— ${scale.name}: ${valueWord(value)}.${scale.hint ? ` ${scale.hint}` : ""}`).join("\n"));
    }
    return parts.join("\n\n");
}

/** Короткий отпечаток текста: оценка лежит у свайпа, и по отпечатку видно, что свайп тот же. */
export function textHash(text) {
    let h = 2166136261;
    const s = String(text ?? "");
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36) + ":" + s.length;
}

/** Запись оценки для данных сообщения. */
export function ratingRecord({ scales, values, note = "", text = "", model = "", preset = "", at = Date.now(), rewritten = false }) {
    const rec = { at, values: movedValues(scales, values), note: String(note).trim(), hash: textHash(text) };
    if (model) rec.model = model;
    if (preset) rec.preset = preset;
    if (rewritten) rec.rewritten = true;
    return rec;
}

/**
 * Оценки чата для экспорта. chat — сообщения Таверны. Оценка берётся у свайпа, только если
 * отпечаток совпадает с его текстом: новый свайп наследует extra предыдущего, и унаследованная
 * чужая оценка так отсеивается.
 */
export function collectRatings(chat, key = "story_review") {
    const out = [];
    (chat || []).forEach((mes, index) => {
        if (!mes || mes.is_user || mes.is_system) return;
        const swipes = Array.isArray(mes.swipes) && mes.swipes.length ? mes.swipes : [mes.mes];
        swipes.forEach((text, swipe) => {
            const info = Array.isArray(mes.swipe_info) ? mes.swipe_info[swipe] : null;
            const fallback = swipe === (mes.swipe_id ?? 0) ? mes.extra?.[key] : null;
            const rec = info?.extra?.[key] ?? fallback;
            if (!rec || rec.hash !== textHash(text)) return;
            out.push({ message: index, swipe, ...rec, excerpt: String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 160) });
        });
    });
    return out;
}
