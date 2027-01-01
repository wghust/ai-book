use crate::{
    books::{editable, Books},
    documents::{digest, error, Result},
};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

// Budget is in UTF-8 bytes. Explicit references are always complete or rejected.
const BUDGET: usize = 240_000;
const MAX_FILES: usize = 2000;
const MAX_DIRS: usize = 5000;
const MAX_ENTRIES: usize = 100_000;

fn check_stop(stop: &AtomicBool) -> Result<()> {
    if stop.load(Ordering::Relaxed) {
        return Err("已停止生成".into());
    }
    Ok(())
}

fn visible(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('.') && !name.chars().any(char::is_control)
}

fn ignored_dir(name: &str) -> bool {
    matches!(name, "node_modules" | "target" | "vendor" | "__pycache__")
}

fn check_reference(root: &Path, relative: &str) -> Result<()> {
    // Split the original string so absolute paths, ./, ../, and doubled separators
    // cannot be normalized into an otherwise valid reference.
    if !editable(Path::new(relative)) || relative.split('/').any(|s| !visible(s) || ignored_dir(s))
    {
        return Err("请选择书籍中的 Markdown 或 TXT 文稿".into());
    }
    let path = root.join(relative);
    if path.canonicalize().map_err(error)? != path {
        return Err("文稿路径已变化，请重新引用".into());
    }
    Ok(())
}

fn index(root: &Path, stop: &AtomicBool) -> Result<Vec<String>> {
    let mut files = Vec::new();
    let mut stack = vec![root.to_owned()];
    let mut dirs = 1;
    let mut entries = 0;
    while let Some(dir) = stack.pop() {
        check_stop(stop)?;
        if dir.canonicalize().map_err(error)? != dir {
            return Err("书籍目录已变化，请重试".into());
        }
        for item in fs::read_dir(&dir).map_err(error)? {
            check_stop(stop)?;
            entries += 1;
            if entries > MAX_ENTRIES {
                return Err("目录项超过 10 万个，请切换到当前文稿并用 @ 引用所需章节".into());
            }
            let item = item.map_err(error)?;
            let name = item.file_name();
            let Some(name) = name.to_str() else { continue };
            if !visible(name) {
                continue;
            }
            let kind = item.file_type().map_err(error)?;
            if kind.is_dir() {
                if !ignored_dir(name) {
                    dirs += 1;
                    if dirs > MAX_DIRS {
                        return Err("书籍目录过多，请选择更小的项目或切换到当前文稿".into());
                    }
                    stack.push(item.path())
                }
            } else if kind.is_file() && editable(Path::new(name)) {
                let path = item.path();
                files.push(
                    path.strip_prefix(root)
                        .map_err(error)?
                        .to_str()
                        .ok_or("无效路径")?
                        .to_owned(),
                );
                if files.len() > MAX_FILES {
                    return Err("超过 2000 篇文稿，请选择更小的项目或切换到当前文稿".into());
                }
            }
        }
    }
    Ok(files)
}
#[tauri::command]
pub async fn manuscript_files(
    books: tauri::State<'_, Books>,
    root: PathBuf,
) -> Result<Vec<String>> {
    let root = books.resolve(&root, Path::new(""))?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut files = index(&root, &AtomicBool::new(false))?;
        files.sort_unstable();
        Ok(files)
    })
    .await
    .map_err(error)?
}

#[derive(Serialize)]
pub struct Source {
    path: String,
    text: String,
    excerpt: bool,
    #[serde(skip)]
    digest: Option<String>,
}

#[derive(Default, Serialize)]
pub struct Coverage {
    pub complete: HashMap<String, String>,
    pub excerpts: Vec<String>,
    pub skipped: Vec<String>,
}
fn read(root: &Path, relative: &str, limit: usize) -> Result<Source> {
    // On macOS O_NOFOLLOW_ANY protects every component even after a directory
    // replacement. Check the opened file itself and avoid blocking on named pipes.
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK)
        .open(root.join(relative))
        .map_err(error)?;
    if !file.metadata().map_err(error)?.is_file() {
        return Err("文稿路径已变化".into());
    }
    let mut data = Vec::new();
    file.take(limit as u64 + 1)
        .read_to_end(&mut data)
        .map_err(error)?;
    let excerpt = data.len() > limit;
    data.truncate(limit);
    let bytes = data.strip_prefix(&[239, 187, 191]).unwrap_or(&data);
    let raw = match std::str::from_utf8(bytes) {
        Ok(text) => text,
        Err(e) if excerpt && e.error_len().is_none() => {
            std::str::from_utf8(&bytes[..e.valid_up_to()]).map_err(error)?
        }
        _ => return Err("需要 UTF-8 文稿".into()),
    };
    if raw.contains('\0') {
        return Err("文件包含二进制数据".into());
    }
    let text = raw.replace("\r\n", "\n");
    Ok(Source {
        path: relative.to_owned(),
        digest: (!excerpt).then(|| digest(text.as_bytes())),
        text,
        excerpt,
    })
}

