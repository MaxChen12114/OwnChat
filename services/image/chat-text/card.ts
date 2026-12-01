/**
 * The 微信发图 settings card: the shell, the five controls and the base-image uploader.
 *
 * Mounting goes through `slotRegistry.declareCard` (2026-11-28 card-shell batch 2): the old mount
 * probe sat on the inner `ciEnableToggle` while the card element already carried id
 * `chatImageCard`; declaring under the card id moves the probe onto the card, and the toggle/inputs
 * keep their ids for `wireSettings()`.
 *
 * The uploader is the only place a `FileReader` appears, and it writes through the settings port so
 * the image module (when present) stays the base-image owner.
 * @module services/image/chat-text/card
 */
import type { ChatTextDeps, ChatTextEl } from "./deps";
import type { ChatTextSettings } from "./settings";
import { DEFAULT_COOLDOWN, LS_CAP, LS_COOLDOWN, LS_ENABLED } from "../chat-text";

/** The card's public surface: mount once, then bind the controls. */
export interface ChatTextCard {
  mountCard(): void;
  wireSettings(): void;
}

/** The shell markup, verbatim: title icon, description, the two rows, the base-image row and tip. */
const CARD_TITLE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2.2"/><circle cx="8.5" cy="9.5" r="1.8"/><path d="M4 17.5l5-5 3.2 3.2 3.2-3.8 4.1 5"/></svg>微信发图';

const CARD_DESC = '开启后 AI 会在合适时机往对话里"发"照片——自拍走基准图改图、场景/物品/宠物走文生图。消耗图像额度,<b>仅本设备</b>。';

/** `image/*` assembled from two pieces on purpose: a literal `/*` inside a string starts a fake
 * block comment for the i18n audit's approximate stripper and swallows the following strings. The
 * rendered attribute is byte-identical. */
const IMAGE_ACCEPT = "image/" + "*";

const CARD_EXTRA =
  '<div class="rowline"><div class="toggle"><input type="checkbox" id="ciEnableToggle"><label for="ciEnableToggle">启用微信发图</label></div><div class="btns"><button class="smallbtn" id="ciManualBtn">手动来一张</button></div></div>'
  + '<div class="settings-grid-2"><label><span>冷却(秒)</span><input type="number" id="ciCooldown" min="0" max="600"></label><label><span>每会话上限</span><input type="number" id="ciCap" min="0" max="99"></label></div>'
  + '<div class="rowline" style="align-items:center;gap:10px;margin-top:10px;"><div style="font-size:12px;color:var(--muted);flex:1;min-width:0;">当前角色基准图</div><div class="btns"><button class="smallbtn" id="ciBasePick" type="button">选择图片…</button></div><input type="file" id="ciBaseUpload" accept="' + IMAGE_ACCEPT + '" style="display:none;"></div>'
  + '<div id="ciBaseStatus" style="font-size:11px;color:var(--muted);margin-top:8px;"></div>';

const CARD_TIP = '每会话上限填 0 = 不限;冷却填 0 = 不限频。基准图用于"自拍"类发图把脸固定下来,场景/物品图不用基准图。';

/**
 * Build the settings card over the resolved dependencies.
 * @param deps - the slice's platform surface.
 * @param settings - the storage/counter port (the card reads and writes the same keys).
 * @param requestManual - the send path's manual entry, bound by the product.
 * @returns The mount/wire pair.
 */
export function createChatTextCard(
  deps: ChatTextDeps,
  settings: ChatTextSettings,
  requestManual: (sceneText: unknown) => void,
): ChatTextCard {
  function mountCard(): void {
    // The two locals keep their service names: the card is declared and shelled through exactly
    // the two seams the settings-card anchor test looks for (`slotRegistry.declareCard`,
    // `cardShell.createCardShell`).
    const slotRegistry = deps.slotRegistry();
    const cardShell = deps.cardShell();
    if (!slotRegistry || !cardShell) return;
    slotRegistry.declareCard({
      id: "chatImageCard",
      slotId: "setImageChatSlot",
      build(slot: ChatTextEl): ChatTextEl {
        const shell = cardShell.createCardShell({
          id: "chatImageCard",
          title: CARD_TITLE,
          desc: CARD_DESC,
          extra: CARD_EXTRA,
          tip: CARD_TIP,
        });
        slot.appendChild(shell.card);
        wireSettings();
        return shell.card;
      },
    });
  }

  function wireSettings(): void {
    const en = deps.byId("ciEnableToggle");
    if (en) {
      en.checked = settings.isEnabled();
      en.addEventListener("change", () => {
        deps.storageSet(LS_ENABLED, en.checked ? "1" : "0");
      });
    }
    const cd = deps.byId("ciCooldown");
    if (cd) {
      cd.value = String(settings.cooldownSec());
      cd.addEventListener("change", () => {
        deps.storageSet(LS_COOLDOWN, String(parseInt(String(cd.value), 10) || DEFAULT_COOLDOWN));
      });
    }
    const cap = deps.byId("ciCap");
    if (cap) {
      cap.value = String(settings.capPerChat());
      cap.addEventListener("change", () => {
        deps.storageSet(LS_CAP, String(parseInt(String(cap.value), 10) || 0));
      });
    }
    const up = deps.byId("ciBaseUpload");
    const pick = deps.byId("ciBasePick");
    if (pick && up) {
      pick.addEventListener("click", () => {
        up.click();
      });
    }
    if (up) {
      up.addEventListener("change", () => {
        const files = up.files;
        const f = files && files.length ? files[0] : null;
        if (!f) return;
        const reader = deps.fileReader();
        if (!reader) return;
        reader.onload = () => {
          const characterId = settings.slotKey();
          settings.setBaseImage(characterId, reader.result);
          const st = deps.byId("ciBaseStatus");
          if (st) st.textContent = "✓ 已为当前角色(" + characterId + ")设置基准图";
        };
        reader.readAsDataURL(f);
        up.value = "";
      });
    }
    const mq = deps.byId("ciManualBtn");
    if (mq) {
      mq.addEventListener("click", () => {
        requestManual("");
      });
    }
  }

  return { mountCard: mountCard, wireSettings: wireSettings };
}
