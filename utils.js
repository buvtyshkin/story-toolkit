// ============================================================
//  Story Toolkit — shared utilities
// ============================================================

export const uid = () =>
    Date.now().toString(36) + Math.random().toString(36).substr(2, 6);

export function escHtml(s) {
    const d = document.createElement("div");
    d.textContent = s;
    return d.innerHTML;
}

export async function copyToClipboard(text, toastMsg = "Скопировано") {
    try {
        await navigator.clipboard.writeText(text);
    } catch {
        const t = document.createElement("textarea");
        t.value = text;
        t.style.cssText = "position:fixed;opacity:0";
        document.body.appendChild(t);
        t.select();
        document.execCommand("copy");
        document.body.removeChild(t);
    }
    if (toastMsg) toastr.success(toastMsg);
}

/** Add an item to the extensions wand menu. Returns the jQuery element. */
export function addWandMenuItem(id, faIcon, label, onClick) {
    $(`#${id}`).remove();
    const $item = $(
        `<div id="${id}" class="list-group-item flex-container flexGap5">` +
        `<div class="fa-solid ${faIcon} extensionsMenuExtensionButton"></div>` +
        `<span>${label}</span></div>`
    );
    $item.on("click", onClick);
    $("#extensionsMenu").append($item);
    return $item;
}

/**
 * Новый свайп последнего ответа. Таверна генерирует, только когда открыт последний свайп, — сначала туда.
 * failMessage — тост, если свайп не запустился (у каждого модуля свой).
 */
export async function rewriteLast(failMessage, tag = "[STK]") {
    const ctx = SillyTavern.getContext();
    const last = ctx.chat?.[ctx.chat.length - 1];
    if (!last) return;
    const lastSwipe = Math.max(0, (last.swipes?.length || 1) - 1);
    try {
        if ((last.swipe_id ?? 0) !== lastSwipe) {
            await ctx.swipe.to(null, "right", { forceSwipeId: lastSwipe });
        }
        await ctx.swipe.right();
    } catch (e) {
        console.error(`${tag} rewrite failed`, e);
        toastr.error(failMessage);
    }
}

// ── JSON в файлах пользователя (data/<user>/user/files) ──
//
// settings.json Таверна сохраняет целиком из каждой вкладки, и вкладка со старой
// копией затирает чужие правки. Общие наборы живут в файлах пользователя и
// перечитываются при каждом открытии окна.

/** { ok, data } — прочитано; { missing: true } — файла точно нет (404); { error } — сбой, файл не трогать. */
export async function readUserJson(name) {
    let r;
    try {
        r = await fetch(`/user/files/${name}`, { cache: "no-store" });
    } catch (e) {
        return { error: e.message || "сеть" };
    }
    if (r.status === 404) return { missing: true };
    if (!r.ok) return { error: `HTTP ${r.status}` };
    const data = await r.json().catch(() => undefined);
    return data === undefined ? { error: "файл повреждён" } : { ok: true, data };
}

export async function writeUserJson(name, data) {
    const bytes = new TextEncoder().encode(JSON.stringify(data, null, 2));
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);   // btoa понимает только Latin-1
    const r = await fetch("/api/files/upload", {
        method: "POST",
        headers: SillyTavern.getContext().getRequestHeaders(),
        body: JSON.stringify({ name, data: btoa(bin) }),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
}

// ── Side rail: module buttons beside the chat column, not in the input form ──

const RAIL_ID = "stk_rail";
const RAIL_GAP = 8;

/** #sheld clips its overflow, so the rail lives in <body> and follows the column by hand. */
function placeRail(rail) {
    const column = document.getElementById("sheld")?.getBoundingClientRect();
    const form = document.getElementById("form_sheld")?.getBoundingClientRect();
    if (!column || !form) return;
    const fits = column.right + RAIL_GAP + rail.offsetWidth <= window.innerWidth;
    // No room beside the column (it takes the whole window): stand inside it, above the form.
    rail.style.left = `${fits ? column.right + RAIL_GAP : column.right - rail.offsetWidth - RAIL_GAP}px`;
    rail.style.bottom = `${window.innerHeight - (fits ? form.bottom : form.top - RAIL_GAP)}px`;
}

function getRail() {
    let rail = document.getElementById(RAIL_ID);
    if (rail) return rail;
    rail = document.createElement("div");
    rail.id = RAIL_ID;
    document.body.appendChild(rail);
    const place = () => placeRail(rail);
    window.addEventListener("resize", place);
    const observer = new ResizeObserver(place);
    for (const id of ["sheld", "form_sheld"]) {
        const el = document.getElementById(id);
        if (el) observer.observe(el);
    }
    return rail;
}

/** Puts a button on the rail. Other extensions may join by appending to #stk_rail. */
export function addRailButton($button) {
    const rail = getRail();
    $(rail).append($button);
    placeRail(rail);
}