pub fn gather(
    root: &Path,
    file: &str,
    whole: bool,
    mentions: &[String],
    stop: &AtomicBool,
) -> Result<(Vec<Source>, Coverage)> {
    let mut coverage = Coverage::default();
    let mut sources = vec![];
    check_stop(stop)?;
    if !whole && mentions.is_empty() {
        return Ok((sources, coverage));
    }
    if mentions.len() > MAX_FILES {
        return Err("引用数量超过 2000 篇，请减少引用".into());
    }
    let mut left = BUDGET;
    let mut used = HashSet::from([file]);
    for path in mentions {
        check_stop(stop)?;
        if !used.insert(path.as_str()) {
            continue;
        }
        let source = check_reference(root, path)
            .and_then(|_| read(root, path, left))
            .map_err(|e| format!("无法引用 {path}：{e}"))?;
        if source.excerpt {
            return Err("引用文稿合计超过 240 KB，请减少引用或分章处理".into());
        }
        left -= source.text.len();
        sources.push(source);
    }
    if whole {
        let mut rest = Vec::new();
        for path in index(root, stop)? {
            check_stop(stop)?;
            if used.contains(path.as_str()) {
                continue;
            }
            if left == 0 {
                coverage.skipped.push(path);
                continue;
            }
            let len = fs::symlink_metadata(root.join(&path))
                .map(|m| m.len())
                .unwrap_or(u64::MAX);
            rest.push((len, path));
        }
        // Give short documents their full share before splitting the rest across longer chapters.
        rest.sort_unstable();
        for (i, (_, path)) in rest.iter().enumerate() {
            check_stop(stop)?;
            let share = left / (rest.len() - i);
            if share < 4 {
                coverage.skipped.push(path.to_string());
                continue;
            }
            match read(root, path, share) {
                Ok(source) => {
                    left -= source.text.len();
                    sources.push(source)
                }
                Err(_) => coverage.skipped.push(path.to_string()),
            }
        }
    }
    check_stop(stop)?;
    sources.sort_by(|a, b| a.path.cmp(&b.path));
    for source in &mut sources {
        if let Some(hash) = source.digest.take() {
            coverage.complete.insert(source.path.clone(), hash);
        } else {
            coverage.excerpts.push(source.path.clone())
        }
    }
    Ok((sources, coverage))
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn references_without_whole_book_do_not_index_unrelated_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let stop = AtomicBool::new(false);
        let chapter = "分场/夜雨.md";
        fs::create_dir(root.join("分场")).unwrap();
        fs::write(root.join(chapter), "夜雨").unwrap();
        // The project exceeds the full-book limit even though this reference is tiny.
        for i in 0..MAX_FILES {
            fs::File::create(root.join(format!("{i}.md"))).unwrap();
        }
        assert!(index(&root, &stop).is_err());
        let (sources, coverage) =
            gather(&root, "", false, &[chapter.into(), chapter.into()], &stop).unwrap();
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0].text, "夜雨");
        assert!(coverage.complete.contains_key(chapter));
    }

    #[test]
    fn targeted_reads_only_accept_visible_regular_manuscripts() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let stop = AtomicBool::new(false);
        for name in [
            "正常",
            ".hidden",
            "node_modules",
            "vendor",
            "target",
            "__pycache__",
        ] {
            fs::create_dir(root.join(name)).unwrap();
            fs::write(root.join(name).join("a.md"), "内容").unwrap();
        }
        fs::write(root.join("正常/.secret.md"), "内容").unwrap();
        fs::write(root.join("正常/a.pdf"), "内容").unwrap();
        fs::create_dir(root.join("folder.md")).unwrap();
        symlink(root.join("正常"), root.join("alias")).unwrap();
        symlink(root.join("正常/a.md"), root.join("alias.md")).unwrap();
        assert_eq!(index(&root, &stop).unwrap(), ["正常/a.md"]);
        for name in [
            ".hidden/a.md",
            "node_modules/a.md",
            "vendor/a.md",
            "target/a.md",
            "__pycache__/a.md",
            "正常/.secret.md",
            "正常/a.pdf",
            "folder.md",
            "alias/a.md",
            "alias.md",
            "正常//a.md",
            "正常/../正常/a.md",
            "./正常/a.md",
            "/正常/a.md",
            "正常/a.md/",
        ] {
            assert!(
                gather(&root, "", false, &[name.into()], &stop).is_err(),
                "{name}"
            );
        }
        // Also cover the file-open guard independently of the explicit reference check.
        assert!(read(&root, "alias/a.md", BUDGET).is_err());
        assert!(read(&root, "alias.md", BUDGET).is_err());
    }

    #[test]
    fn cancellation_precedes_filesystem_access() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("missing");
        let stop = AtomicBool::new(true);
        for whole in [false, true] {
            assert_eq!(
                gather(&missing, "", whole, &["a.md".into()], &stop)
                    .err()
                    .as_deref(),
                Some("已停止生成")
            );
        }
    }

    #[test]
    fn references_are_prioritized_and_current_drafts_never_duplicated() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir(root.join("场次")).unwrap();
        for (p, t) in [
            ("当前.md", "旧稿"),
            ("场次/对白 1.txt", "\u{feff}你好\r\n"),
            (".私密.md", "隐藏"),
            ("a.pdf", "不可读"),
        ] {
            fs::write(root.join(p), t).unwrap();
        }
        fs::write(root.join("长章.md"), "一".repeat(100000)).unwrap();
        symlink(root.join("当前.md"), root.join("link.md")).unwrap();
        let stop = AtomicBool::new(false);
        let refs = vec!["场次/对白 1.txt".to_owned(), "当前.md".into()];
        let (s, c) = gather(&root, "当前.md", true, &refs, &stop).unwrap();
        assert_eq!(s.len(), 2);
        assert_eq!(s[0].text, "你好\n");
        assert_eq!(c.complete[&refs[0]], digest("你好\n".as_bytes()));
        assert_eq!(c.excerpts, ["长章.md"]);
        assert_eq!(
            gather(&root, "当前.md", false, &refs, &stop)
                .unwrap()
                .0
                .len(),
            1
        );
        for bad in [
            "../当前.md",
            "link.md",
            "长章.md",
            ".私密.md",
            "a.pdf",
            "missing.txt",
        ] {
            assert!(gather(&root, "", true, &[bad.to_owned()], &stop).is_err());
        }
    }
}
