import test from "node:test";
import assert from "node:assert/strict";
import {
    normalizeInserts, anchorIndex, placeInserts, activeThreads, historyIndices, planHistory, markHistory, swapMarks,
    depthOf, blockText, countsText, DEFAULT_HEADERS,
} from "../inserts-data.js";

/** Чат из n сообщений: чётные — персонаж, нечётные — игрок; marks: номер → якорь. */
const makeChat = (n, marks = {}, hidden = []) => Array.from({ length: n }, (_, i) => ({
    mes: `m${i}`, is_user: i % 2 === 1, is_system: hidden.includes(i), send_date: `d${i}`,
    ...(marks[i] ? { stk_anchor: marks[i] } : {}),
}));
const ref = (id, anchor) => ({ id, kind: "reference", title: id, text: `ref ${id}`, anchor });
const thr = (id, anchor) => ({ id, kind: "threads", title: id, text: `thr ${id}`, anchor });
const states = (placed) => Object.fromEntries(placed.map((p) => [p.insert.id, p.state]));

/** Как Таверна: история без скрытых, при свайпе — без последнего; затем метки и замена. */
function build(inserts, chat, type = "normal", role = "system") {
    let history = chat.filter((m) => !m.is_system);
    if (type === "swipe") history.pop();
    history = history.map((m, index) => ({ ...m, index }));
    const placed = placeInserts(inserts, chat);
    markHistory(history, planHistory(placed, historyIndices(history, chat, type), type));
    const messages = history.map((h) => ({ role: h.is_user ? "user" : "assistant", content: h.mes }));
    swapMarks(messages, role, (id) => inserts.find((x) => x.id === id)?.text);
    return messages.map((m) => m.content);
}

test("normalizeInserts drops broken rows", () => {
    assert.equal(normalizeInserts(undefined).length, 0);
    assert.deepEqual(normalizeInserts([null, { id: "a" }, { ...ref("ok", "x") }, { ...ref("b-d", "x") }, { ...ref("c", "x"), kind: "zzz" }]).map((x) => x.id), ["ok"]);
});

test("an insert stands right after its anchor and stays there as the chat grows", () => {
    const inserts = [ref("r1", "x")];
    const short = build(inserts, makeChat(11, { 10: "x" }));
    const long = build(inserts, makeChat(17, { 10: "x" }));
    assert.equal(short.indexOf("ref r1"), 11);
    assert.deepEqual(long.slice(0, short.length), short);
});

test("several inserts on one anchor keep the order of arrival", () => {
    assert.deepEqual(build([ref("r1", "x"), thr("t1", "x"), ref("r2", "x")], makeChat(3, { 1: "x" })), ["m0", "m1", "ref r1", "thr t1", "ref r2", "m2"]);
});

test("every visible version of threads stays; only the last one is active", () => {
    const inserts = [thr("t1", "a"), thr("t2", "b")];
    const chat = makeChat(9, { 2: "a", 6: "b" });
    const placed = placeInserts(inserts, chat);
    assert.deepEqual(states(placed), { t1: "superseded", t2: "active" });
    assert.equal(activeThreads(placed).insert.id, "t2");
    assert.deepEqual(build(inserts, chat), ["m0", "m1", "m2", "thr t1", "m3", "m4", "m5", "m6", "thr t2", "m7", "m8"]);
});

test("a branch before the second version: the first one is active again", () => {
    const placed = placeInserts([thr("t1", "a"), thr("t2", "b")], makeChat(5, { 2: "a" }));
    assert.deepEqual(states(placed), { t1: "active", t2: "missing" });
    assert.equal(activeThreads(placed).insert.id, "t1");
});

test("hidden anchor: a reference is left out and comes back, other places do not shift", () => {
    const inserts = [ref("r1", "a"), thr("t1", "b")];
    assert.deepEqual(build(inserts, makeChat(8, { 2: "a", 5: "b" }, [1, 2])), ["m0", "m3", "m4", "m5", "thr t1", "m6", "m7"]);
    assert.equal(build(inserts, makeChat(8, { 2: "a", 5: "b" })).indexOf("ref r1"), 3);
});

test("all versions hidden: the last one stands before the first visible message", () => {
    const inserts = [thr("t1", "a"), thr("t2", "b")];
    const chat = makeChat(8, { 1: "a", 3: "b" }, [0, 1, 2, 3, 4]);
    assert.deepEqual(states(placeInserts(inserts, chat)), { t1: "hidden", t2: "moved" });
    assert.deepEqual(build(inserts, chat), ["thr t2", "m5", "m6", "m7"]);
});

test("a moved version stays below older visible ones", () => {
    const inserts = [thr("t1", "a"), thr("t2", "b")];
    assert.deepEqual(build(inserts, makeChat(8, { 1: "a", 4: "b" }, [3, 4, 5])), ["m0", "m1", "thr t1", "m2", "thr t2", "m6", "m7"]);
});

