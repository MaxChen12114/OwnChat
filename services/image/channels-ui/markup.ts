/**
 * The image-channel card's markup: the static shell, the list rows and the detail form.
 *
 * Everything here is a pure string builder given the channel data and the escaper. The one decision
 * that is not presentation — which channels a guest may see — arrives as a filtered list from the
 * caller, because that is the service's rule.
 * @module services/image/channels-ui/markup
 */
import type { Channels, ImageChannel } from "../channels";
import { channelTag, groupLabel, isComfy, isGitee, modelOptions } from "../channels-ui";

/** One labelled form row; the field classes are shared with the chat channel card. */
export function field(label: string, input: string): string {
  return '<div style="margin-top:8px;"><label class="field-label field-label--block">' + label + "</label>" + input + "</div>";
}

/** The model select's options; the option list itself comes from the service. */
export function modelOptionsHtml(ch: unknown, esc: (value: unknown) => string): string {
  const opts = modelOptions(ch);
  if (!opts.length) return '<option value="">（先填模型列表）</option>';
  return opts.map(function (o) {
    return '<option value="' + esc(o.value) + '"' + (o.selected ? " selected" : "") + ">" + esc(o.value) + "</option>";
  }).join("");
}

/** The card shell: title, description and the two panes. */
export function cardShell(t: (key: string) => string): string {
  return '<h4>图像模型 · 渠道管理</h4>' +
    // 2026-12-07 文案治理：只陈述功能与约束。"都跟着它走"这类口语已删除。
    '<details class="settings-tip"><summary>' + t("settings.imageChannels.requirementsTitle") + '</summary>' +
    t("settings.imageChannels.requirementsBody") +
    '</details>' +
    '<div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:10px;align-items:flex-start;">' +
      '<div id="imgChList" style="flex:0 0 190px;min-width:158px;display:flex;flex-direction:column;gap:4px;"></div>' +
      '<div id="imgChDetail" style="flex:1;min-width:230px;border-left:1px solid var(--border,#333);padding-left:12px;"></div>' +
    "</div>";
}

/**
 * The list pane: preset group, custom group, then the two dashed add/restore rows.
 * @param chs - the visible channels (the guest filter already applied).
 * @param selId - the row being inspected.
 * @param activeId - the channel requests use.
 * @param isGuest - adds the guest notice and hides the restore row.
 * @param esc - the captured escaper.
 */
export function listHtml(chs: ImageChannel[], selId: string, activeId: string, isGuest: boolean, esc: (value: unknown) => string): string {
  let html = "";
  if (isGuest) html += '<div style="font-size:11px;color:var(--muted);margin:0 0 6px;">访客模式：本站生图预设已关闭，请新增自己的图像渠道（自带 Key）。</div>';
  let group = "";
  chs.forEach(function (ch) {
    const g = isGitee(ch) ? "preset" : "custom";
    if (g !== group) {
      group = g;
      html += '<div style="font-size:11px;color:var(--muted);margin:' + (html ? "8px" : "0") + ' 0 2px;">' + groupLabel(ch) + "</div>";
    }
    const isAct = activeId === ch.id;
    const isSel = selId === ch.id;
    const badge = isAct ? '<span style="color:var(--accent,#7aa2f7);">　● 使用中</span>' : "";
    html += '<button type="button" data-id="' + esc(ch.id) + '" class="field-btn"' + (isSel ? ' style="border-color:var(--accent,#7aa2f7);"' : "") + ">"
      + '<b style="font-size:12.5px;">' + esc(ch.name) + badge + "</b>"
      + '<small style="color:var(--muted);font-size:11px;display:block;margin-top:1px;word-break:break-all;">' + esc(channelTag(ch)) + "</small></button>";
  });
  html += '<button type="button" data-new="1" class="field-btn" style="border-style:dashed;color:var(--muted);">＋ 新增图像渠道</button>';
  if (!isGuest && !chs.some(isGitee)) {
    html += '<button type="button" data-restore="1" class="field-btn" style="border-style:dashed;color:var(--muted);">恢复 Gitee 预设</button>';
  }
  return html;
}

/**
 * The detail pane for one channel: the preset branch edits the key and models only; a custom
 * channel gets the kind switch plus the OpenAI / ComfyUI field groups.
 * @param ch - the channel being inspected.
 * @param activeId - the channel requests use (drives the use/current button).
 * @param esc - the captured escaper.
 * @param comfyBase - the local ComfyUI default base the placeholder shows (endpoint table).
 */
