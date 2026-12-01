/**
 * The theme half of the settings panel: the light/dark toggle, the transcript toggle and the
 * ambient card (dual-deck chips, volumes, master switch), plus the load-time window wiring.
 *
 * Why the toggles are injected instead of shipped in the HTML: they are shown per style (only the
 * dual-mode styles get a scheme row) and the appearance card is re-rendered by the settings panel,
 * so the rows are re-ensured on every wire rather than assumed to exist. Both rows are inserted
 * beside the style radio list and re-declare their buttons with `data-*` values; the values are the
 * same strings the service persists.
 *
 * The load handler keeps the old order: apply the stored style (idempotent re-apply after the FOUC
 * guard), bind the settings rows, arm the first-gesture AudioContext unlock, then the Shift+Esc
 * panic key and the ambient card.
 *
 * @module services/ui/theme/settings-ui
 */
import type { ThemeDeps } from "./deps";
import type { ThemeMixer } from "./mixer";
import type { ThemeStyle } from "./style";
import { SCHEME_READY, THEME_STYLES } from "../theme";

export interface ThemeSettings {
  /** Bind the appearance rows (idempotent) and the ambient card. */
  wireSettings(): void;
  /** Bind the ambient card once; safe to call repeatedly. */
  wireAmbientCard(): void;
  /** Reflect the mixer state into the ambient card controls. */
  refreshAmbientCard(): void;
  /** The load-time window wiring: style apply, settings rows, unlock, panic key, ambient card. */
  boot(): void;
}

/** The two deck rows of the ambient card, in render order. */
const AMBIENT_ROWS: ReadonlyArray<readonly [string, string, string, string]> = [
  ["amb", "ambChipsAmb", "ambVolAmb", "ambVolAmbLabel"],
  ["mus", "ambChipsMus", "ambVolMus", "ambVolMusLabel"],
];

/**
 * Build the settings half.
 *
 * @param deps - The window event bus (the load hook and the gesture unlocks).
 * @param mixer - The ambient mixer: state, track tables, set/stop/volume.
 * @param style - The style rules: the effective values and `set(patch)`.
 */
