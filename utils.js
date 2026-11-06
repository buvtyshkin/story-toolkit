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
