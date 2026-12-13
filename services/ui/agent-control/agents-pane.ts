/**
 * The 智能体 pane: the conversation's default model plus one reusable agent card per row, edited
 * in place.
 *
 * Why the conversation default lives here (owner's 2026-12-12 ruling): "工作会话 and 智能体 are the
 * same thing". A separate 工作会话 page with a per-agent exception table repeated what a card's own
 * model already says, so the page is gone; what remains is the one fact a card cannot carry — which
 * model an entire conversation defaults to (`cfw_conv_agent_models_v1`, the `""` slot). The
 * per-agent overrides the runtime still reads stay valid in storage; the console just no longer
 * offers a second place to edit them.
 *
 * Why cards live here and not in Settings: a card is an orchestration identity (name / model /
 * capability / scope / prompt) the owner reshapes while working, exactly like the model binding
 * above it. The pane is a thin editor over the `agentCardsSvc` store — every rule (unique id, tool
 * whitelist, stale model) lives in services/agent/agent-cards.ts, so the console cannot develop a
 * second opinion about what a valid card is.
 *
 * Editing state is pane-local (`editorId` / `editorNew`): the store is localStorage and the shell
 * re-renders this pane on demand, so an in-progress draft would be lost if it lived in the card
 * itself. Saving always re-reads from the store and redraws, which is what makes the list and the
 * form agree after a refused save.
 * @module services/ui/agent-control/agents-pane
 */
import type { AgentControlDeps } from "./deps";
import type { AgentCardRow } from "./rules";
import { agentCardRows, conversationRows } from "./rules";
import { groupBox, modelSelect, note, paneHead } from "./fields";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

export interface AgentsPane {
  renderAgentsTab(): void;
}

/** One line of text as the capability list's filter. */
function splitLines(text: string): string[] {
  const out: string[] = [];
  const parts = text.split(/\r?\n/);
  for (let i = 0; i < parts.length; i++) {
    const item = parts[i].trim();
    if (item && out.indexOf(item) < 0) out.push(item);
  }
  return out;
}

/**
 * Build the pane.
 * @param deps - platform ports.
 * @returns The one renderer the shell calls.
 */
