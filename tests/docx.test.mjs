import test from "node:test";
import assert from "node:assert/strict";
import { crc32, zip, xmlText, sections, documentXml, lorebookDocx, docxFileName, entryMeta } from "../docx.js";

/** Names and contents of a stored zip, read back from its central directory. */
function unzip(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const end = bytes.length - 22;
    assert.equal(v.getUint32(end, true), 0x06054b50);
    const count = v.getUint16(end + 10, true);
    let at = v.getUint32(end + 16, true);
    const out = {};
    for (let i = 0; i < count; i++) {
        assert.equal(v.getUint32(at, true), 0x02014b50);
        const size = v.getUint32(at + 20, true);
        const nameLen = v.getUint16(at + 28, true);
        const offset = v.getUint32(at + 42, true);
        const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
        const localName = v.getUint16(offset + 26, true);
        const data = bytes.subarray(offset + 30 + localName, offset + 30 + localName + size);
        assert.equal(crc32(data), v.getUint32(at + 16, true), name);
        out[name] = new TextDecoder().decode(data);
        at += 46 + nameLen;
    }
    return out;
}

const book = {
    entries: {
        1: { uid: 1, comment: "Ник", content: "Бывший морпех.\nБруклин.\n\nВторой абзац\tс табом.", order: 100, constant: true, position: 0, stk_group: "g1" },
        2: { uid: 2, comment: "Старое", content: "Не нужно.", order: 100, disable: true, constant: true, position: 0 },
        3: { uid: 3, comment: "", content: "Без названия & <теги>.", order: 50, constant: false, key: ["клуб", "Авалон"], position: 0 },
        4: { uid: 4, comment: "Вечер в клубе", content: "Память.", order: 100, constant: true, position: 0, stmemorybooks: true },
        5: { uid: 5, comment: "Забытая память", content: "Выкл.", order: 100, constant: true, position: 0, stmemorybooks: true, disable: true },
    },
};

test("crc32 matches the standard check value", () => {
    assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("zip stores files that read back byte for byte", () => {
    const enc = new TextEncoder();
    const files = unzip(zip([{ name: "a.txt", data: enc.encode("один") }, { name: "dir/b.xml", data: enc.encode("<x/>") }]));
    assert.deepEqual(files, { "a.txt": "один", "dir/b.xml": "<x/>" });
});

test("xmlText escapes markup and drops characters XML forbids", () => {
    assert.equal(xmlText('a & b < c > "d"\u0001'), "a &amp; b &lt; c &gt; &quot;d&quot;");
});

test("sections keep enabled entries only, in groups, with memories last", () => {
    const secs = sections(book, [{ id: "g1", name: "Люди" }]);
    assert.deepEqual(secs.map((s) => [s.title, s.entries.map((e) => e.uid)]), [["Люди", [1]], ["Без группы", [3]], ["Воспоминания Memory Books", [4]]]);
    assert.deepEqual(sections(book).map((s) => s.title), ["Записи", "Воспоминания Memory Books"]);
    assert.deepEqual(sections({ entries: { 1: { uid: 1, disable: true } } }), []);
});

test("entryMeta shows number, priority, deviations and keys", () => {
    assert.equal(entryMeta(book.entries[1], false), "#1 · приоритет 100");
    const m = entryMeta(book.entries[3], false);
    assert.ok(m.startsWith("#3 · приоритет 50") && m.includes("⚠ срабатывает по ключевым словам") && m.endsWith("ключи: клуб, Авалон"));
    assert.ok(entryMeta(book.entries[4], true).includes("воспоминание Memory Books"));
});

test("documentXml has every enabled entry line by line, linked from the contents, and no disabled ones", () => {
    const x = documentXml("Мир", book, [], new Date(2026, 10, 12, 10, 0));
    assert.ok(x.includes("Лорбук «Мир»"));
    assert.ok(x.includes('<w:t xml:space="preserve">Бывший морпех.</w:t>') && x.includes('<w:t xml:space="preserve">Бруклин.</w:t>'));
    assert.ok(x.includes('<w:t xml:space="preserve">Второй абзац</w:t><w:tab/><w:t xml:space="preserve">с табом.</w:t>'));
    assert.ok(x.includes("Без названия &amp; &lt;теги&gt;.") && x.includes(">без названия<"));
    assert.ok(x.includes('w:anchor="e1"') && x.includes('w:name="e1"') && x.includes('w:name="e4"'));
    for (const gone of ["Старое", "Не нужно.", "Забытая память"]) assert.ok(!x.includes(gone), gone);
    assert.ok(x.includes("включённых записей: 3"));
});

test("lorebookDocx packs the parts Word needs", () => {
    const files = unzip(lorebookDocx("Мир", book));
    assert.deepEqual(Object.keys(files).sort(), ["[Content_Types].xml", "_rels/.rels", "word/_rels/document.xml.rels", "word/document.xml", "word/styles.xml"]);
    assert.ok(files["word/document.xml"].includes("Лорбук «Мир»"));
});

test("docxFileName keeps the name readable and safe", () => {
    assert.equal(docxFileName('Фишер: "и" Жизель?', new Date(2026, 10, 12)), "Фишер_ _и_ Жизель_ — 2026-11-12.docx");
});
