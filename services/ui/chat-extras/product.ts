/**
 * The chat-extras product: the engine decisions, the paperclip and the sync-conflict panel.
 *
 * Boot order, unchanged: the paperclip wires immediately (the button and input are in the markup),
 * and the conflict panel waits for `syncSvc` — sync.js may mount after this script, so the old file
 * retried once a second up to fifteen times. That retry loop is here because it is a decision, not a
 * platform access.
 * @module services/ui/chat-extras/product
 */
import type { ChatExtrasDeps } from "./deps";
import { createChatExtras } from "../chat-extras";
import type { ChatExtrasApi } from "../chat-extras";
import { createFilesPort } from "./files";
import type { FilesPort } from "./files";
import { createConflictPort } from "./conflict";
import type { ConflictPort } from "./conflict";

/** The product's public surface: the engine factory plus the two wired halves. */
export interface ChatExtrasProduct {
  engine: ChatExtrasApi;
  files: FilesPort;
  conflict: ConflictPort;
}

/** The retry budget for the sync mount (15 × 1s, as before). */
const SYNC_WIRE_TRIES = 15;
const SYNC_WIRE_MS = 1000;

/**
 * Build the chat-extras product and start it.
 * @param deps - the platform surface resolved by the adapter.
 * @returns The engine and the two ports (the createChatExtras global is the engine itself).
 */
export function createChatExtrasProduct(deps: ChatExtrasDeps): ChatExtrasProduct {
  const engine = createChatExtras();
  const files = createFilesPort(deps, engine);
  const conflict = createConflictPort(deps, engine);

  // 2026-09-14: 左栏「文件上传」「多开聊天」两个按钮已移除(前者由输入框回形针取代、后者由左栏常驻
  // 会话列表取代)。这里只留回形针与同步冲突面板。
  function wire(): void {
    files.wireComposerAttach();
    // 4.76: 等 sync.js 就绪后绑定聊天冲突事件(启动顺序不确定,轮询重试)
    let tries = 0;
    const tryWireCf = (): void => {
      if (deps.conflictSync()) conflict.wireSyncConflicts();
      else if (tries++ < SYNC_WIRE_TRIES) deps.setTimeout(tryWireCf, SYNC_WIRE_MS);
    };
    tryWireCf();
  }

  if (deps.readyState() === "loading") deps.onDoc("DOMContentLoaded", wire);
  else wire();
  return { engine: engine, files: files, conflict: conflict };
}
