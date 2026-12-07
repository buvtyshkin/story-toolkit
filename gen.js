// ============================================================
//  Story Toolkit — тип текущей генерации
//
//  CHAT_COMPLETION_PROMPT_READY не говорит, что за запрос собран.
//  Тип приходит раньше, в GENERATION_STARTED (normal, swipe,
//  regenerate, continue, impersonate, quiet), и живёт до конца
//  генерации. generateRaw (Memory Books, саммари) шлёт
//  PROMPT_READY вовсе без GENERATION_STARTED — тогда тип null.
// ============================================================

import { eventSource, event_types } from "./st.js";

let current = null;
let started = false;

/** Тип идущей генерации или null, если её нет (или запрос пришёл в обход Generate). */
export function generationType() {
    return current;
}

/** Тихий запрос: Forge, Director, Little Helper и прочие generateQuietPrompt. */
export function isQuietGeneration() {
    return current === "quiet";
}

export function initGenerationTracker() {
    if (started || !eventSource || !event_types) return;
    started = true;
    eventSource.on(event_types.GENERATION_STARTED, (type, _options, dryRun) => {
        if (!dryRun) current = type || "normal";
    });
    const done = () => { current = null; };
    for (const name of ["GENERATION_ENDED", "GENERATION_STOPPED", "MESSAGE_RECEIVED"]) {
        if (event_types[name]) eventSource.on(event_types[name], done);
    }
}
