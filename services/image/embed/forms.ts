/**
 * The two forms: 文生图 and 改图 bodies, their selects, the task-type checkboxes and the run buttons.
 *
 * The body is rebuilt per mode (the shell builds the frame once). The gallery panel lives inside
 * this body as an absolutely positioned overlay, so it is detached first and put back afterwards —
 * rewriting `innerHTML` would otherwise destroy whatever state the gallery was in. That detach /
 * reattach pair is the only non-obvious thing here, and it is the reason this is a factory module
 * instead of markup inside the shell.
 * @module services/image/embed/forms
 */
import { DEFAULT_RESOLUTION, EDIT_DEFAULT_TYPES, EDIT_TASK_TYPES, RESOLUTIONS } from "../embed";
import type { EmbedDeps } from "./deps";
import type { StudioChoices } from "./choices";
import type { StudioOutput } from "./output";
import type { StudioRuns } from "./runs";
import type { StudioState } from "./state";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The body renderer the shell calls on every open and every tab switch. */
export interface StudioForms {
  renderBody(): void;
}

/** The collaborators the forms need. */
export interface FormPorts {
  runs: StudioRuns;
  output: StudioOutput;
  choices: StudioChoices;
}

/**
 * @param deps - the resolved dependency object.
 * @param state - the workshop's shared state (which mode to draw).
 * @param ports - runs / output / select bridges.
 * @returns The body renderer.
 */
export function createStudioForms(deps: EmbedDeps, state: StudioState, ports: FormPorts): StudioForms {
  const dom = deps.dom;
  const C = deps.services.imageChannels;
  const runs = ports.runs;
  const output = ports.output;
  const choices = ports.choices;

  function renderBody(): void {
    const body = dom.byId("imgBody");
    if (!body) return;
    // The gallery panel is an absolutely positioned overlay that lives inside this body. Rewriting
    // innerHTML would destroy it, so it is detached, the body is rewritten, and it goes back in with
    // whatever state it was in.
    const galPanel = dom.byId("galPanel");
    if (galPanel) galPanel.remove();
    if (state.mode === "z") {
      domSvc.setHtml(body, domSvc.htmlRaw(`<div class="img-grid2"><div><label class="img-lab">渠道</label><select class="img-input" id="imgChannelSel"></select></div><div><label class="img-lab">模型</label><select class="img-input" id="imgModelSel"></select></div></div><label class="img-lab">提示词 Prompt</label><textarea class="img-textarea" id="imgZPrompt" rows="5" placeholder="例如：一只戴墨镜的柴犬，赛博朋克风，超清"></textarea><div class="img-grid2"><div><label class="img-lab">分辨率</label><select class="img-input" id="imgZRes"></select></div><div><label class="img-lab">张数 n (1-4)</label><input class="img-input" id="imgZN" type="number" min="1" max="4" value="1"></div></div><div class="img-row"><button class="img-btn img-btn-primary" id="imgZRun">执行 / 生成</button></div>`));
      const sel = dom.byId("imgZRes");
      RESOLUTIONS.forEach(function (r) {
        const o = dom.make("option");
        o.value = r.key;
        o.textContent = r.key;
        sel.appendChild(o);
      });
      sel.value = DEFAULT_RESOLUTION;
      const chSel = dom.byId("imgChannelSel");
      const mSel = dom.byId("imgModelSel");
      choices.fillChannelSelect(chSel, false);
      const initCh = choices.selectedChannel();
      choices.fillModelSelect(mSel, initCh, initCh && initCh.model);
      if (chSel) {
        dom.on(chSel, "change", function () {
          if (C) C.setActive(chSel.value);
          const ch = choices.selectedChannel();
          choices.fillModelSelect(mSel, ch, ch && ch.model);
        });
      }
      dom.on(dom.byId("imgZRun"), "click", function () {
        runs.runZImage().catch(function (e) {
          output.setStatus("错误：" + e.message, "err");
        });
      });
    } else {
      domSvc.setHtml(body, domSvc.htmlRaw(`<div class="img-grid2"><div><label class="img-lab">渠道（需支持改图）</label><select class="img-input" id="imgChannelSel"></select></div><div><label class="img-lab">改图模型</label><select class="img-input" id="imgEditModelSel"></select></div></div><div id="imgEditNoChannel" style="display:none;font-size:12px;color:#e5484d;margin:0 0 10px;">没有支持改图的渠道。请到 设置 → 模型 API → 图像渠道 选 Gitee 预设（站点代理 + Qwen-Image-Edit）。</div><div class="img-grid2"><div><label class="img-lab">图1（必填）</label><input class="img-input" id="imgEditImg1" type="file" accept="image/png,image/jpeg,image/webp"></div><div><label class="img-lab">图2（可选）</label><input class="img-input" id="imgEditImg2" type="file" accept="image/png,image/jpeg,image/webp"></div></div><label class="img-lab">提示词 Prompt</label><textarea class="img-textarea" id="imgEditPrompt" rows="4" placeholder="描述要的编辑效果，例如：把背景换成海边日落，保留人物"></textarea><label class="img-lab">任务类型 task_types（可多选）</label><div class="img-checks" id="imgEditTypes"></div><div class="img-grid2"><div><label class="img-lab">steps (1-50)</label><input class="img-input" id="imgEditSteps" type="number" min="1" max="50" value="4"></div><div><label class="img-lab">guidance (0-10)</label><input class="img-input" id="imgEditGuidance" type="number" min="0" max="10" step="0.5" value="1"></div></div><div class="img-row"><button class="img-btn img-btn-primary" id="imgEditRun">执行 / 改图</button></div>`));
      const echSel = dom.byId("imgChannelSel");
      const emSel = dom.byId("imgEditModelSel");
      const editChs = C ? choices.fillChannelSelect(echSel, true) : null;
      const noCh = dom.byId("imgEditNoChannel");
      if (C && (!editChs || !editChs.length)) {
        if (noCh) noCh.style.display = "";
        if (emSel) domSvc.clear(emSel);
        const run0 = dom.byId("imgEditRun");
        if (run0) run0.disabled = true;
      } else {
        const initE = choices.selectedChannel();
        choices.fillModelSelect(emSel, initE, initE && initE.editModel);
        if (echSel) {
          dom.on(echSel, "change", function () {
            if (C) C.setActive(echSel.value);
            const ch = choices.selectedChannel();
            choices.fillModelSelect(emSel, ch, ch && ch.editModel);
          });
        }
      }
      const box = dom.byId("imgEditTypes");
      EDIT_TASK_TYPES.forEach(function (t) {
        const lab = dom.make("label");
        lab.className = "img-chk";
        const inp = dom.make("input");
        inp.type = "checkbox";
        inp.name = "imgEditType";
        inp.value = t;
        if (EDIT_DEFAULT_TYPES[t]) inp.checked = true;
        lab.appendChild(inp);
        lab.appendChild(dom.textNode(" " + t));
        box.appendChild(lab);
      });
      dom.on(dom.byId("imgEditRun"), "click", function () {
        runs.runEdit().catch(function (e) {
          output.setStatus("错误：" + e.message, "err");
        });
      });
    }
    if (galPanel) body.appendChild(galPanel);
  }

  return { renderBody: renderBody };
}
