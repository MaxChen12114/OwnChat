// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/chat-extras.ts (the text/
// image file predicates, the truncation budget, the image quota, the conflict preview and the slot
// label) plus the typed factories under services/ui/chat-extras/: files.ts (the paperclip, the two
// FileReader paths and the two notices) and conflict.ts (the sync-conflict modal), assembled by
// product.ts. deps.ts is the one file that reads `attachSvc`, `feedbackSvc`, `syncSvc`, the
// conversation registry string, the readers and the document.
//
// ① 文件上传: 读纯文本/代码文件 → 结构化附件(window.attachSvc),完全不碰发送核心
// ② 图片: 回形针入口,配额只按已附图片数算,Blob 存 IndexedDB 供刷新后还原
// ③ 聊天同步冲突: sync.js emit "chat-conflict" → 面板让用户裁决保留哪份
// The product is private: every entry point is internal, so this file only starts it.
(function () {
  "use strict";

  initChatExtras();
})();


declare const initChatExtras: () => void;
export type {};
