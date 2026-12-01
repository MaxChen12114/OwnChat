/**
 * The six file tools the model sees, plus the disk export: the argument parsing, the pagination
 * hints, the search budget and the registration that contains a duplicate name.
 *
 * Why the tool layer is separate from the file operations: these are prompts as much as code — the
 * descriptions, the "先搜后读" hints, the exact wording a failed edit returns — and every one of
 * them is user-visible through the model. The file operations underneath never throw; the outer
 * edges (a result object, an `onToolError` hook) are this module's job.
 * @module services/data/agent-workspace/tools
 */
import type {
  ExportOutcome,
  SearchBlock,
  ToolDef,
  ToolRegistryPort,
  WorkspacePorts,
} from "./types";
import { normPath, recOf } from "../agent-workspace";
import { numOf, strOf } from "./values";
import type { WorkspaceFiles } from "./files";

/**
 * Build the tool set over the file operations.
 * @param ports - the text-search port, the disk export and the tool-error hook.
 * @param files - the current-file operations the tools drive.
 * @returns `defineTools`, which registers every tool one `try` at a time.
 */
export function createWorkspaceTools(ports: WorkspacePorts, files: WorkspaceFiles): { defineTools(registry: ToolRegistryPort | null): void } {
  function listFiles(): Promise<unknown> {
    return files.list().then((arr) => {
      if (!arr.length) return { ok: true, files: [], note: "工作区还是空的。用 write_file 写入第一个文件。" };
      return { ok: true, count: arr.length, files: arr };
    });
  }

  function readFile(args: unknown): Promise<unknown> {
    const a = recOf(args);
    return files.read(a["path"]).then((r) => {
      if (!r) return { ok: false, error: "文件不存在: " + normPath(a["path"]) };
      const TS = ports.text();
      if (!TS) return { ok: false, error: "text-search 模块未加载（分页读不可用）" };
      const sl = TS.sliceLines(r.content, a["offset"], a["limit"]);
      const out: Record<string, unknown> = {
        ok: true,
        path: r.path,
        bytes: r.bytes,
        totalLines: sl.total,
        from: sl.from,
        to: sl.to,
        text: sl.text,
      };
      if (sl.more) {
        out["truncated"] = true;
        out["nextOffset"] = sl.to + 1;
        out["hint"] =
          "共 " +
          sl.total +
          " 行，本次返回第 " +
          sl.from +
          "–" +
          sl.to +
          " 行；继续读用 read_file(offset=" +
          (sl.to + 1) +
          ")，或先 search_file 定位再读窗口。";
      } else if (sl.from > 1) {
        out["hint"] = "已到文件末尾（共 " + sl.total + " 行）。";
      }
      if (sl.clippedLines) out["clippedLines"] = sl.clippedLines;
      if (sl.droppedByBytes) {
        out["hint"] =
          (out["hint"] ? out["hint"] + " " : "") +
          "（单窗字节上限 " +
          TS.LIMITS.READ_MAX_BYTES +
          "，本次少返回 " +
          sl.droppedByBytes +
          " 行）";
      }
      return out;
    });
  }

  function searchFile(args: unknown): Promise<unknown> {
    const a = recOf(args);
    const pattern = strOf(a["pattern"]);
    if (!pattern) return Promise.resolve({ ok: false, error: "缺少 pattern" });
    const TS = ports.text();
    if (!TS) return Promise.resolve({ ok: false, error: "text-search 模块未加载（检索不可用）" });
    return files.list().then((found) => {
      let picked = found;
      const rawPath = a["path"];
      if (rawPath) {
        const p = normPath(rawPath);
        const re = TS.globToRe(p);
        const exact = picked.filter((f) => f.path === p);
        if (exact.length) picked = exact;
        else if (re) picked = picked.filter((f) => re.test(f.path));
        else picked = picked.filter((f) => f.path.indexOf(p) >= 0);
      }
      if (!picked.length) {
        return { ok: true, files: [], totalMatches: 0, note: "没有匹配的文件（先 list_files 看工作区里有什么）" };
      }
      const max = Math.max(
        1,
        Math.min(TS.LIMITS.SEARCH_HARD_MAX, parseInt(strOf(a["max_results"]), 10) || TS.LIMITS.SEARCH_DEF_MAX)
      );
      const ctx = a["context"] == null ? TS.LIMITS.SEARCH_CTX_DEF : a["context"];
      let remaining = max;
      const blocks: SearchBlock[] = [];
      let total = 0;
      let degraded: string | null = null;
      let scanned = 0;
      let perFileTruncated = false;

      const step = (i: number): Promise<void> => {
        if (i >= picked.length || remaining <= 0) return Promise.resolve();
        const f = picked[i];
        return files.read(f.path)
          .then((r) => {
            if (!r) return;
            scanned++;
            const res = TS.searchText(r.content, {
              pattern,
              regex: !!a["regex"],
              ignore_case: !!a["ignore_case"],
              context: ctx,
              max_results: remaining,
            });
            if (res.degraded && !degraded) degraded = f.path + "：" + res.degraded;
            total += res.total;
            if (res.matches.length) {
              const blk: SearchBlock = {
                path: f.path,
                totalLines: res.totalLines,
                matchCount: res.total,
                matches: res.matches,
              };
              if (res.truncated) {
                blk.truncated = true;
                perFileTruncated = true;
              }
              blocks.push(blk);
              remaining -= res.matches.length;
            }
          })
          .then(() => step(i + 1));
      };

      return step(0).then(() => {
        // Output budget matches the kernel's per-tool-result cap: past it the kernel would keep the
        // head and tail and cut the middle out, so trim by item here and say so.
        const fit = TS.fitBlocks(blocks, TS.LIMITS.SEARCH_OUT_BUDGET);
        const out: Record<string, unknown> = {
          ok: true,
          totalMatches: total,
          filesScanned: scanned,
          files: fit.blocks,
        };
        if (fit.truncated) {
          out["truncated"] = true;
          out["hint"] =
            "命中过多，输出已按预算（" + TS.LIMITS.SEARCH_OUT_BUDGET + " 字符）截断；请收窄 pattern 或加 path 限定文件。";
        } else if (perFileTruncated) {
          out["truncated"] = true;
          out["hint"] =
            "部分文件命中数超过返回上限（见各文件 matchCount）；收窄 pattern 或调大 max_results（上限 " +
            TS.LIMITS.SEARCH_HARD_MAX +
            "）。";
        } else if (remaining <= 0) {
          out["hint"] =
            "已达 max_results 上限（" + max + "）；收窄 pattern 或调大 max_results（上限 " + TS.LIMITS.SEARCH_HARD_MAX + "）。";
        }
        if (!total) {
          out["note"] =
            "没有命中（模式：" +
            (a["regex"] ? "正则" : "字面") +
            "）。换关键词、去掉大小写限制，或确认真的是这个文件。";
        } else {
          out["readHint"] = "读窗口：read_file(path, offset=命中行-" + (numOf(ctx) + 1) + ", limit=" + (numOf(ctx) * 2 + 10) + ")。";
        }
        if (degraded) out["degraded"] = degraded;
        return out;
      });
    });
  }

  function writeFile(args: unknown): Promise<unknown> {
    const a = recOf(args);
    return files.write(a["path"], a["content"]).then((r) => {
      if (!r.ok) return r;
      return {
        ok: true,
        path: r.path,
        bytes: r.bytes,
        note: "已写入工作区,可用 read_file 读回或 export_file 导出到磁盘",
      };
    });
  }

  function editFile(args: unknown): Promise<unknown> {
    const a = recOf(args);
    return files.read(a["path"]).then((r): unknown => {
      if (!r) return { ok: false, error: "文件不存在: " + normPath(a["path"]) };
      const oldS = strOf(a["old_string"]);
      if (!oldS) return { ok: false, error: "old_string 不能为空" };
      const cnt = r.content.split(oldS).length - 1;
      if (cnt === 0) return { ok: false, error: "没找到 old_string(注意空格/换行要完全一致)" };
      if (cnt > 1 && a["replace_all"] !== true) {
        return {
          ok: false,
          error:
            "old_string 在文件里出现了 " +
            cnt +
            " 次,不唯一。请把上下文补足让它唯一,或传 replace_all:true；也可以先用 search_file 看各处命中行号再补足上下文。",
        };
      }
      const next =
        a["replace_all"] === true
          ? r.content.split(oldS).join(strOf(a["new_string"]))
          : r.content.replace(oldS, strOf(a["new_string"]));
      return files.writeInternal(a["path"], next, "edit").then((w): unknown => {
        if (w.ok === false) return w;
        return { ok: true, path: w.path, replaced: cnt, bytes: w.bytes };
      });
    });
  }

  function deleteFile(args: unknown): Promise<unknown> {
    const a = recOf(args);
    return files.remove(a["path"]).then((r) => (r.ok ? { ok: true, path: r.path, note: "已删除" } : r));
  }

  /**
   * Export a workspace file to the real disk. The browser-side split (Tauri dialog on desktop,
   * download on the web) belongs to the wiring layer, which reports a cancelled save as a failure
   * rather than a success.
   */
  function exportFile(args: unknown): Promise<unknown> {
    const a = recOf(args);
    return files.read(a["path"]).then((r): ExportOutcome | Promise<ExportOutcome> => {
      if (!r) return { ok: false, error: "文件不存在: " + normPath(a["path"]) };
      const fallback = r.path.split("/").pop() || "file.txt";
      const name = strOf(a["filename"]) || fallback;
      return ports.exportFile(name, r.content);
    });
  }

  const DEFS: ToolDef[] = [
    {
      name: "list_files",
      description: "列出当前会话工作区里的文件(路径 / 大小 / 最后修改时间)。工作区存于统一存储,按会话隔离。",
      parameters: { type: "object", properties: {} },
      run: () => listFiles(),
    },
    {
      name: "read_file",
      description:
        "读取工作区文件（**按行分页**）。默认返回前 400 行；文件更长时结果里带 totalLines 与 nextOffset，" +
        "继续读就把 offset 传成 nextOffset。要找内容先用 search_file（先搜后读，比整读省得多，也不会被截断挖掉中段）。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "工作区内的文件路径,如 report.md / src/app.js" },
          offset: { type: "integer", description: "起始行号（1 起，默认 1）" },
          limit: { type: "integer", description: "最多返回多少行（默认 400，上限 2000）" },
        },
        required: ["path"],
      },
      run: (args) => readFile(args),
    },
    {
      name: "search_file",
      description:
        "在工作区文件里检索（grep 语义）：返回命中**行号 + 上下文**。" +
        "默认**字面**匹配（快、零误报）；regex:true 才按正则解释 pattern（带长度上限与嵌套量词拒绝，防回溯炸弹）。" +
        "用法：大文件先 search 定位 → read_file(path, offset=命中行-15, limit=40) 读窗口；不要整读大文件。",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "要找的内容（默认字面文本；regex:true 时为正则）" },
          path: { type: "string", description: "可选：只搜某个文件（精确路径、glob 如 *.md / src/*，或路径片段）" },
          regex: { type: "boolean", description: "true=按正则解释 pattern（默认 false=字面）" },
          ignore_case: { type: "boolean", description: "忽略大小写" },
          context: { type: "integer", description: "每个命中的上下文行数（默认 2，上限 10；0=不要上下文）" },
          max_results: { type: "integer", description: "最多返回多少条命中（默认 30，上限 100）" },
        },
        required: ["pattern"],
      },
      run: (args) => searchFile(args),
    },
    {
      name: "write_file",
      description:
        "把内容写入当前会话工作区(统一存储,真持久化,可被 read_file 立刻读回)。" +
        "适合产出报告/代码/数据,或作为多步任务的中间产物。要导出到真实磁盘用 export_file。",
      destructive: true,
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "工作区内的文件路径,如 report.md / src/app.js" },
          content: { type: "string", description: "文件内容(UTF-8 文本)" },
        },
        required: ["path", "content"],
      },
      run: (args) => writeFile(args),
    },
    {
      name: "edit_file",
      description:
        "在工作区文件里做精确替换(把 old_string 换成 new_string)。old_string 必须在文件里唯一出现,否则报错让你补足上下文。是最常用的「改文件」工具。",
      destructive: true,
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "工作区内的文件路径" },
          old_string: { type: "string", description: "要被替换的原文(需在文件中唯一)" },
          new_string: { type: "string", description: "替换成的新内容" },
          replace_all: { type: "boolean", description: "true = 替换全部出现(默认 false,要求唯一)" },
        },
        required: ["path", "old_string", "new_string"],
      },
      run: (args) => editFile(args),
    },
    {
      name: "delete_file",
      description: "从工作区删除一个文件。",
      destructive: true,
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "工作区内的文件路径" } },
        required: ["path"],
      },
      run: (args) => deleteFile(args),
    },
    {
      name: "export_file",
      description:
        "把工作区文件导出到**真实磁盘**(桌面端弹保存对话框,网页端触发下载)。要落盘给用户时才用;" +
        "只是产出中间文件请用 write_file(写工作区,不需要用户干预)。",
      destructive: true,
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "工作区内要导出的文件路径" },
          filename: { type: "string", description: "另存为的文件名(默认用 path 的文件名)" },
        },
        required: ["path"],
      },
      run: (args) => exportFile(args),
    },
  ];

  /** Register every file tool. One failure is contained: the rest still register. */
  function defineTools(registry: ToolRegistryPort | null): void {
    if (!registry || typeof registry.define !== "function") return;
    for (const def of DEFS) {
      try {
        registry.define(def);
      } catch (e) {
        ports.onToolError(def.name, e);
      }
    }
  }

  return { defineTools: defineTools };
}
