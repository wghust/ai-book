//! Installed skills are Markdown instructions only. The webview never supplies a path.
use crate::documents::{digest, error, Result};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    env, fs,
    io::Read,
    os::unix::{ffi::OsStrExt, fs::OpenOptionsExt},
    path::{Path, PathBuf},
};

const MAX_SKILLS: usize = 16;
const MAX_BYTES: usize = 128 * 1024;
const HEADER_BYTES: usize = 8 * 1024;

#[derive(Serialize)]
pub struct Summary {
    id: String,
    name: String,
    description: String,
}
#[derive(Serialize)]
pub struct Instruction {
    id: String,
    name: String,
    prompt: String,
}

fn roots() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
        for group in [".codex", ".agents", ".claude"] {
            dirs.push(home.join(group).join("skills"));
        }
    }
    for var in ["CODEX_HOME", "CLAUDE_CONFIG_DIR"] {
        if let Some(dir) = env::var_os(var)
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
        {
            dirs.push(dir.join("skills"));
        }
    }
    dirs
}

fn index(roots: Vec<PathBuf>) -> HashMap<String, PathBuf> {
    // Breadth-first across all providers so a large nested package cannot crowd out the others.
    let mut dirs = VecDeque::new();
    let mut unique = HashSet::new();
    for root in roots {
        if !root.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            continue;
        }
        if let Ok(path) = root.canonicalize() {
            if unique.insert(path.clone()) {
                dirs.push_back((path, 0));
            }
        }
    }
    let mut files = HashMap::new();
    let mut remaining = 32_768;
    while let Some((path, depth)) = dirs.pop_front() {
        if !path.canonicalize().is_ok_and(|p| p == path) {
            continue;
        }
        let Ok(items) = fs::read_dir(path) else {
            continue;
        };
        for item in items {
            if remaining == 0 || files.len() >= 1024 {
                return files;
            }
            remaining -= 1;
            let Ok(item) = item else { continue };
            let name = item.file_name();
            let Some(name) = name.to_str() else { continue };
            if name.starts_with('.') || matches!(name, "node_modules" | "target" | "__pycache__") {
                continue;
            }
            let Ok(kind) = item.file_type() else { continue };
            if kind.is_dir() && depth < 8 {
                dirs.push_back((item.path(), depth + 1));
            } else if kind.is_file() && name == "SKILL.md" {
                let path = item.path();
                let id = format!("local:{}", digest(path.as_os_str().as_bytes()));
                files.insert(id, path);
            }
        }
    }
    files
}

fn read(path: &Path, header_only: bool) -> Result<String> {
    // macOS refuses symlinks in every component, including ones swapped after discovery.
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| "无法读取本地 Skill，请重新选择")?;
    let meta = file.metadata().map_err(error)?;
    if !meta.is_file() || meta.len() > MAX_BYTES as u64 {
        return Err("本地 Skill 需要是 128 KiB 以内的 SKILL.md".into());
    }
    let mut bytes = Vec::new();
    let limit = if header_only {
        HEADER_BYTES
    } else {
        MAX_BYTES + 1
    };
    file.take(limit as u64)
        .read_to_end(&mut bytes)
        .map_err(error)?;
    if bytes.len() > MAX_BYTES || bytes.contains(&0) {
        return Err("本地 Skill 过大或包含二进制数据".into());
    }
    let text = if header_only {
        String::from_utf8_lossy(&bytes).into_owned()
    } else {
        String::from_utf8(bytes).map_err(|_| "本地 Skill 需要使用 UTF-8 编码")?
    };
    Ok(text.trim_start_matches('\u{feff}').replace("\r\n", "\n"))
}

// Only extract top-level display fields. Do not interpret YAML tags, includes or commands.
fn split(text: &str) -> Result<(&str, &str)> {
    let Some(rest) = text.strip_prefix("---\n") else {
        return Ok(("", text));
    };
    let mut end = 0;
    for line in rest.split_inclusive('\n') {
        if matches!(line.trim_end(), "---" | "...") {
            return Ok((&rest[..end], &rest[end + line.len()..]));
        }
        end += line.len();
    }
    Err("本地 Skill 的元数据缺少结束标记".into())
}

fn field(header: &str, key: &str) -> String {
    let mut lines = header.lines();
    while let Some(line) = lines.next() {
        let Some(value) = line.strip_prefix(key).and_then(|s| s.strip_prefix(':')) else {
            continue;
        };
        let value = value.trim();
        if value.is_empty() || value.starts_with(['|', '>']) {
            return lines
                .take_while(|s| s.starts_with(char::is_whitespace) || s.is_empty())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(" ");
        }
        return value.trim_matches(['"', '\'']).trim().to_owned();
    }
    String::new()
}

