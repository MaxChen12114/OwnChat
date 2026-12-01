/**
 * The active channel read-out: which channel the provider registry has selected, flattened to the
 * three facts the pill needs (kind, display name, paired mode).
 *
 * Two history rules are load-bearing here:
 *  - a guest must not see a preset channel — free/fast both run on the site owner's key;
 *  - a custom channel's name comes from the channel list when its key matches, because the parsed
 *    key id is not always the display name.
 *
 * @module services/ui/channel-mode/channel
 */
import type { ActiveChannel } from "../channel-mode";
import type { ChannelModeDeps } from "./deps";

/**
 * Read the selected channel.
 * @param deps - page ports (the providers facade and the guest gate).
 * @returns The flattened channel, or null when nothing is selected / the facade is absent.
 */
export function activeChannelInfo(deps: ChannelModeDeps): ActiveChannel | null {
  try {
    const P = deps.providers();
    if (!P || !P.read) return null;
    const st = P.read();
    const key = st && st.activeId;
    if (!key) return null;
    const k = P.parseKey ? P.parseKey(key) : null;
    if (!k) return null;
    if (k.kind === "preset") {
      // A guest must not see a preset channel: free/fast both run on the site owner's key.
      if (deps.guest()) return null;
      const m = P.presetMeta ? P.presetMeta(k.id) : null;
      return { name: String((m && (m.title || m.label)) || k.id), kind: "preset", mode: P.modeForActive ? P.modeForActive() : null };
    }
    if (k.kind === "custom") {
      let name = String(k.id);
      try {
        const list = P.channels ? P.channels() : [];
        for (const c of list) {
          if (c && c.key === key) {
            name = String(c.name || c.id || name);
            break;
          }
        }
      } catch (e) {
        /* a broken channel list keeps the parsed id, same as before */
      }
      return { name: name, kind: "custom" };
    }
  } catch (e) {
    /* a half-loaded providers facade reads as "no channel" */
  }
  return null;
}
