/**
 * The four request paths of the image pipeline: site proxy, direct OpenAI-compatible, local
 * ComfyUI, and the edit task (direct or polled).
 *
 * This module is the effectful half of `services/image/common.ts`: the request shapes, the response
 * unwrapping and the polling decision are pure functions in the host; everything here is the network
 * orchestration around them — which fetch, which headers, which timeout, which retry budget.
 *
 * The failure messages are the product's: each one names the thing a user can fix (fill the key, set
 * the model, wait for the task), and they are byte-identical to the ones the old wiring raised.
 * @module services/image/common/generate
 */
import type { ImageChannel } from "../channels";
import type { ImageCommonDeps } from "./deps";
import type { ImageCredentials } from "./credentials";
import type { ImageTransport } from "./transport";
import {
  ENDPOINTS,
  baseUrlOf,
  buildComfyEditWorkflow,
  buildComfyTextWorkflow,
  comfyFailed,
  comfyImageFrom,
  isComfy,
  isDirectOpenAI,
  pickImageUrls,
  pickModel,
  pollState,
} from "../common";

/** What one generation/edit call may pass; every field the four branches read. */
export interface ImageRequestOptions {
  prompt?: string;
  channel?: ImageChannel | null;
  model?: string;
  n?: number;
  size?: string;
  timeoutMs?: number;
  blob?: Blob | null;
  srcUrl?: string;
  signal?: AbortSignal | null;
  filename?: string;
  filename2?: string;
  image2?: Blob | null;
  steps?: number;
  guidance?: number;
  taskTypes?: string[];
  intervalMs?: number;
  isAborted?: () => boolean;
  onTick?: (status: string, json: unknown) => void;
  negative?: string;
}

/** What one poll loop may pass. */
export interface PollOptions {
  intervalMs?: number;
  timeoutMs?: number;
  onTick?: (status: string, json: unknown) => void;
  isAborted?: () => boolean;
  channel?: ImageChannel | null;
}

/** A finished edit: the image link, and the task id when the provider issued one. */
export interface EditOutcome {
  fileUrl: string;
  taskId: string | null;
}

/** The generator surface the facade publishes. */
export interface ImageGenerator {
  genImage(opts?: ImageRequestOptions): Promise<string[]>;
  /**
   * The edit outcomes are not uniform, on purpose: the ComfyUI branch has always returned its raw
   * `string[]` (the old wiring's `return await genComfyEdit(...)`), and every existing caller reads
   * `.fileUrl` off whatever comes back. Changing that here would silently turn a failed-looking
   * edit into a rendered one; the union keeps the old contract visible.
   */
  genEdit(opts?: ImageRequestOptions): Promise<EditOutcome | string[]>;
  pollTask(taskId: string, o?: PollOptions): Promise<string>;
}

/**
 * @param deps - the resolved dependency object (fetch, abort, blob reader).
 * @param credentials - the credential lookups.
 * @param transport - the two fetch wrappers.
 * @returns The three published request paths.
 */