export function createThemeSettings(deps: ThemeDeps, mixer: ThemeMixer, style: ThemeStyle): ThemeSettings {
  // The light/dark toggle, injected above the style list; shown only for dual-mode styles.
  function refreshSchemeToggle(): void {
    const row = document.getElementById("cfwSchemeRow");
    if (!row) return;
    row.style.display = SCHEME_READY.indexOf(style.getStyle()) >= 0 ? "" : "none";
    const stored = style.getStoredScheme();
    row.querySelectorAll<HTMLElement>("button[data-scheme-val]").forEach((b) => {
      const v = b.getAttribute("data-scheme-val");
      const on = (v === "auto" && !stored) || v === stored;
      b.classList.toggle("active", on);
    });
  }

  function ensureSchemeToggle(): void {
    if (document.getElementById("cfwSchemeRow")) {
      refreshSchemeToggle();
      return;
    }
    const firstRadio = document.querySelector<HTMLElement>('input[name="cfwTheme"]');
    if (!firstRadio) return;
    const opt = firstRadio.closest<HTMLElement>(".theme-option") || firstRadio.parentElement;
    const list = opt ? opt.parentElement : null;
    if (!list || !list.parentElement) return;
    const row = document.createElement("div");
    row.id = "cfwSchemeRow";
    row.className = "scheme-toggle-row";
    row.innerHTML =
      '<span class="stg-label">明暗</span>' +
      '<div class="scheme-seg">' +
      '<button type="button" data-scheme-val="auto">跟随主题</button>' +
      '<button type="button" data-scheme-val="light">日间</button>' +
      '<button type="button" data-scheme-val="dark">夜间</button>' +
      "</div>";
    list.parentElement.insertBefore(row, list);
    row.querySelectorAll<HTMLElement>("button[data-scheme-val]").forEach((b) => {
      b.addEventListener("click", () => {
        style.set({ scheme: b.getAttribute("data-scheme-val") });
        refreshSchemeToggle();
      });
    });
    refreshSchemeToggle();
  }

  // Transcript form: another orthogonal choice, shown for every style (doc mode works on all
  // palettes through the --dg-* compatibility aliases in styles.css).
  function refreshChatPresentToggle(): void {
    const row = document.getElementById("cfwChatPresentRow");
    if (!row) return;
    const stored = style.getStoredChatPresent();
    row.querySelectorAll<HTMLElement>("button[data-chat-present-val]").forEach((b) => {
      const v = b.getAttribute("data-chat-present-val");
      const on = (v === "auto" && !stored) || v === stored;
      b.classList.toggle("active", on);
    });
  }

  function ensureChatPresentToggle(): void {
    if (document.getElementById("cfwChatPresentRow")) {
      refreshChatPresentToggle();
      return;
    }
    const firstRadio = document.querySelector<HTMLElement>('input[name="cfwTheme"]');
    if (!firstRadio) return;
    const opt = firstRadio.closest<HTMLElement>(".theme-option") || firstRadio.parentElement;
    const list = opt ? opt.parentElement : null;
    if (!list || !list.parentElement) return;
    const row = document.createElement("div");
    row.id = "cfwChatPresentRow";
    row.className = "scheme-toggle-row";
    row.innerHTML =
      '<span class="stg-label">聊天呈现</span>' +
      '<div class="scheme-seg">' +
      '<button type="button" data-chat-present-val="auto">跟随主题</button>' +
      '<button type="button" data-chat-present-val="bubble">气泡</button>' +
      '<button type="button" data-chat-present-val="doc">文档</button>' +
      "</div>";
    const schemeRow = document.getElementById("cfwSchemeRow");
    const host = list.parentElement;
    if (schemeRow && schemeRow.parentElement === host) host.insertBefore(row, schemeRow.nextSibling);
    else host.insertBefore(row, list);
    row.querySelectorAll<HTMLElement>("button[data-chat-present-val]").forEach((b) => {
      b.addEventListener("click", () => {
        style.set({ chatPresent: b.getAttribute("data-chat-present-val") });
        refreshChatPresentToggle();
      });
    });
    refreshChatPresentToggle();
  }

  let bound = false;
  function wireSettings(): void {
    if (bound) return;
    bound = true;
    document.querySelectorAll<HTMLInputElement>('input[name="cfwTheme"]').forEach((r) => {
      r.checked = r.value === style.getStyle();
      r.addEventListener("change", () => {
        if (!r.checked) return;
        if (THEME_STYLES.includes(r.value)) style.set({ style: r.value });
      });
    });

    ensureSchemeToggle();
    ensureChatPresentToggle();
    style.subscribe(refreshSchemeToggle);
    style.subscribe(refreshChatPresentToggle);
    wireAmbientCard();
  }

  // Settings: the ambient card (dual-deck chips, volumes, master switch).
  function refreshAmbientCard(): void {
    const card = document.getElementById("ambientCard");
    if (!card) return;
    const st = mixer.get();
    const en = card.querySelector<HTMLInputElement>("#ambEnabled");
    if (en) en.checked = st.enabled;
    AMBIENT_ROWS.forEach(([deck, chipsId, volId, lblId]) => {
      const cur = deck === "amb" ? st.amb : st.mus;
      const chips = card.querySelector<HTMLElement>("#" + chipsId);
      if (chips)
        chips.querySelectorAll<HTMLElement>(".amb-chip").forEach((b) => {
          b.classList.toggle("active", b.getAttribute("data-id") === cur.id);
        });
      const vol = card.querySelector<HTMLInputElement>("#" + volId);
      const lbl = card.querySelector<HTMLElement>("#" + lblId);
      const pct = Math.round((cur.vol || 0) * 100);
      if (vol && document.activeElement !== vol) vol.value = String(pct);
      if (lbl) lbl.textContent = pct + "%";
    });
  }
  function wireAmbientCard(): void {
    const card = document.getElementById("ambientCard");
    if (!card || card.dataset.wired === "1") return;
    card.dataset.wired = "1";
    const chipRows: ReadonlyArray<readonly [string, string]> = [
      ["amb", "ambChipsAmb"],
      ["mus", "ambChipsMus"],
    ];
    chipRows.forEach(([deck, chipsId]) => {
      const host = card.querySelector<HTMLElement>("#" + chipsId);
      if (!host) return;
      host.innerHTML = mixer.tracks[deck]
        .map((t) => '<button type="button" class="amb-chip" data-deck="' + deck + '" data-id="' + t[0] + '">' + t[1] + "</button>")
        .join("");
    });
    card.addEventListener("click", (e) => {
      const target = e.target;
      const chip = target instanceof Element ? target.closest(".amb-chip") : null;
      if (!chip) return;
      const deck = chip.getAttribute("data-deck");
      const id = chip.getAttribute("data-id");
      if (deck !== "amb" && deck !== "mus") return;
      const st = mixer.get();
      const cur = deck === "amb" ? st.amb : st.mus;
      mixer.set(deck, cur.id === id ? null : id); // clicking the active chip stops that deck
    });
    const en = card.querySelector<HTMLInputElement>("#ambEnabled");
    if (en) en.addEventListener("change", () => mixer.setEnabled(!!en.checked));
    const stopAll = card.querySelector<HTMLElement>("#ambStopAll");
    if (stopAll) stopAll.addEventListener("click", () => mixer.stopAll());
    AMBIENT_ROWS.forEach(([deck, volId, lblId]) => {
      const vol = card.querySelector<HTMLInputElement>("#" + volId);
      const lbl = card.querySelector<HTMLElement>("#" + lblId);
      if (!vol) return;
      vol.addEventListener("input", () => {
        const v = Math.max(0, Math.min(1, parseInt(vol.value, 10) / 100));
        if (lbl) lbl.textContent = Math.round(v * 100) + "%";
        mixer.setVolume(deck, v);
      });
    });
    refreshAmbientCard();
    deps.on("ambient:changed", refreshAmbientCard);
  }

  function boot(): void {
    style.applyStyle(style.getStyle());
    wireSettings();
    // The startup theme-to-level sync is gone on purpose: overwriting the level on every load is what
    // made user picks die on refresh (see the set() note).

    // The first interaction unlocks the AudioContext; ambient sound only works after a click.
    const unlockOnce = (): void => {
      mixer.unlock();
      deps.off("pointerdown", unlockOnce);
      deps.off("keydown", unlockOnce);
      deps.off("touchstart", unlockOnce);
    };
    deps.on("pointerdown", unlockOnce, { once: true });
    deps.on("keydown", unlockOnce, { once: true });
    deps.on("touchstart", unlockOnce, { once: true });

    // Shift+Esc is the global panic: fade all audio and return to minimal.
    deps.on("keydown", (e) => {
      if (e.key === "Escape" && e.shiftKey) {
        if (e.preventDefault) e.preventDefault();
        style.panic();
      }
    });

    wireAmbientCard();
  }

  return {
    wireSettings: wireSettings,
    wireAmbientCard: wireAmbientCard,
    refreshAmbientCard: refreshAmbientCard,
    boot: boot,
  };
}
