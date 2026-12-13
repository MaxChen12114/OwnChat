/**
 * The composer paperclip: text/code files become structured attachments, images go through the
 * image quota, and a bad file produces a visible notice instead of a silent skip.
 *
 * The decisions live in the host file (`isTextFile`, `truncateForModel`, `imageRoom`); this module
 * owns the FileReader, the hidden file input and the two notices. Anything past the character budget
 * is truncated — and the user is told, because the old build only put the count in a chip's `title`,
 * which is invisible on a phone.
 * @module services/ui/chat-extras/files
 */
import type { AttachPort, ChatExtrasDeps } from "./deps";
import type { ChatExtrasApi } from "../chat-extras";

/** One image read: the data URL for this turn, the Blob for IndexedDB, the natural size. */
export interface ImageRead {
  name: string;
  dataUrl: string;
  blob: File;
  w: number;
  h: number;
}

/** The file-handling port. */
export interface FilesPort {
  /** The text attachment path (the "文件上传" entry). */
  handleFiles(files: unknown): void;
  /** The paperclip path: images first through the quota, then everything else as text. */
  handleComposerAttach(files: unknown): void;
  wireComposerAttach(): void;
  maxChars(): number;
  toast(message: string): void;
}

/** 4.83: the truncation threshold's single source of truth is attachments.js; read it at runtime. */
const FALLBACK_MAX_CHARS = 20000;

/** Images per message: the quota is images only, never "attachments in general". */
const MAX_IMAGES = 4;

/**
 * Build the file-handling port.
 * @param deps - the slice's platform surface.
 * @param engine - the host's pure decisions (`isTextFile` / `truncateForModel` / `imageRoom`).
 * @returns The paperclip and the two file notices.
 */
export function createFilesPort(deps: ChatExtrasDeps, engine: ChatExtrasApi): FilesPort {
  function maxChars(): number {
    try {
      const att = deps.attach();
      return (att && att.ATT_MAX_CHARS) || FALLBACK_MAX_CHARS;
    } catch (e) {
      return FALLBACK_MAX_CHARS;
    }
  }

  // 4.83: 截断可见反馈 —— 旧版只写 chip 的 title 悬浮提示,手机端无 hover 完全看不到
  function toast(message: string): void {
    const fb = deps.feedback();
    if (fb && typeof fb.toast === "function") {
      try {
        fb.toast(message, { ms: 4200 });
        return;
      } catch (e) { swallow("ui.chat-extras.files", e); }
    }
    deps.alert(message);
  }

  /** 2026-09-14 附件重构: 文本文件不再往输入框塞一行中文摘要,改为结构化附件。 */
  function handleFiles(files: unknown): void {
    const list = deps.filesOf(files);
    if (!list.length) return;
    const att: AttachPort | null = deps.attach();
    if (!att) {
      deps.alert(deps.t("attachment.moduleNotReady"));
      return;
    }
    const MAX = maxChars();
    const skipped: string[] = [];
    const truncatedNames: string[] = [];
    const jobs = list.map((f) => {
      if (!engine.isTextFile(f)) {
        skipped.push(f.name);
        return Promise.resolve(null);
      }
      return deps
        .readText(f)
        .then((txt) => {
          const r = engine.truncateForModel({ name: f.name, text: txt }, MAX);
          if (r && r.truncated) truncatedNames.push(deps.t("attachment.fileChars", { name: f.name, count: r.chars }));
          return r;
        })
        .catch(() => {
          skipped.push(deps.t("attachment.readFailedInline", { name: f.name }));
          return null;
        });
    });
    Promise.all(jobs).then((results) => {
      results.filter(Boolean).forEach((r) => {
        if (r && att.addText) att.addText(r);
      });
      if (truncatedNames.length) toast(deps.t("attachment.truncatedFiles", { max: MAX, list: truncatedNames.join(deps.t("common.listSeparator")) }));
      if (skipped.length) deps.alert(deps.t("attachment.skippedFiles", { list: skipped.join("\n") }));
    });
  }

  /** 读取图片: dataURL(本轮渲染/发送)+ Blob(存 IndexedDB 供刷新后还原)+ 原始宽高(卡片比例) */
  function readAsImage(file: File): Promise<ImageRead> {
    return deps.readDataUrl(file).then((dataUrl) => {
      return deps.measureImage(dataUrl).then((dim) => {
        return { name: file.name || deps.t("attachment.imageName"), dataUrl: dataUrl, blob: file, w: dim.w, h: dim.h };
      });
    });
  }

  /** 2026-09-14 附件重构: 图片统一进 window.attachSvc. */
  function handleComposerAttach(files: unknown): void {
    const list = deps.filesOf(files);
    if (!list.length) return;
    const att: AttachPort | null = deps.attach();
    if (!att) {
      deps.alert(deps.t("attachment.moduleNotReady"));
      return;
    }
    const imgs = list.filter((f) => engine.isImageFile(f));
    const others = list.filter((f) => !engine.isImageFile(f));
    if (imgs.length) {
      // 2026-09-14 fix: 图片配额只按「已附图片数」算。原用 att.count()(文件+图片总数)会让
      // 文本附件挤占图片名额 —— 先附 2 个文件后只能再加 2 张图,用户观感就是"只能传两张"。
      const used = att.countImages ? att.countImages() : 0;
      const take = imgs.slice(0, engine.imageRoom(used, MAX_IMAGES).take);
      if (take.length < imgs.length) {
        deps.alert(deps.t("attachment.tooManyImages", { max: MAX_IMAGES, take: take.length }));
      }
      take.forEach((f) => {
        readAsImage(f)
          .then((r) => {
            if (att.addImage) att.addImage(r);
          })
          .catch(() => {
            deps.alert(deps.t("attachment.imageReadFailed", { name: f.name }));
          });
      });
    }
    if (others.length) handleFiles(others); // 文本/代码/文档沿用①的结构化附件方案
  }

  function wireComposerAttach(): void {
    const btn = deps.byId("composerAttachBtn");
    const input = deps.byId("composerAttachInput");
    if (btn && input && !btn.__ceWired) {
      btn.__ceWired = true;
      btn.addEventListener("click", () => {
        input.click();
      });
      input.addEventListener("change", () => {
        handleComposerAttach(input.files);
        input.value = "";
      });
    }
  }

  return {
    handleFiles: handleFiles,
    handleComposerAttach: handleComposerAttach,
    wireComposerAttach: wireComposerAttach,
    maxChars: maxChars,
    toast: toast,
  };
}