export function createImageGenerator(
  deps: ImageCommonDeps,
  credentials: ImageCredentials,
  transport: ImageTransport,
): ImageGenerator {
  /**
   * Submit one ComfyUI graph and wait for its image. The client id only keeps two browser tabs
   * apart; the 180s budget is the ComfyUI queue's own worst case on a cold model.
   */
  async function comfyRun(base: string, wf: Record<string, unknown>): Promise<string[]> {
    const cid = "site_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const pr = await transport.fetchWithTimeout(
      base + "/prompt",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: wf, client_id: cid }),
      },
      30000,
    );
    if (!pr.ok) {
      throw new Error("ComfyUI 提交失败 " + pr.status + " " + (await pr.text().catch(function () { return ""; })));
    }
    const pj = await pr.json();
    const pid = pj.prompt_id;
    if (!pid) throw new Error("ComfyUI 未返回 prompt_id");
    const start = Date.now();
    while (Date.now() - start < 180000) {
      await new Promise(function (rs) {
        setTimeout(rs, 2000);
      });
      const hr = await transport.fetchWithTimeout(base + "/history/" + encodeURIComponent(pid), {}, 15000);
      if (!hr.ok) continue;
      const hj = await hr.json();
      if (!hj[pid]) continue;
      if (comfyFailed(hj, pid)) throw new Error("ComfyUI 执行失败");
      const im = comfyImageFrom(hj, pid);
      if (im) {
        const q =
          "filename=" + encodeURIComponent(String(im.filename || "")) +
          "&subfolder=" + encodeURIComponent(String(im.subfolder || "")) +
          "&type=" + encodeURIComponent(String(im.type || "output"));
        const ir = await transport.fetchWithTimeout(base + "/view?" + q, {}, 30000);
        if (!ir.ok) throw new Error("ComfyUI 取图失败 " + ir.status);
        return [await deps.readDataUrl(await ir.blob())];
      }
    }
    throw new Error("ComfyUI 出图超时");
  }

  async function genComfy(ch: ImageChannel | null, opts: ImageRequestOptions, size: string): Promise<string[]> {
    const base = baseUrlOf(ch);
    if (!base) throw new Error("ComfyUI 渠道未配置 Base URL");
    const wf = buildComfyTextWorkflow(ch, opts, size, Math.floor(Math.random() * 2147483647));
    return comfyRun(base, wf);
  }

  async function genComfyEdit(ch: ImageChannel | null, opts: ImageRequestOptions): Promise<string[]> {
    const base = baseUrlOf(ch);
    if (!base) throw new Error("ComfyUI 渠道未配置 Base URL");
    const blob = opts.blob || (await (await transport.dlFetch(opts.srcUrl || "", { signal: opts.signal })).blob());
    const fd = new FormData();
    fd.append("image", blob, opts.filename || "src.png");
    fd.append("overwrite", "true");
    const ur = await transport.fetchWithTimeout(base + "/upload/image", { method: "POST", body: fd }, 60000);
    if (!ur.ok) throw new Error("ComfyUI 参考图上传失败 " + ur.status);
    const uj = await ur.json().catch(function () {
      return null;
    });
    if (!uj || !uj.name) throw new Error("ComfyUI 上传未返回文件名");
    const imgRef = (uj.subfolder ? uj.subfolder + "/" : "") + uj.name;
    const wf = buildComfyEditWorkflow(ch, opts, imgRef, Math.floor(Math.random() * 2147483647));
    return comfyRun(base, wf);
  }

  async function genImage(opts?: ImageRequestOptions): Promise<string[]> {
    const o = opts || {};
    const ch = o.channel || credentials.getChannel();
    const model = pickModel(ch, o);
    const n = o.n || 1;
    const size = o.size || "1024x1024";
    if (isComfy(ch)) return genComfy(ch, o, size);
    if (isDirectOpenAI(ch) && ch) {
      if (!model) throw new Error("渠道未配置模型：请在设置 → 图像渠道填写模型名");
      const base = baseUrlOf(ch);
      if (!base) throw new Error("渠道未配置 Base URL");
      const dh: Record<string, string> = { "Content-Type": "application/json" };
      if (ch.key) dh["Authorization"] = "Bearer " + ch.key;
      const dr = await transport.fetchWithTimeout(
        base + "/images/generations",
        {
          method: "POST",
          headers: dh,
          body: JSON.stringify({ prompt: o.prompt || "", model: model, n: n, size: size }),
        },
        o.timeoutMs || 120000,
      );
      if (!dr.ok) {
        throw new Error("生图失败 " + dr.status + " " + (await dr.text().catch(function () { return ""; })));
      }
      const urls = pickImageUrls(await dr.json());
      if (!urls.length) throw new Error("无返回图片");
      return urls;
    }
    const body = { prompt: o.prompt || "", model: model || "z-image-turbo", n: n, size: size };
    const r = await transport.fetchWithTimeout(
      ENDPOINTS.generations,
      {
        method: "POST",
        headers: credentials.headersFor(ch, { "Content-Type": "application/json" }),
        body: JSON.stringify(body),
      },
      90000, // z-image synchronous generation tops out near 90s
    );
    if (!r.ok) throw new Error("生图失败 " + r.status + " " + (await r.text().catch(function () { return ""; })));
    const arr = pickImageUrls(await r.json());
    if (!arr.length) throw new Error("无返回图片");
    return arr;
  }

  /**
   * Poll one edit task. Tolerates transient network failures (5 in a row) because a phone switching
   * networks is not a failed task; the overall timeout is what stops the loop.
   */
  async function pollTask(taskId: string, o?: PollOptions): Promise<string> {
    const opt = o || {};
    const intervalMs = opt.intervalMs || 6000;
    const timeoutMs = opt.timeoutMs || 3 * 60 * 1000;
    const start = Date.now();
    let netErrs = 0;
    while (true) {
      if (opt.isAborted && opt.isAborted()) throw new Error("已取消");
      if (Date.now() - start > timeoutMs) throw new Error("出图超时");
      await new Promise(function (rs) {
        setTimeout(rs, intervalMs);
      });
      let pj;
      try {
        const pr = await transport.fetchWithTimeout(
          ENDPOINTS.task + encodeURIComponent(taskId),
          { headers: credentials.headersFor(opt.channel || credentials.getChannel(), {}) },
          25000,
        );
        if (!pr.ok) throw new Error("轮询失败 " + pr.status);
        pj = await pr.json();
        netErrs = 0;
      } catch (e) {
        if (++netErrs >= 5) throw new Error("轮询网络异常: " + (e && e.message ? e.message : e));
        continue;
      }
      const st = pollState(pj);
      if (opt.onTick) opt.onTick(st.status || "处理中", pj);
      if (st.fileUrl) return st.fileUrl;
      if (st.failed) throw new Error("任务失败:" + st.status);
    }
  }

  async function genEdit(opts?: ImageRequestOptions): Promise<EditOutcome | string[]> {
    const o = opts || {};
    const ch = o.channel || credentials.getChannel();
    if (isComfy(ch)) return genComfyEdit(ch, o);
    if (isDirectOpenAI(ch) && ch) {
      if (!ch.editModel) throw new Error("当前直连渠道未配置改图模型：渠道详情 → 改图模型");
      const base = baseUrlOf(ch);
      if (!base) throw new Error("渠道未配置 Base URL");
      const blob = o.blob || (await (await transport.dlFetch(o.srcUrl || "", { signal: o.signal })).blob());
      const fd = new FormData();
      fd.append("model", ch.editModel);
      fd.append("prompt", o.prompt || "");
      fd.append("image", blob, o.filename || "src.png");
      if (o.image2) fd.append("image", o.image2, o.filename2 || "src2.png");
      fd.append("n", "1");
      if (o.size) fd.append("size", o.size);
      const r = await transport.fetchWithTimeout(
        base + "/images/edits",
        {
          method: "POST",
          headers: { "Authorization": "Bearer " + (ch.key || "") },
          body: fd,
        },
        o.timeoutMs || 180000,
      );
      if (!r.ok) throw new Error("改图失败 " + r.status + " " + (await r.text().catch(function () { return ""; })));
      const urls = pickImageUrls(await r.json());
      if (!urls.length) throw new Error("改图返回为空");
      return { fileUrl: urls[0], taskId: null };
    }
    if (!(deps.services.imageChannels && deps.services.imageChannels.hasEdit(ch))) {
      throw new Error("当前渠道不支持改图：Gitee 预设 / 配置了改图模型的自定义渠道 / ComfyUI 可用");
    }
    const srcBlob = o.blob || (await (await transport.dlFetch(o.srcUrl || "", { signal: o.signal })).blob());
    const form = new FormData();
    form.append("prompt", o.prompt || "");
    form.append("model", o.model || (ch && ch.editModel) || "Qwen-Image-Edit-2511");
    if (o.steps != null) form.append("num_inference_steps", String(o.steps));
    if (o.guidance != null) form.append("guidance_scale", String(o.guidance));
    if (o.taskTypes && o.taskTypes.length) {
      o.taskTypes.forEach(function (t) {
        form.append("task_types", t);
      });
    }
    form.append("image", srcBlob, o.filename || "src.png");
    if (o.image2) form.append("image", o.image2, o.filename2 || "src2.png");
    const sub = await deps.fetch(ENDPOINTS.editsAsync, {
      method: "POST",
      headers: credentials.headersFor(ch, {}),
      body: form,
      signal: o.signal || null,
    });
    if (!sub.ok) {
      throw new Error("改图提交失败 " + sub.status + " " + (await sub.text().catch(function () { return ""; })));
    }
    const j = await sub.json();
    const taskId = j.id || j.task_id || (j.data && (j.data.id || j.data.task_id));
    if (!taskId) throw new Error("未取到任务 id");
    const fileUrl = await pollTask(taskId, {
      intervalMs: o.intervalMs,
      timeoutMs: o.timeoutMs,
      onTick: o.onTick,
      isAborted: o.isAborted,
      channel: ch,
    });
    return { fileUrl: fileUrl, taskId: taskId };
  }

  return { genImage: genImage, genEdit: genEdit, pollTask: pollTask };
}