test("swiping the anchor leaves the insert out of that request only", () => {
    const inserts = [thr("t1", "a"), thr("t2", "b")];
    const chat = makeChat(7, { 2: "a", 6: "b" });
    assert.deepEqual(build(inserts, chat, "swipe"), ["m0", "m1", "m2", "thr t1", "m3", "m4", "m5"]);
    assert.ok(build(inserts, makeChat(9, { 2: "a", 6: "b" })).includes("thr t2"));
});

test("continue: no mark on the message being continued, all others stay", () => {
    const inserts = [thr("t1", "a"), thr("t2", "b")];
    const chat = makeChat(7, { 2: "a", 6: "b" });
    const out = build(inserts, chat, "continue");
    assert.equal(out.at(-1), "m6");
    assert.ok(out.includes("thr t1") && !out.includes("thr t2"));
});

test("swiping the only visible message: moved threads go after what is left, or nowhere", () => {
    const inserts = [thr("t1", "a")];
    assert.deepEqual(build(inserts, makeChat(6, { 2: "a" }, [1, 2, 3, 4]), "swipe"), ["m0", "thr t1"]);
    assert.deepEqual(build(inserts, makeChat(6, { 2: "a" }, [0, 1, 2, 3, 4]), "swipe"), []);
});

test("history changed by someone else: anchors still work, moved threads are not misplaced", () => {
    const chat = makeChat(6, { 2: "a" });
    const history = chat.filter((m) => !m.is_system).map((m, index) => ({ ...m, index }));
    history.splice(1, 0, { mes: "чужое", is_user: false });
    assert.equal(historyIndices(history, chat, "normal")[3], 2);
    const hidden = makeChat(6, { 2: "a" }, [0, 1, 2]);
    const h2 = [{ mes: "чужое", is_user: false }, ...hidden.filter((m) => !m.is_system).map((m, index) => ({ ...m, index }))];
    assert.deepEqual(planHistory(placeInserts([thr("t1", "a")], hidden), historyIndices(h2, hidden, "normal"), "normal"), []);
});

test("markHistory copies the items: the chat itself keeps its text", () => {
    const chat = makeChat(3, { 1: "x" });
    const history = [...chat];
    markHistory(history, [{ id: "r1", pos: 1, side: "after" }]);
    assert.equal(chat[1].mes, "m1");
    assert.ok(history[1].mes.startsWith("m1") && history[1].mes !== "m1");
});

test("anchorIndex takes the first copy", () => {
    assert.equal(anchorIndex(makeChat(5, { 1: "x", 4: "x" }), "x"), 1);
    assert.equal(anchorIndex([], "x"), -1);
});

test("swapMarks: squashed system text is split, pictures stay whole, unknown marks vanish", () => {
    const marked = [{ mes: "рассказчик" }];
    markHistory(marked, [{ id: "r1", pos: 0, side: "after" }]);
    const squashed = [{ role: "system", content: `до\n${marked[0].mes}\nхвост` }];
    assert.equal(swapMarks(squashed, "user", () => "СПРАВКА"), 1);
    assert.deepEqual(squashed, [{ role: "system", content: "до\nрассказчик" }, { role: "user", content: "СПРАВКА" }, { role: "system", content: "хвост" }]);

    const image = { type: "image_url", image_url: { url: "data:" } };
    const media = [{ role: "user", content: [{ type: "text", text: marked[0].mes }, image] }];
    swapMarks(media, "system", () => "СПРАВКА");
    assert.deepEqual(media, [{ role: "user", content: [{ type: "text", text: "рассказчик" }, image] }, { role: "system", content: "СПРАВКА" }]);

    const gone = [{ role: "assistant", content: marked[0].mes }];
    assert.equal(swapMarks(gone, "system", () => null), 0);
    assert.deepEqual(gone, [{ role: "assistant", content: "рассказчик" }]);
});

test("depthOf matches Tavern's counting from the end", () => {
    assert.equal(depthOf({ pos: 9, side: "after" }, 10), 0);
    assert.equal(depthOf({ pos: 3, side: "after" }, 10), 6);
    assert.equal(depthOf({ pos: 0, side: "before" }, 10), 10);
});

test("blockText: header of the kind, then the text; nothing else is added", () => {
    assert.equal(blockText({ kind: "reference", text: " Текст. \n" }), `${DEFAULT_HEADERS.reference}\nТекст.`);
    assert.equal(blockText({ kind: "threads", text: "Нить" }, { threads: "" }), "Нить");
    assert.equal(countsText({ against: 2, for: 2, neutral: 1 }), "против героя 2, за героя 2, нейтральных 1");
});