export function createAgentsPane(deps: AgentControlDeps): AgentsPane {
  /** The card being edited ("" = none) and whether it is a not-yet-stored draft. */
  let editorId = "";
  let editorNew = false;
  /** The last refused save's reason; cleared when the editor opens or closes. */
  let errorText = "";
  /** Draft id sequence, so two quick "new" taps cannot collide. */
  let seq = 0;
  /** The conversation picked in the top row ("" = follow the active conversation). */
  let pickedConvId = "";

  const INPUT_STYLE = "padding:7px 9px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;width:100%;box-sizing:border-box;";
  const LABEL_STYLE = "font-size:12px;color:var(--muted);margin:6px 0 2px;";
  const SELECT_STYLE = "padding:7px 9px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;min-width:0;";

  function nextId(): string {
    seq++;
    return "agent-" + Date.now().toString(36) + "-" + seq;
  }

  function labelRow(text: string): HTMLElement {
    return domSvc.el("div", { style: LABEL_STYLE }, text);
  }

  function textField(value: string, placeholder: string): HTMLInputElement {
    const input = domSvc.el("input", { attrs: { type: "text", placeholder: placeholder }, style: INPUT_STYLE });
    input.value = value;
    return input;
  }

  function areaField(value: string, rows: number, placeholder: string): HTMLTextAreaElement {
    const area = domSvc.el("textarea", { attrs: { rows: String(rows), placeholder: placeholder }, style: INPUT_STYLE + "resize:vertical;font-family:inherit;" });
    area.value = value;
    return area;
  }

  function stop(e: Event): void {
    e.preventDefault();
  }

  /**
   * The top line: pick a conversation, then its default model. The pair is the only part of the
   * retired 工作会话 page that survives — a default is a per-conversation fact no card can hold.
   */
  function conversationRow(convs: ReturnType<typeof conversationRows>): HTMLElement {
    const at = deps.services.settingsAgentTools;
    const app = deps.services.app;
    const row = domSvc.el("div", { style: "display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px;" });
    row.appendChild(domSvc.el("span", { style: "font-size:12px;color:var(--muted);flex:none;" }, "会话"));
    // "会话" and "默认模型" stay whole text nodes (dictionary keys), never embedded in a sentence.

    let active = "";
    try {
      active = app && app.getActiveConvId ? app.getActiveConvId() : "";
    } catch (e) {
      active = "";
    }
    let picked = "";
    for (let i = 0; i < convs.length; i++) if (convs[i].convId === pickedConvId) picked = pickedConvId;
    if (!picked) for (let i = 0; i < convs.length; i++) if (convs[i].convId === active) picked = active;
    if (!picked && convs.length) picked = convs[0].convId;

    if (convs.length) {
      const select = domSvc.el("select", { style: SELECT_STYLE + "flex:1;max-width:260px;" });
      for (let i = 0; i < convs.length; i++) {
        const label = convs[i].name + (convs[i].charName ? " · " + convs[i].charName : "");
        select.appendChild(domSvc.el("option", { attrs: { value: convs[i].convId } }, label));
      }
      select.value = picked;
      deps.dom.on(select, "change", function () {
        pickedConvId = select.value;
        renderAgentsTab();
      });
      row.appendChild(select);
    } else {
      row.appendChild(domSvc.el("span", { style: "font-size:12px;color:var(--muted);" }, "还没有会话"));
    }

    row.appendChild(domSvc.el("span", { style: "font-size:12px;color:var(--muted);flex:none;margin-left:6px;" }, "默认模型"));
    if (at && picked) {
      row.appendChild(modelSelect(deps, {
        current: at.readConvAgentModel(picked, ""),
        inheritLabel: "跟随顶栏",
        onChange: function (value) {
          at.writeConvAgentModel(picked, "", value);
        },
      }));
    } else {
      const disabled = modelSelect(deps, { current: "", inheritLabel: "跟随顶栏", onChange: function () { return; } });
      disabled.disabled = true;
      row.appendChild(disabled);
    }
    return row;
  }

  /**
   * The form for one card. The form reads its inputs only at save time, so typing never causes a
   * re-render (which would drop focus and scroll position).
   * @param card - the stored card, or null for a new draft.
   */
  function editor(card: AgentCardRow | null): HTMLElement {
    const api = deps.services.agentCards;
    const box = groupBox();
    box.appendChild(domSvc.el("div", { style: "font-size:13px;font-weight:600;" }, card ? card.name : "新建智能体"));

    box.appendChild(labelRow("名称"));
    const nameInput = textField(card ? card.name : "", "");
    box.appendChild(nameInput);

    box.appendChild(labelRow("模型"));
    let pickedModel = card ? card.model : "";
    box.appendChild(modelSelect(deps, {
      current: pickedModel,
      inheritLabel: "跟随会话（默认）",
      onChange: function (value) { pickedModel = value; },
    }));

    box.appendChild(labelRow("能力（工具白名单）"));
    const toolsPort = deps.services.tools;
    const allIds: string[] = toolsPort ? Array.from(toolsPort.ids) : [];
    const selected: string[] = card ? card.capability.slice() : [];
    const names: string[] = [];
    for (let i = 0; i < selected.length; i++) if (names.indexOf(selected[i]) < 0) names.push(selected[i]);
    for (let i = 0; i < allIds.length; i++) if (names.indexOf(allIds[i]) < 0) names.push(allIds[i]);
    if (!toolsPort) box.appendChild(note("工具清单还没加载：现在只能取消已选的名字。"));
    const filter = textField("", "筛选工具…");
    box.appendChild(filter);
    const capList = domSvc.el("div", { style: "display:flex;flex-direction:column;max-height:220px;overflow:auto;border:1px solid var(--border,#333);border-radius:8px;padding:2px 8px;margin-top:4px;" });
    const capRows: Array<{ line: HTMLElement; name: string; input: HTMLInputElement }> = [];
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      const line = domSvc.el("label", { style: "display:flex;align-items:center;gap:8px;font-size:12px;min-height:32px;cursor:pointer;" });
      const input = domSvc.el("input");
      input.type = "checkbox";
      input.checked = selected.indexOf(name) >= 0;
      line.appendChild(input);
      line.appendChild(domSvc.el("span", { style: "min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" }, name));
      capList.appendChild(line);
      capRows.push({ line: line, name: name, input: input });
    }
    deps.dom.on(filter, "input", function () {
      const q = filter.value.trim().toLowerCase();
      for (let i = 0; i < capRows.length; i++) {
        capRows[i].line.style.display = !q || capRows[i].name.toLowerCase().indexOf(q) >= 0 ? "" : "none";
      }
    });
    box.appendChild(capList);

    box.appendChild(labelRow("负责范围"));
    box.appendChild(labelRow("路径前缀（每行一个）"));
    const pathsArea = areaField(card ? card.scopePaths.join("\n") : "", 3, "src/prompts\nservices/ui");
    box.appendChild(pathsArea);
    box.appendChild(labelRow("话题关键词（每行一个）"));
    const topicsArea = areaField(card ? card.scopeTopics.join("\n") : "", 2, "文案\n架构");
    box.appendChild(topicsArea);
    box.appendChild(labelRow("自由说明"));
    const scopeNote = textField(card ? card.scopeNote : "", "");
    box.appendChild(scopeNote);

    box.appendChild(labelRow("系统提示"));
    const promptArea = areaField(card ? card.prompt : "", 5, "");
    box.appendChild(promptArea);

    const bar = domSvc.el("div", { style: "display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px;" });
    const save = domSvc.el("button", { class: "ue-btn ue-btn-primary", attrs: { type: "button" } }, "保存");
    const cancel = domSvc.el("button", { class: "ue-btn ue-btn-ghost", attrs: { type: "button" } }, "取消");
    bar.appendChild(save);
    bar.appendChild(cancel);
    let deleteBtn: HTMLButtonElement | null = null;
    if (card) {
      deleteBtn = domSvc.el("button", { class: "ue-btn ue-btn-ghost", attrs: { type: "button" } }, "删除");
      bar.appendChild(deleteBtn);
    }
    box.appendChild(bar);
    const errorLine = domSvc.el("div", { style: "font-size:12px;color:var(--danger,#ff7777);margin-top:6px;" });
    errorLine.textContent = errorText;
    box.appendChild(errorLine);

    function close(): void {
      editorId = "";
      editorNew = false;
      errorText = "";
      renderAgentsTab();
    }

    deps.dom.on(cancel, "click", close);
    deps.dom.on(save, "click", function () {
      if (!api) return;
      const capability: string[] = [];
      for (let i = 0; i < capRows.length; i++) {
        if (capRows[i].input.checked) capability.push(capRows[i].name);
      }
      const scope = {
        paths: splitLines(pathsArea.value),
        topics: splitLines(topicsArea.value),
        note: scopeNote.value,
      };
      const result = api.writeAgentCard({
        id: card ? card.id : editorId,
        name: nameInput.value,
        model: pickedModel,
        capability: capability,
        scope: scope,
        prompt: promptArea.value,
      });
      if (!result.ok) {
        errorText = result.error || "保存被拒绝";
        errorLine.textContent = errorText;
        return;
      }
      close();
    });
    if (deleteBtn) {
      // Two-step delete: the first tap only arms the button, so a mis-tap cannot remove a card.
      let armed = false;
      deps.dom.on(deleteBtn, "click", function (e) {
        stop(e);
        if (!api) return;
        if (!armed) {
          armed = true;
          deleteBtn.textContent = "确认删除";
          deleteBtn.style.color = "var(--danger,#ff7777)";
          return;
        }
        api.deleteAgentCard(card ? card.id : "");
        close();
      });
    }
    return box;
  }

  /** The read-only row: identity first, then what the card will actually do. */
  function cardBox(card: AgentCardRow): HTMLElement {
    const box = groupBox();
    const head = domSvc.el("div", { style: "display:flex;align-items:center;gap:8px;flex-wrap:wrap;" });
    head.appendChild(domSvc.el("span", { style: "font-size:13px;font-weight:600;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" }, card.name));
    if (card.stale) head.appendChild(domSvc.el("span", { style: "font-size:11px;opacity:.7;" }, "（已不在模型池）"));
    const edit = domSvc.el("button", { class: "ue-btn ue-btn-ghost", attrs: { type: "button" } }, "编辑");
    deps.dom.on(edit, "click", function () {
      editorId = card.id;
      editorNew = false;
      errorText = "";
      renderAgentsTab();
    });
    head.appendChild(edit);
    box.appendChild(head);

    // Model line: label and value are separate nodes (the value may be a model id, which is data).
    const modelLine = domSvc.el("div", { style: "font-size:12px;color:var(--muted);" });
    modelLine.appendChild(domSvc.text("模型："));
    modelLine.appendChild(domSvc.el("span", { style: "color:inherit;" }, card.model || "跟随会话"));
    box.appendChild(modelLine);

    const toolsLine = domSvc.el("div", { style: "font-size:12px;color:var(--muted);" });
    toolsLine.appendChild(domSvc.text("工具白名单："));
    toolsLine.appendChild(domSvc.el("span", { style: "color:inherit;" }, card.capability.length ? card.capability.join("、") : "不限工具"));
    box.appendChild(toolsLine);

    if (card.scopePaths.length) {
      const line = domSvc.el("div", { style: "font-size:12px;color:var(--muted);" });
      line.appendChild(domSvc.text("路径："));
      line.appendChild(domSvc.el("span", { style: "color:inherit;" }, card.scopePaths.join("、")));
      box.appendChild(line);
    }
    if (card.scopeTopics.length) {
      const line = domSvc.el("div", { style: "font-size:12px;color:var(--muted);" });
      line.appendChild(domSvc.text("话题："));
      line.appendChild(domSvc.el("span", { style: "color:inherit;" }, card.scopeTopics.join("、")));
      box.appendChild(line);
    }
    if (card.scopeNote) {
      box.appendChild(domSvc.el("div", { style: "font-size:12px;color:var(--muted);" }, card.scopeNote));
    }
    return box;
  }

  function renderAgentsTab(): void {
    const root = deps.dom.byId("acBody");
    if (!root) return;
    domSvc.clear(root);
    root.appendChild(paneHead("agents", "智能体", "可复用的智能体及其模型与能力。"));

    const at = deps.services.settingsAgentTools;
    const app = deps.services.app;
    let convs: ReturnType<typeof conversationRows> = [];
    if (app) {
      try {
        convs = conversationRows(app.listConversations());
      } catch (e) {
        convs = [];
      }
    }
    if (at && app) root.appendChild(conversationRow(convs));
    else if (!at) root.appendChild(note("设置服务还没加载：等页面启动完成后再打开这个窗口。"));
    else root.appendChild(note("聊天引擎还没加载：等页面启动完成后再打开这个窗口。"));

    const api = deps.services.agentCards;
    if (!api) {
      root.appendChild(note("智能体服务还没加载：等页面启动完成后再打开这个窗口。"));
      return;
    }
    const cards = agentCardRows(api.readAgentCards());

    const toolbar = domSvc.el("div", { style: "display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:16px;" });
    toolbar.appendChild(domSvc.el("span", { style: "font-size:13px;font-weight:600;flex:1;min-width:0;" }, "智能体卡片"));
    const add = domSvc.el("button", { class: "ue-btn ue-btn-primary", attrs: { type: "button" } }, "新建智能体");
    deps.dom.on(add, "click", function () {
      editorId = nextId();
      editorNew = true;
      errorText = "";
      renderAgentsTab();
    });
    toolbar.appendChild(add);
    root.appendChild(toolbar);

    if (editorNew) root.appendChild(editor(null));

    if (!cards.length) {
      if (!editorNew) root.appendChild(note("还没有智能体卡片"));
      return;
    }
    const wrap = domSvc.el("div", { style: "display:flex;flex-direction:column;gap:10px;margin-top:10px;" });
    for (let i = 0; i < cards.length; i++) {
      if (!editorNew && editorId === cards[i].id) wrap.appendChild(editor(cards[i]));
      else wrap.appendChild(cardBox(cards[i]));
    }
    root.appendChild(wrap);
  }

  return { renderAgentsTab: renderAgentsTab };
}
