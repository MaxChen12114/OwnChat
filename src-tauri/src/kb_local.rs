// Knowledge-base folder bridge (2026-11-26).
//
// Why the shell does this: the knowledge-base manager binds a *folder*, and the packaged WebView2
// app cannot rely on the browser's File System Access API (`showDirectoryPicker` is not part of the
// embedded browser's contract). The shell already owns native dialogs, so it also owns the three
// operations a folder needs:
//   `kb_pick_dir`  — native folder picker; returns the absolute path and its display name.
//   `kb_scan_dir`  — recursive listing (rel path / size / mtime) with the same pruning the web
//                    adapter applies (hidden entries, dependency directories) plus a hard file cap.
//   `kb_read_file` — bytes of one file, base64-wrapped, bounded.
//
// Safety boundary: every read is resolved *under the root the user picked*. Each path component must
// be `Normal` (no `..`, no root/prefix component), and the canonicalised target is checked against
// the canonicalised root again — a symlink inside the folder cannot walk out of it. Reading is
// capped at 1.5 MB because the JS side decodes text in memory; larger files are refused loudly.
//
// Chunking / ranking / storage never happen here: the shell only hands bytes to the service layer.

use serde::Serialize;
use std::path::{Component, Path};
use tauri_plugin_dialog::DialogExt;

/// Upper bound for one scan. The service caps indexing at 800 files; the extra headroom lets the
/// planner report "over the cap" honestly instead of the listing quietly stopping at exactly 800.
const MAX_SCAN_FILES: usize = 4000;
/// One file, bytes. The service refuses anything over 512 KB before it reads; this is the backstop
/// for a caller that bypasses the planner.
const MAX_READ_BYTES: u64 = 1_500_000;

#[derive(Clone, Serialize)]
pub struct KbPicked {
    pub path: String,
    pub name: String,
}

#[derive(Clone, Serialize)]
pub struct KbFileEntry {
    pub rel: String,
    pub size: u64,
    pub mtime: u64,
}

#[derive(Clone, Serialize)]
pub struct KbScanResult {
    pub entries: Vec<KbFileEntry>,
    pub truncated: bool,
}

#[derive(Clone, Serialize)]
pub struct KbFileBytes {
    pub b64: String,
    pub size: u64,
}

/// Native folder picker. Cancel resolves to `None`; a real dialog failure is an error.
#[tauri::command]
pub async fn kb_pick_dir(app: tauri::AppHandle) -> Result<Option<KbPicked>, String> {
    #[cfg(desktop)]
    {
        let picked = app.dialog().file().blocking_pick_folder();
        let Some(fp) = picked else { return Ok(None) };
        let path = fp.into_path().map_err(|e| e.to_string())?;
        let name = path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string_lossy().to_string());
        Ok(Some(KbPicked {
            path: path.to_string_lossy().to_string(),
            name,
        }))
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Err("当前平台不支持选择文件夹".into())
    }
}

fn pruned(name: &str, exclude: &[String]) -> bool {
    if name.starts_with('.') {
        return true;
    }
    let lower = name.to_lowercase();
    exclude.iter().any(|x| x.to_lowercase() == lower)
}

fn walk(
    root: &Path,
    dir: &Path,
    depth: u32,
    max_depth: u32,
    cap: usize,
    exclude: &[String],
    out: &mut Vec<KbFileEntry>,
    truncated: &mut bool,
) {
    if *truncated {
        return;
    }
    let rd = match std::fs::read_dir(dir) {
        Ok(r) => r,
        Err(_) => return, // an unreadable subdirectory is skipped, not fatal
    };
    let mut items: Vec<_> = rd.flatten().collect();
    items.sort_by_key(|e| e.file_name());
    for entry in items {
        let name = entry.file_name().to_string_lossy().to_string();
        if pruned(&name, exclude) {
            continue;
        }
        let path = entry.path();
        let md = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        if md.is_dir() {
            if depth >= max_depth {
                continue;
            }
            walk(root, &path, depth + 1, max_depth, cap, exclude, out, truncated);
            continue;
        }
        if !md.is_file() {
            continue;
        }
        if out.len() >= cap {
            *truncated = true;
            return;
        }
        let rel = match path.strip_prefix(root) {
            Ok(p) => p.to_string_lossy().replace('\\', "/"),
            Err(_) => continue,
        };
        if rel.is_empty() {
            continue;
        }
        let mtime = md
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        out.push(KbFileEntry {
            rel,
            size: md.len(),
            mtime,
        });
    }
}

/// Recursive listing. `exclude` is the service's dependency-directory table, so the shell never
/// walks `node_modules` just to have JS throw the entries away.
#[tauri::command]
pub fn kb_scan_dir(
    path: String,
    exclude: Option<Vec<String>>,
    max_files: Option<usize>,
    max_depth: Option<u32>,
) -> Result<KbScanResult, String> {
    if path.trim().is_empty() {
        return Err("文件夹路径为空".into());
    }
    let root = std::fs::canonicalize(path.trim()).map_err(|e| format!("文件夹不可用：{e}"))?;
    if !root.is_dir() {
        return Err(format!("不是目录：{}", root.display()));
    }
    let ex = exclude.unwrap_or_default();
    let cap = max_files
        .unwrap_or(MAX_SCAN_FILES)
        .clamp(1, MAX_SCAN_FILES);
    let depth_cap = max_depth.unwrap_or(8).clamp(1, 16);
    let mut entries = Vec::new();
    let mut truncated = false;
    walk(&root, &root, 0, depth_cap, cap, &ex, &mut entries, &mut truncated);
    Ok(KbScanResult { entries, truncated })
}

/// Bytes of one file under the picked root.
#[tauri::command]
pub fn kb_read_file(root: String, rel: String) -> Result<KbFileBytes, String> {
    let base = std::fs::canonicalize(root.trim()).map_err(|e| format!("文件夹不可用：{e}"))?;
    let mut target = base.clone();
    let mut pushed = false;
    for comp in Path::new(&rel).components() {
        match comp {
            Component::Normal(c) => {
                target.push(c);
                pushed = true;
            }
            _ => return Err("路径非法".into()),
        }
    }
    if !pushed {
        return Err("路径非法".into());
    }
    let real = std::fs::canonicalize(&target).map_err(|e| format!("读取失败：{e}"))?;
    if !real.starts_with(&base) {
        return Err("路径越界".into());
    }
    let md = std::fs::metadata(&real).map_err(|e| format!("读取失败：{e}"))?;
    if !md.is_file() {
        return Err("不是文件".into());
    }
    if md.len() > MAX_READ_BYTES {
        return Err(format!("文件超过 {} KB", MAX_READ_BYTES / 1024));
    }
    let bytes = std::fs::read(&real).map_err(|e| format!("读取失败：{e}"))?;
    use base64::Engine;
    Ok(KbFileBytes {
        b64: base64::engine::general_purpose::STANDARD.encode(&bytes),
        size: md.len(),
    })
}
