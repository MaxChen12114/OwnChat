/**
 * The two runs: text-to-image and edit, plus the programmatic generation the portrait flow calls and
 * the abort flag.
 *
 * Order inside each run is the contract (see services/image/embed.ts): ask the host planner first,
 * put its refusal into an error the caller shows in the badge, and only then spend a request. The
 * edit run keeps polling state here — the attempt counter feeds `editTick`, and the poll checks
 * `state.poll.aborted` on every tick, so the 取消轮询 button and `abort()` are the same flag.
 * @module services/image/embed/runs
 */
import type { EditPlan, TextPlan } from "../embed";
import { editFailure, editMeta, editNoFile, editTick, fileName, planEdit, planText, stampOf, textMeta } from "../embed";
import type { ImageChannel } from "../channels";
import type { EmbedDeps, GenEditResult } from "./deps";
import type { StudioChoices } from "./choices";
import type { StudioMedia } from "./media";
import type { StudioOutput } from "./output";
import type { StudioState } from "./state";

/**
 * The host's edit plan plus the `prompt` the old wiring read off it.
 *
 * Load-bearing: `EditPlan` has no `prompt` field, so `plan.prompt` was already `undefined` in the
 * shipped script and image-common falls back to an empty prompt. Declaring it optional here keeps
 * that exact request instead of silently starting to send the typed text — that would be a
 * behaviour change hidden inside a refactor.
 */
interface EditPlanView extends EditPlan {
  prompt?: string;
}

/** What a programmatic caller may override; every field falls back to the workshop's own choice. */
export interface GenerateOptions {
  channel?: ImageChannel;
  prompt?: string;
  n?: number;
  size?: string;
  model?: string;
}

/** The run surface the forms and the adapter's product use. */
export interface StudioRuns {
  runZImage(): Promise<void>;
  runEdit(): Promise<void>;
  /** Programmatic generation for the portrait flow: follows the current channel, returns [{ url }]. */
  generate(opts?: GenerateOptions): Promise<{ url: string }[]>;
  abort(): void;
}

/** The collaborators a run needs (all resolved by the host assembly, none read here). */
export interface RunPorts {
  media: StudioMedia;
  output: StudioOutput;
  choices: StudioChoices;
}

/**
 * @param deps - the resolved dependency object.
 * @param state - the workshop's shared state (the abort flag).
 * @param ports - media / output / select bridges.
 * @returns The runs.
 */
