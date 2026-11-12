// ============================================================
//  Story Toolkit — a lorebook as a Word document (.docx)
//
//  For reading and editing by hand: enabled entries only, in groups
//  as in the Lorebooks window, each with its title, number and priority,
//  then its text line by line, so a copy from Word pastes back
//  into SillyTavern with the same line breaks. Memory Books
//  memories come last. A contents list at the top links to every
//  entry. No library: the file is a plain zip of a few XML parts.
// ============================================================

import { splitEntries, groupEntries, sortEntries, deviations } from "./lore-data.js";

// ── zip (stored, no compression) ──

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();

export function crc32(bytes) {
    let c = 0xffffffff;
    for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

/** files: [{ name, data: Uint8Array }] → the zip as one Uint8Array. */
export function zip(files) {
    const enc = new TextEncoder();
    const local = [];
    const central = [];
    let offset = 0;
    for (const f of files) {
        const name = enc.encode(f.name);
        const crc = crc32(f.data);
        const head = new DataView(new ArrayBuffer(30));
        head.setUint32(0, 0x04034b50, true);
        head.setUint16(4, 20, true);
        head.setUint16(6, 0x0800, true); // names are UTF-8
        head.setUint32(14, crc, true);
        head.setUint32(18, f.data.length, true);
        head.setUint32(22, f.data.length, true);
        head.setUint16(26, name.length, true);
        local.push(new Uint8Array(head.buffer), name, f.data);
        const dir = new DataView(new ArrayBuffer(46));
        dir.setUint32(0, 0x02014b50, true);
        dir.setUint16(4, 20, true);
        dir.setUint16(6, 20, true);
        dir.setUint16(8, 0x0800, true);
        dir.setUint32(16, crc, true);
        dir.setUint32(20, f.data.length, true);
        dir.setUint32(24, f.data.length, true);
        dir.setUint16(28, name.length, true);
        dir.setUint32(42, offset, true);
        central.push(new Uint8Array(dir.buffer), name);
        offset += 30 + name.length + f.data.length;
    }
    const dirSize = central.reduce((n, p) => n + p.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, dirSize, true);
    end.setUint32(16, offset, true);
    const parts = [...local, ...central, new Uint8Array(end.buffer)];
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
}

// ── WordprocessingML ──

/** Text safe for XML: escaped, and without control characters XML forbids. */
export function xmlText(s) {
    return String(s ?? "")
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function run(text, props = "") {
    const pieces = String(text).split("\t").map((t) => `<w:t xml:space="preserve">${xmlText(t)}</w:t>`);
    return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}${pieces.join("<w:tab/>")}</w:r>`;
}

function para(content, style = "", extra = "") {
    const pPr = style || extra ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${extra}</w:pPr>` : "";
    return `<w:p>${pPr}${content}</w:p>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:sz w:val="22"/><w:lang w:val="ru-RU"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="80"/></w:pPr><w:rPr><w:sz w:val="40"/><w:b/><w:color w:val="1F3864"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:color w:val="666666"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:pageBreakBefore/><w:spacing w:before="0" w:after="160"/><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="4" w:color="2E74B5"/></w:pBdr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="2E74B5"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="40"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/><w:color w:val="1F3864"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="EntryMeta"><w:name w:val="Entry meta"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:after="120"/></w:pPr><w:rPr><w:sz w:val="18"/><w:color w:val="808080"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="EntryText"><w:name w:val="Entry text"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="BDD7EE"/></w:pBdr><w:ind w:left="200"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="TocLine"><w:name w:val="Contents line"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="20"/><w:ind w:left="240"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="TocGroup"><w:name w:val="Contents group"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="160" w:after="40"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/></w:rPr></w:style>
</w:styles>`;

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

const DOC_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

function entryTitle(e) {
    return String(e.comment || "").trim() || "без названия";
}

/** The grey line under an entry's title: what the Lorebooks window shows beside it. */
export function entryMeta(e, memory) {
    const parts = [`#${e.uid}`, `приоритет ${e.order ?? 100}`];
    if (memory) parts.push("воспоминание Memory Books");
    for (const d of deviations(e)) parts.push(`⚠ ${d}`);
    const keys = [...(e.key || []), ...(e.keysecondary || [])].filter(Boolean);
    if (keys.length && !e.constant) parts.push(`ключи: ${keys.join(", ")}`);
    return parts.join(" · ");
}

/** Enabled entries in the order of the Lorebooks window: groups, ungrouped, then memories. */
export function sections(data, groups = []) {
    const split = splitEntries(data);
    const regular = split.regular.filter((e) => !e.disable);
    const memories = split.memories.filter((e) => !e.disable);
    const out = groups.length
        ? groupEntries(regular, groups).map(({ group, entries }) => ({ title: group ? group.name : "Без группы", entries, memory: false }))
        : [{ title: "Записи", entries: sortEntries(regular), memory: false }];
    if (memories.length) out.push({ title: "Воспоминания Memory Books", entries: sortEntries(memories), memory: true });
    return out.filter((s) => s.entries.length);
}

export function documentXml(book, data, groups = [], date = new Date()) {
    const secs = sections(data, groups);
    const total = secs.reduce((n, s) => n + s.entries.length, 0);
    const stamp = date.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
    const body = [
        para(run(`Лорбук «${book}»`), "Title"),
        para(run(`Выгружен ${stamp} · включённых записей: ${total}, выключенные не выгружаются. Каждая запись — заголовок, серая строка с номером и приоритетом, затем текст. Текст записи можно копировать отсюда обратно в SillyTavern как есть.`), "Subtitle"),
        para(run("Оглавление", "<w:b/><w:sz w:val=\"26\"/>")),
    ];
    let mark = 0;
    for (const s of secs) {
        body.push(para(run(`${s.title} (${s.entries.length})`), "TocGroup"));
        for (const e of s.entries) {
            body.push(para(`<w:hyperlink w:anchor="e${e.uid}" w:history="1">${run(`${entryTitle(e)}`, '<w:rStyle w:val="Hyperlink"/>')}</w:hyperlink>`, "TocLine"));
        }
    }
    for (const s of secs) {
        body.push(para(run(`${s.title} (${s.entries.length})`), "Heading1"));
        for (const e of s.entries) {
            const id = mark++;
            body.push(para(`<w:bookmarkStart w:id="${id}" w:name="e${e.uid}"/>${run(entryTitle(e))}<w:bookmarkEnd w:id="${id}"/>`, "Heading2"));
            body.push(para(run(entryMeta(e, s.memory)), "EntryMeta"));
            const lines = String(e.content ?? "").replace(/\r\n?/g, "\n").split("\n");
            for (const line of lines) body.push(para(line ? run(line) : "", "EntryText"));
        }
    }
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body.join("")}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`;
}

/** The whole .docx for one lorebook. groups: the Lorebooks window's group list. */
export function lorebookDocx(book, data, groups = [], date = new Date()) {
    const enc = new TextEncoder();
    return zip([
        { name: "[Content_Types].xml", data: enc.encode(CONTENT_TYPES) },
        { name: "_rels/.rels", data: enc.encode(ROOT_RELS) },
        { name: "word/_rels/document.xml.rels", data: enc.encode(DOC_RELS) },
        { name: "word/styles.xml", data: enc.encode(STYLES) },
        { name: "word/document.xml", data: enc.encode(documentXml(book, data, groups, date)) },
    ]);
}

/** A file name Windows and phones accept. */
export function docxFileName(book, date = new Date()) {
    const d = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    return `${String(book).replace(/[\\/:*?"<>|]+/g, "_").trim() || "lorebook"} — ${d}.docx`;
}