fn name(path: &Path, header: &str) -> String {
    let mut name = field(header, "name");
    if name.is_empty() {
        name = path
            .parent()
            .and_then(Path::file_name)
            .and_then(|n| n.to_str())
            .unwrap_or("Skill")
            .to_owned();
    }
    name.chars().take(100).collect()
}

fn catalog(files: HashMap<String, PathBuf>) -> Vec<Summary> {
    let mut rows: Vec<_> = files
        .into_iter()
        .filter_map(|(id, path)| {
            let text = read(&path, true).ok()?;
            let (header, _) = split(&text).ok()?;
            Some(Summary {
                id,
                name: name(&path, header),
                description: field(header, "description").chars().take(360).collect(),
            })
        })
        .collect();
    rows.sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
    rows
}

fn instructions(ids: Vec<String>, files: HashMap<String, PathBuf>) -> Result<Vec<Instruction>> {
    if ids.len() > MAX_SKILLS {
        return Err(format!("每次最多加载 {MAX_SKILLS} 个本地 Skill"));
    }
    let mut seen = HashSet::new();
    let mut left = MAX_BYTES;
    let mut selected = Vec::new();
    for id in ids {
        if !seen.insert(id.clone()) {
            continue;
        }
        let path = files
            .get(&id)
            .ok_or("找不到已绑定的本地 Skill，请在 Bot 设置中重新选择")?;
        let text = read(path, false)?;
        let (header, body) = split(&text)?;
        let prompt = body.trim();
        if prompt.is_empty() {
            return Err("本地 Skill 缺少正文".into());
        }
        left = left
            .checked_sub(prompt.len())
            .ok_or("本地 Skill 合计超过 128 KiB，请减少绑定数量")?;
        selected.push(Instruction {
            id,
            name: name(path, header),
            prompt: prompt.to_owned(),
        });
    }
    Ok(selected)
}

#[tauri::command]
pub async fn local_skills() -> Result<Vec<Summary>> {
    tauri::async_runtime::spawn_blocking(|| catalog(index(roots())))
        .await
        .map_err(error)
}

#[tauri::command]
pub async fn read_local_skills(ids: Vec<String>) -> Result<Vec<Instruction>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    tauri::async_runtime::spawn_blocking(move || instructions(ids, index(roots())))
        .await
        .map_err(error)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    #[test]
    fn nested_catalog_is_metadata_only_and_loads_selected_in_order() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        for dir in ["a", "nested/z", ".system/x", "node_modules/other"] {
            fs::create_dir_all(root.join(dir)).unwrap();
            fs::write(root.join(dir).join("SKILL.md"), "正文").unwrap();
        }
        let path = root.join("a/SKILL.md");
        fs::write(
            &path,
            "\u{feff}---\r\nname: 'A'\r\ndescription: >-\r\n  第一句\r\n  第二句\r\n---\r\n指令",
        )
        .unwrap();
        fs::write(root.join("a/config.json"), "not a skill").unwrap();
        symlink(root.join("a"), root.join("fake")).unwrap();
        let files = index(vec![root.clone(), root.clone()]);
        let list = catalog(files.clone());
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].description, "第一句 第二句");
        assert_eq!(list[1].name, "z");
        assert!(!serde_json::to_string(&list).unwrap().contains("指令"));
        let a = list[0].id.clone();
        let b = list[1].id.clone();
        fs::write(path, "新版正文").unwrap();
        let result = instructions(vec![b, a.clone(), a], index(vec![root])).unwrap();
        assert_eq!(result.len(), 2);
        assert_eq!(result[0].prompt, "正文");
        assert_eq!(result[1].prompt, "新版正文");
        assert!(instructions(vec!["local:../secret".into()], files).is_err());
    }
    #[test]
    fn reject_symlink_swaps_and_oversize_payloads() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        fs::create_dir(root.join("member")).unwrap();
        let path = root.join("member/SKILL.md");
        fs::write(&path, "a").unwrap();
        let files = index(vec![root.clone()]);
        let ids: Vec<_> = files.keys().cloned().collect();
        fs::write(&path, vec![b'b'; MAX_BYTES + 1]).unwrap();
        assert!(instructions(ids.clone(), files.clone()).is_err());
        fs::rename(root.join("member"), root.join("other")).unwrap();
        fs::write(root.join("other/SKILL.md"), "outside").unwrap();
        symlink(root.join("other"), root.join("member")).unwrap();
        assert!(instructions(ids, files).is_err());
    }
}