export function createStudioRuns(deps: EmbedDeps, state: StudioState, ports: RunPorts): StudioRuns {
  const dom = deps.dom;
  const IC = deps.services.imageCommon;
  const C = deps.services.imageChannels;
  const media = ports.media;
  const output = ports.output;
  const choices = ports.choices;

  // Text-to-image: channel and model come from this form's own selects.
  async function runZImage(): Promise<void> {
    const ch = choices.selectedChannel();
    const modelSel = dom.byId("imgModelSel");
    const planned = planText({
      channel: ch,
      hasKey: !!media.getKey(),
      prompt: dom.byId("imgZPrompt").value,
      n: dom.byId("imgZN").value,
      resolutionKey: dom.byId("imgZRes").value,
      model: (modelSel && modelSel.value) || "",
    });
    if (planned.error) throw new Error(planned.error);
    const plan: TextPlan = planned.plan;
    output.setStatus(plan.status);
    let urls: string[] | null;
    try {
      urls = await IC.genImage({ prompt: plan.prompt, n: plan.n, size: plan.size, model: plan.model, channel: ch || undefined });
    } catch (e) {
      output.setStatus("文生图 失败", "err");
      output.addOutput({ title: "文生图失败", meta: (e && e.message) || String(e) });
      throw e;
    }
    if (!urls || !urls.length) {
      output.setStatus("文生图 无数据", "err");
      output.addOutput({ title: "返回无数据" });
      return;
    }
    // One stamp for the batch: the index already keeps the names apart.
    const stamp = stampOf(Date.now());
    for (let i = 0; i < urls.length; i++) {
      let bi: { blob: Blob; objUrl: string };
      try {
        bi = await media.fetchAsBlob(urls[i]);
      } catch (e) {
        output.addOutput({ title: "第 " + (i + 1) + " 张下载失败", meta: (e && e.message) || String(e) });
        continue;
      }
      const img = dom.make("img");
      img.src = bi.objUrl;
      img.className = "img-out-img";
      output.addOutput({
        title: "文生图 #" + (i + 1),
        meta: textMeta(plan),
        element: img,
        download: { href: bi.objUrl, filename: fileName("gen", stamp, i + 1) },
      });
    }
    output.setStatus("文生图 成功", "ok");
  }

  // Edit: needs a channel that can edit, and accepts one or two source images.
  async function runEdit(): Promise<void> {
    const ch = choices.selectedChannel();
    const f1Files = dom.byId("imgEditImg1").files;
    const f2Files = dom.byId("imgEditImg2").files;
    const f1 = (f1Files || [])[0];
    const f2 = (f2Files || [])[0];
    const types = dom.all(dom.doc, 'input[name="imgEditType"]:checked').map(function (x) {
      return x.value;
    });
    const editModelSel = dom.byId("imgEditModelSel");
    const planned = planEdit({
      channel: ch,
      // No registry or no selected channel means nothing to refuse here; the upstream call decides.
      canEdit: !C || !ch ? true : C.hasEdit(ch),
      hasImage: !!f1,
      prompt: dom.byId("imgEditPrompt").value,
      taskTypes: types,
      steps: dom.byId("imgEditSteps").value,
      guidance: dom.byId("imgEditGuidance").value,
      model: (editModelSel && editModelSel.value) || "",
    });
    if (planned.error) throw new Error(planned.error);
    const plan: EditPlanView = planned.plan;
    state.poll.aborted = false;
    let ticks = 0;
    output.setStatus(plan.status);
    let out: GenEditResult | null;
    try {
      out = await IC.genEdit({
        blob: f1,
        filename: f1.name,
        image2: f2 || null,
        filename2: f2 ? f2.name : "",
        prompt: plan.prompt,
        model: plan.model,
        steps: plan.steps,
        guidance: plan.guidance,
        taskTypes: plan.taskTypes,
        channel: ch || undefined,
        intervalMs: 6000,
        timeoutMs: 10 * 60 * 1000,
        isAborted: function () {
          return state.poll.aborted;
        },
        onTick: function (status) {
          ticks++;
          output.setStatus(editTick(ticks, status));
        },
      });
    } catch (e) {
      const failure = editFailure(state.poll.aborted || /已取消/.test((e && e.message) || ""));
      output.setStatus(failure.status, failure.badge);
      output.addOutput({ title: failure.title, meta: (e && e.message) || String(e) });
      return;
    }
    const fileUrl = out && out.fileUrl;
    const taskId = (out && out.taskId) || "";
    if (!fileUrl) {
      const empty = editNoFile();
      output.setStatus(empty.status, empty.badge);
      output.addOutput({ title: empty.title });
      return;
    }
    output.setStatus("改图 下载中…");
    const bi = await media.fetchAsBlob(fileUrl);
    const img = dom.make("img");
    img.src = bi.objUrl;
    img.className = "img-out-img";
    output.addOutput({
      title: "改图输出",
      meta: editMeta(plan, String(taskId), !!f2),
      element: img,
      download: { href: bi.objUrl, filename: fileName("edit", stampOf(Date.now())) },
    });
    output.setStatus("改图 成功", "ok");
  }

  // Programmatic generation for the portrait flow: follows the current channel, returns [{ url }].
  async function generate(opts?: GenerateOptions): Promise<{ url: string }[]> {
    const o = opts || {};
    const ch = o.channel || (IC.getChannel && IC.getChannel());
    const urls = await IC.genImage({
      prompt: o.prompt || "",
      n: o.n || 1,
      size: o.size || "1024x1024",
      model: o.model || (ch && ch.model) || undefined,
      channel: ch || undefined,
    });
    return (urls || []).map(function (u) {
      return { url: u };
    });
  }

  function abort(): void {
    state.poll.aborted = true;
  }

  return { runZImage: runZImage, runEdit: runEdit, generate: generate, abort: abort };
}