export function detailHtml(ch: ImageChannel, activeId: string, esc: (value: unknown) => string, comfyBase: string): string {
  const gitee = isGitee(ch);
  const comfy = isComfy(ch);
  const active = activeId === ch.id;
  const useBtn = active
    ? '<span style="font-size:12px;color:var(--accent,#7aa2f7);">● 当前渠道</span>'
    : '<button class="smallbtn" type="button" data-act="use">使用此渠道</button>';
  let html = '<div style="font-weight:600;font-size:14px;">' + esc(ch.name)
    + '<span style="font-size:11px;color:var(--muted);font-weight:400;">　'
    + (gitee ? "内置预设 · 站点代理" : (comfy ? "自定义 · 本机 ComfyUI" : "自定义 · OpenAI 兼容"))
    + "</span></div>";

  if (gitee) {
    html += '<div style="font-size:12px;color:var(--muted);margin-top:4px;">站点代理：Endpoint 固定为 <code>https://ai.gitee.com/v1</code>，经部署的 <code>/img/v1</code> 代理调用。</div>';
    html += field("API Key", '<input id="imgChKey" type="password" placeholder="Gitee API Key" class="field-input field-input--fluid" value="' + esc(ch.key) + '">');
    html += field("模型列表（逗号分隔）", '<input id="imgChModels" placeholder="z-image-turbo, Qwen-Image-Edit-2511" class="field-input field-input--fluid" value="' + esc((ch.models || []).join(", ")) + '">');
    html += field("默认模型", '<select id="imgChModel" class="field-input field-input--fluid">' + modelOptionsHtml(ch, esc) + "</select>");
    html += field("改图模型", '<input id="imgChEditModel" placeholder="Qwen-Image-Edit-2511" class="field-input field-input--fluid" value="' + esc(ch.editModel) + '">');
    html += '<div class="btn-row" style="margin-top:12px;">' + useBtn
      + '<button class="smallbtn" type="button" data-act="save">保存</button>'
      + '<button class="smallbtn" type="button" data-act="test">测试</button></div>';
  } else {
    html += field("渠道名称", '<input id="imgChName" placeholder="渠道名称" class="field-input field-input--fluid" value="' + esc(ch.name) + '">');
    html += field("渠道类型", '<select id="imgChKind" class="field-input field-input--fluid">'
      + '<option value="openai"' + (comfy ? "" : " selected") + ">OpenAI 兼容</option>"
      + '<option value="comfyui"' + (comfy ? " selected" : "") + ">本地 ComfyUI</option></select>");
    html += field("Base URL", '<input id="imgChBase" placeholder="OpenAI 兼容填 .../v1；ComfyUI 填 ' + comfyBase + '" class="field-input field-input--fluid" value="' + esc(ch.baseUrl) + '">');
    html += '<div id="imgChOpenAiFields" style="display:' + (comfy ? "none" : "") + ';">';
    html += field("API Key", '<input id="imgChKey" type="password" placeholder="可留空（本地端点）" class="field-input field-input--fluid" value="' + esc(ch.key) + '">');
    html += field("模型列表（逗号分隔）", '<input id="imgChModels" placeholder="模型名，逗号分隔" class="field-input field-input--fluid" value="' + esc((ch.models || []).join(", ")) + '">');
    html += field("默认模型", '<select id="imgChModel" class="field-input field-input--fluid">' + modelOptionsHtml(ch, esc) + "</select>");
    html += "</div>";
    html += '<div id="imgChComfyFields" style="display:' + (comfy ? "" : "none") + ';">';
    html += field("ckpt 文件名", '<input id="imgChCkpt" placeholder="z-image-turbo-fp8-aio.safetensors" class="field-input field-input--fluid" value="' + esc(ch.ckpt) + '">');
    html += field("steps", '<input id="imgChSteps" type="number" min="1" max="80" value="' + (ch.steps || 9) + '" class="field-input field-input--fluid">');
    html += "</div>";
    html += '<div class="btn-row" style="margin-top:12px;">' + useBtn
      + '<button class="smallbtn" type="button" data-act="save">保存此渠道</button>'
      + '<button class="smallbtn" type="button" data-act="test">测试</button>'
      + '<button class="smallbtn danger" type="button" data-act="delete">删除</button></div>';
  }
  html += '<div id="imgChStatus" style="font-size:11px;color:var(--muted);margin-top:8px;"></div>';
  return html;
}

/** The registry shape the panel reads; re-exported so the panel imports one type source. */
export type ChannelsRegistry = Channels;
