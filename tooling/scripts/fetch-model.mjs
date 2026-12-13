#!/usr/bin/env node
// 手动工具，不进 CI：要联网、产物整体 gitignore（public/models/），未拉取是合法状态，所以
// run-regression.mjs 不登记它 —— 没有可断言的东西，登记只会让 gate 依赖网络。
// 也不是死脚本：tooling/l0/artifacts.json 把 public/models/ 的 producedBy 指到这里（optional），
// 删掉它会让「public 产物出处」检查失去解释者，请保留。
//
// tooling/scripts/fetch-model.mjs — pull the embedding model into public/models/ (never committed).
//
// Why this exists: the 43MB binary cannot live in the repo (clone size, Cloudflare's 25MiB
// per-file limit, and a language-model change would force a release). Anyone who wants the vector
// leg should still get it with one command, so the download is a script.
//
// What it pulls:
//   public/models/Xenova/bge-small-zh-v1.5/   Chinese embedding model (24MB quantized) + tokenizer
//   public/models/tf/                         the webpack bundle shipped by transformers.js + onnxruntime wasm
//
// Another language: change MODEL (English is bge-small-en-v1.5; multilingual bge-m3 is much bigger).
//
// Usage: node tooling/scripts/fetch-model.mjs [--force]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = path.join(ROOT, "public", "models");
const FORCE = process.argv.includes("--force");

// huggingface.co is unreachable on some networks, hence the mirror; override with HF_ENDPOINT.
const HF = (process.env.HF_ENDPOINT || "https://hf-mirror.com").replace(/\/+$/, "");
const NPM = (process.env.NPM_MIRROR || "https://registry.npmmirror.com").replace(/\/+$/, "");
const MODEL = process.env.MEM_MODEL || "Xenova/bge-small-zh-v1.5";
const TF_VER = "2.17.2";
const ORT_VER = "1.14.0";

async function dl(url, dest) {
  if (!FORCE && fs.existsSync(dest) && fs.statSync(dest).size > 0) {
    console.log("  · 已存在，跳过 " + path.relative(ROOT, dest));
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const t0 = Date.now();
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error("下载失败 " + res.status + " " + url);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
  console.log("  ✓ " + path.relative(ROOT, dest) + "  " + (buf.length / 1024 / 1024).toFixed(1) + "MB  " +
    ((Date.now() - t0) / 1000).toFixed(1) + "s");
}

async function main() {
  console.log("[fetch-model] 输出目录 " + OUT);
  console.log("[fetch-model] 模型 " + MODEL);

  // 1) The model itself, in HF layout: config / tokenizer / onnx.
  const files = ["config.json", "tokenizer.json", "tokenizer_config.json", "onnx/model_quantized.onnx"];
  for (const f of files) {
    await dl(HF + "/" + MODEL + "/resolve/main/" + f, path.join(OUT, MODEL, f));
  }

  // 2) The transformers.js webpack bundle: it carries onnxruntime-web inline, so the browser can
  // import it directly with no bare specifier to resolve.
  const tfOut = path.join(OUT, "tf");
  if (!FORCE && fs.existsSync(path.join(tfOut, "transformers.min.js")) && fs.existsSync(path.join(tfOut, "ort-wasm-simd.wasm"))) {
    console.log("  · 已存在，跳过 public/models/tf/");
    console.log("[fetch-model] 完成。");
    return;
  }
  const tmp = path.join(ROOT, ".tmp-fetch-model");
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const tgz = path.join(tmp, "tf.tgz");
  console.log("[fetch-model] 取 @xenova/transformers@" + TF_VER);
  const r1 = await fetch(NPM + "/@xenova/transformers/-/transformers-" + TF_VER + ".tgz");
  if (!r1.ok) throw new Error("npm 包下载失败 " + r1.status);
  fs.writeFileSync(tgz, Buffer.from(await r1.arrayBuffer()));
  // Unpack with the system tar (Windows 10 ships one).
  const { execFileSync } = await import("node:child_process");
  // Windows tar reads "C:\..." as a remote spec, hence cwd plus a bare filename.
  execFileSync("tar", ["-xzf", "tf.tgz"], { cwd: tmp, stdio: "ignore" });
  const dist = path.join(tmp, "package", "dist");
  fs.mkdirSync(tfOut, { recursive: true });
  fs.copyFileSync(path.join(dist, "transformers.min.js"), path.join(tfOut, "transformers.min.js"));
  // Keep only the simd and plain wasm: the threaded build needs COOP/COEP headers, which this app does not send.
  for (const w of ["ort-wasm-simd.wasm", "ort-wasm.wasm"]) {
    const src = path.join(dist, w);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tfOut, w));
  }
  console.log("  ✓ public/models/tf/transformers.min.js + " + ORT_VER + " wasm");
  fs.rmSync(tmp, { recursive: true, force: true });

  console.log("[fetch-model] 完成。向量腿会自动启用（public/models/ 存在即可）。");
}

main().catch((e) => { console.error("[fetch-model] 失败：" + (e && e.message || e)); process.exit(1); });
