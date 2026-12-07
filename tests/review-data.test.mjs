// Run: node --experimental-detect-module --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    STARTER_SCALES, DEFAULT_HEADER, VALUE_WORDS, normalizeScales, groupScales, clampValue, valueWord,
    movedScales, movedValues, isEmptyReview, buildBlock, textHash, ratingRecord, collectRatings,
} from "../review-data.js";

const scales = normalizeScales(STARTER_SCALES);

test("the starter set: 30 scales, unique ids, six groups in order, every one explained", () => {
    assert.equal(scales.length, 30);
    assert.equal(new Set(scales.map((s) => s.id)).size, 30);
    assert.deepEqual(groupScales(scales).map((g) => [g.group, g.items.length]), [
        ["Мир и события", 7], ["Персонажи", 9], ["Отношение к герою", 3], ["Письмо", 7], ["Точность", 2], ["Форма", 2],
    ]);
    assert.ok(scales.every((s) => s.name && s.hint));
});

test("normalizeScales drops broken items and repeated ids, fills an empty group", () => {
    const out = normalizeScales([
        { id: "a", name: " A ", group: "", hint: 5 },
        { id: "a", name: "dup" },
        { id: "", name: "no id" },
        { id: "b", name: "" },
        null,
    ]);
    assert.deepEqual(out, [{ id: "a", name: "A", group: "Прочее", hint: "5" }]);
    assert.deepEqual(normalizeScales("x"), []);
});

test("five words, and anything odd counts as normal", () => {
    assert.deepEqual([-2, -1, 0, 1, 2].map(valueWord), ["ужасно", "плохо", "нормально", "хорошо", "отлично"]);
    assert.equal(Object.keys(VALUE_WORDS).length, 5);
    assert.equal(clampValue(7), 2);
    assert.equal(clampValue(-9), -2);
    assert.equal(clampValue("abc"), 0);
    assert.equal(clampValue(undefined), 0);
});

test("only moved scales count, in the order of the set; unknown ids are ignored", () => {
    const values = { humor: 2, novelty: -1, ending: -2, tone: 0, gone: 2 };
    assert.deepEqual(movedScales(scales, values).map((x) => [x.scale.id, x.value]), [["ending", -2], ["novelty", -1], ["humor", 2]]);
    assert.deepEqual(movedValues(scales, values), { ending: -2, novelty: -1, humor: 2 });
});

test("a review is empty without a note and without a moved scale", () => {
    assert.equal(isEmptyReview(scales, {}), true);
    assert.equal(isEmptyReview(scales, { note: "   ", values: { tone: 0 } }), true);
    assert.equal(isEmptyReview(scales, { note: "скучно" }), false);
    assert.equal(isEmptyReview(scales, { values: { tone: 1 } }), false);
});

test("the block: header, rejected text, note, one line per moved scale, words only", () => {
    const block = buildBlock({
        rejected: "  Текст ответа.  ",
        note: "слишком предсказуемо",
        scales,
        values: { humor: 2, novelty: -1, ending: -2 },
    });
    assert.equal(block, [
        DEFAULT_HEADER,
        "Отклонённый вариант:\n«Текст ответа.»",
        "Замечание соавтора: слишком предсказуемо",
        "Оценки соавтора:\n" +
            "— Концовка: ужасно. Чем кончился ответ: событием или подачей мяча {{user}}\n" +
            "— Новизна: плохо. Не повторяет ли приёмы, жесты и шутки прошлых ответов\n" +
            "— Юмор: отлично. Смешно ли и к месту ли",
    ].join("\n\n"));
    assert.doesNotMatch(block.replace(DEFAULT_HEADER, ""), /\d/);
});

test("the block without the rejected text, without a note, without scales", () => {
    const noText = buildBlock({ header: "H", rejected: "старое", note: "n", scales, values: {}, showRejected: false });
    assert.equal(noText, "H\n\nЗамечание соавтора: n");
    assert.equal(buildBlock({ header: "H", rejected: "старое", scales, values: { tone: 1 } }), "H\n\nОтклонённый вариант:\n«старое»\n\nОценки соавтора:\n— Тон: хорошо. Совпадает ли с настроением сцены");
});

test("ratingRecord keeps moved values only, the note, and a fingerprint of the rated text", () => {
    const rec = ratingRecord({ scales, values: { humor: 1, tone: 0 }, note: " ok ", text: "abc", model: "m", preset: "p", at: 5, rewritten: true });
    assert.deepEqual(rec, { at: 5, values: { humor: 1 }, note: "ok", hash: textHash("abc"), model: "m", preset: "p", rewritten: true });
    assert.notEqual(textHash("abc"), textHash("abd"));
    assert.equal(textHash("abc"), textHash("abc"));
});

test("collectRatings reads ratings per swipe and drops the copy a new swipe inherited", () => {
    const rec = (text, extra = {}) => ({ at: 1, values: { humor: 2 }, note: "", hash: textHash(text), ...extra });
    const chat = [
        { is_user: true, mes: "hi" },
        {
            mes: "второй",
            swipe_id: 1,
            swipes: ["первый", "второй"],
            swipe_info: [
                { extra: { story_review: rec("первый") } },
                // a new swipe inherits the extra of the one before: same record, wrong text
                { extra: { story_review: rec("первый") } },
            ],
            extra: { story_review: rec("первый") },
        },
        { mes: "без свайпов", extra: { story_review: rec("без свайпов", { note: "n" }) } },
    ];
    const out = collectRatings(chat);
    assert.deepEqual(out.map((r) => [r.message, r.swipe, r.excerpt]), [[1, 0, "первый"], [2, 0, "без свайпов"]]);
    assert.equal(out[1].note, "n");
});
