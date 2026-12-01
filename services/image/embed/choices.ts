/**
 * The two selects' contents: which channels a tab may show and which model rows follow.
 *
 * The decisions (which rows survive the edit filter, which row wins, whether a preferred model is
 * prepended) stay in the host rules — `channelChoices` / `modelChoices` in services/image/embed.ts.
 * This module only builds `<option>` elements from them, because that is the part that needs a DOM.
 * @module services/image/embed/choices
 */
import type { ChannelOption } from "../embed";
import { channelChoices, modelChoices } from "../embed";
import type { ImageChannel } from "../channels";
import type { El, EmbedDeps } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The select bridge both forms and both runs read. */
export interface StudioChoices {
  /** Rebuild the channel select; returns the rows it showed (the edit tab counts them). */
  fillChannelSelect(sel: El | null, onlyEdit: boolean): ChannelOption[] | null;
  /** Rebuild the model select from a channel row and the preferred model. */
  fillModelSelect(sel: El | null, ch: ImageChannel | null | undefined, preferred: string | undefined): void;
  /** The channel the form is pointed at: the select's row, else the registry's active row. */
  selectedChannel(): ImageChannel | null;
}

/**
 * @param deps - the resolved dependency object.
 * @returns The select bridge.
 */
export function createStudioChoices(deps: EmbedDeps): StudioChoices {
  const dom = deps.dom;
  const C = deps.services.imageChannels;

  function fillChannelSelect(sel: El | null, onlyEdit: boolean): ChannelOption[] | null {
    if (!sel || !C) return null;
    const choices = channelChoices(C.list(), C.activeId(), !!onlyEdit, function (ch: ImageChannel) {
      return C.hasEdit(ch);
    });
    domSvc.clear(sel);
    choices.options.forEach(function (o) {
      const opt = dom.make("option");
      opt.value = o.id;
      opt.textContent = o.label;
      sel.appendChild(opt);
    });
    if (choices.value) sel.value = choices.value;
    return choices.options;
  }

  function fillModelSelect(sel: El | null, ch: ImageChannel | null | undefined, preferred: string | undefined): void {
    if (!sel) return;
    const choices = modelChoices(ch && ch.models, preferred || "");
    domSvc.clear(sel);
    choices.options.forEach(function (m) {
      const o = dom.make("option");
      o.value = m;
      o.textContent = m;
      sel.appendChild(o);
    });
    if (choices.value) sel.value = choices.value;
  }

  function selectedChannel(): ImageChannel | null {
    if (!C) return null;
    const sel = dom.byId("imgChannelSel");
    return sel && sel.value ? C.get(sel.value) : C.getActive();
  }

  return { fillChannelSelect: fillChannelSelect, fillModelSelect: fillModelSelect, selectedChannel: selectedChannel };
}
