use crate::{
    documents::{error, Document, Result},
    Backend,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
pub struct Books(Mutex<HashMap<PathBuf, uuid::Uuid>>);

fn leaf(name: &str) -> Result<()> {
    if name.trim().is_empty()
        || name.starts_with('.')
        || name.contains('/')
        || name.contains(':')
        || name.chars().any(char::is_control)
    {
        return Err("请输入有效名称，名称中不能包含路径分隔符".into());
    }
    Ok(())
}
fn markdown(path: &Path) -> bool {
    path.extension()
        .and_then(|v| v.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown"))
}
pub(crate) fn editable(path: &Path) -> bool {
    markdown(path)
        || path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("txt"))
}

impl Books {
    pub(crate) fn register(&self, root: &Path) -> Result<()> {
        self.0
            .lock()
            .map_err(error)?
            .entry(root.to_owned())
            .or_insert_with(uuid::Uuid::new_v4);
        Ok(())
    }
    pub fn preview_host(&self, root: &Path) -> Result<uuid::Uuid> {
        self.0
            .lock()
            .map_err(error)?
            .get(root)
            .copied()
            .ok_or_else(|| "请先打开书籍".into())
    }
    pub fn preview_root(&self, host: &str) -> Option<PathBuf> {
        let id = uuid::Uuid::parse_str(host).ok()?;
        self.0
            .lock()
            .ok()?
            .iter()
            .find(|(_, token)| **token == id)
            .map(|(root, _)| root.clone())
    }
    pub fn restore(&self, doc: &mut Document) -> Result<()> {
        let parent = doc
            .path
            .as_deref()
            .and_then(Path::parent)
            .and_then(|p| p.canonicalize().ok());
        doc.book_root = parent.and_then(|parent| {
            if !parent.is_dir() {
                return None;
            }
            Some(
                doc.book_root
                    .as_ref()
                    .and_then(|r| r.canonicalize().ok())
                    .filter(|r| parent.starts_with(r) && r.is_dir())
                    .unwrap_or(parent),
            )
        });
        if let Some(root) = &doc.book_root {
            self.register(root)?;
        }
        Ok(())
    }
    pub fn resolve(&self, root: &Path, relative: &Path) -> Result<PathBuf> {
        if !self.0.lock().map_err(error)?.contains_key(root)
            || relative
                .components()
                .any(|c| !matches!(c, Component::Normal(_)))
        {
            return Err("请选择书籍内的文件".into());
        }
        let path = root.join(relative).canonicalize().map_err(error)?;
        if !path.starts_with(root) {
            return Err("路径超出书籍目录".into());
        }
        Ok(path)
    }
}
#[tauri::command]
pub async fn pick_book(
    app: AppHandle,
    books: State<'_, Books>,
    name: Option<String>,
) -> Result<Option<PathBuf>> {
    if let Some(n) = &name {
        leaf(n)?;
    }
    let title = if name.is_some() {
        "选择新书籍的存放位置"
    } else {
        "打开书籍文件夹"
    };
    let Some(picked) = app.dialog().file().set_title(title).blocking_pick_folder() else {
        return Ok(None);
    };
    let mut root = picked
        .into_path()
        .map_err(error)?
        .canonicalize()
        .map_err(error)?;
    if let Some(n) = name {
        root.push(n);
        fs::create_dir(&root).map_err(error)?;
    }
    books.register(&root)?;
    crate::recent::remember(&app, &root)?;
    Ok(Some(root))
}
#[derive(Serialize)]
pub struct Entry {
    name: String,
    directory: bool,
    preview: Option<&'static str>,
}
#[tauri::command]
pub async fn book_entries(
    books: State<'_, Books>,
    root: PathBuf,
    relative: PathBuf,
) -> Result<Vec<Entry>> {
    let mut entries = Vec::new();
    for item in fs::read_dir(books.resolve(&root, &relative)?).map_err(error)? {
        let item = item.map_err(error)?;
        let name = item
            .file_name()
            .into_string()
            .map_err(|_| "目录含有非 UTF-8 文件名")?;
        if name.starts_with('.') {
            continue;
        }
        let kind = item.file_type().map_err(error)?;
        let preview = if kind.is_file() && !editable(Path::new(&name)) {
            crate::preview::kind(&item.path())
        } else {
            None
        };
        if kind.is_dir() || (kind.is_file() && (editable(Path::new(&name)) || preview.is_some())) {
            entries.push(Entry {
                name,
                directory: kind.is_dir(),
                preview,
            });
        }
    }
    entries.sort_by(|a, b| {
        b.directory
            .cmp(&a.directory)
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(entries)
}
// Mutations must address a visible tree entry, never the root or a symlink target.
fn tree_path(books: &Books, root: &Path, relative: &Path) -> Result<PathBuf> {
    if relative.as_os_str().is_empty() {
        return Err("请选择书籍内的项目".into());
    }
    for part in relative.components() {
        let Component::Normal(name) = part else {
            return Err("无效的相对路径".into());
        };
        leaf(name.to_str().ok_or("无效文件名")?)?;
    }
    let path = books.resolve(root, relative)?;
    if path == root || path != root.join(relative) {
        return Err("无法操作符号链接".into());
    }
    Ok(path)
}

#[tauri::command]
pub fn copy_entry(
    books: State<Books>,
    state: State<Backend>,
    root: Option<PathBuf>,
    relative: Option<PathBuf>,
    id: Option<String>,
) -> Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    extern "C" {
        fn book_copy_url(path: *const libc::c_char) -> bool;
    }
    let path = match (root, relative, id) {
        (Some(root), Some(relative), None) => tree_path(&books, &root, &relative)?,
        (None, None, Some(id)) => state.store()?.origin(&id)?.path.ok_or("请先保存文稿")?,
        _ => return Err("请选择文件".into()),
    };
    if !path.exists() {
        return Err("项目已移动或删除".into());
    }
    let src = CString::new(path.as_os_str().as_bytes()).map_err(error)?;
    if unsafe { book_copy_url(src.as_ptr()) } {
        Ok(())
    } else {
        Err("无法写入系统剪贴板".into())
    }
}

fn duplicate_item(src: &Path) -> Result<String> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let dir = tempfile::tempdir_in(src.parent().ok_or("缺少父目录")?).map_err(error)?;
    let stage = dir.path().join("copy");
    let c_path = |path: &Path| CString::new(path.as_os_str().as_bytes()).map_err(error);
    let staged = c_path(&stage)?;
    let flags = libc::COPYFILE_DATA
        | libc::COPYFILE_METADATA
        | libc::COPYFILE_NOFOLLOW
        | libc::COPYFILE_RECURSIVE
        | libc::COPYFILE_CLONE;
    if unsafe {
        libc::copyfile(
            c_path(src)?.as_ptr(),
            staged.as_ptr(),
            std::ptr::null_mut(),
            flags,
        )
    } != 0
    {
        return Err(error(std::io::Error::last_os_error()));
    }
    let name = src
        .file_name()
        .and_then(|v| v.to_str())
        .ok_or("无效文件名")?;
    let (stem, ext) = if src.is_dir() {
        (name, "")
    } else {
        let stem = src
            .file_stem()
            .and_then(|v| v.to_str())
            .ok_or("无效文件名")?;
        (stem, &name[stem.len()..])
    };
    for n in 1..=10000 {
        let suffix = if n == 1 {
            String::new()
        } else {
            format!(" {n}")
        };
        let name = format!("{stem} 副本{suffix}{ext}");
        let dst = c_path(&src.with_file_name(&name))?;
        if unsafe { libc::renamex_np(staged.as_ptr(), dst.as_ptr(), libc::RENAME_EXCL) } == 0 {
            return Ok(name);
        }
        let e = std::io::Error::last_os_error();
        if e.kind() != std::io::ErrorKind::AlreadyExists {
            return Err(error(e));
        }
    }
    Err("同名副本过多".into())
}

#[tauri::command]
pub async fn duplicate_entry(
    books: State<'_, Books>,
    root: PathBuf,
    relative: PathBuf,
) -> Result<String> {
    let src = tree_path(&books, &root, &relative)?;
    tauri::async_runtime::spawn_blocking(move || duplicate_item(&src))
        .await
        .map_err(error)?
}

fn rename_item(books: &Books, root: &Path, relative: &Path, name: &str) -> Result<Entry> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    leaf(name)?;
    let old = tree_path(books, root, relative)?;
    let new = old.with_file_name(name);
    let directory = old.is_dir();
    if old != new {
        let src = CString::new(old.as_os_str().as_bytes()).map_err(error)?;
        let dst = CString::new(new.as_os_str().as_bytes()).map_err(error)?;
        // Atomically refuse a collision, including with an unseen or newly created file.
        if unsafe { libc::renamex_np(src.as_ptr(), dst.as_ptr(), libc::RENAME_EXCL) } != 0 {
            let e = std::io::Error::last_os_error();
            return Err(if e.kind() == std::io::ErrorKind::AlreadyExists {
                "此位置已有同名项目".into()
            } else {
                error(e)
            });
        }
    }
    Ok(Entry {
        name: name.into(),
        directory,
        preview: if directory {
            None
        } else {
            crate::preview::kind(&new)
        },
    })
}
#[tauri::command]
pub fn rename_entry(
    books: State<Books>,
    root: PathBuf,
    relative: PathBuf,
    name: String,
) -> Result<Entry> {
    rename_item(&books, &root, &relative, &name)
}
#[tauri::command]
pub fn trash_entry(books: State<Books>, root: PathBuf, relative: PathBuf) -> Result<()> {
    use std::{
        ffi::{CStr, CString},
        os::unix::ffi::OsStrExt,
    };
    extern "C" {
        fn book_trash(path: *const libc::c_char) -> *mut libc::c_char;
    }
    let path = tree_path(&books, &root, &relative)?;
    let input = CString::new(path.as_os_str().as_bytes()).map_err(error)?;
    let message = unsafe { book_trash(input.as_ptr()) };
    if message.is_null() {
        return Ok(());
    }
    let reason = unsafe { CStr::from_ptr(message).to_string_lossy().into_owned() };
    unsafe {
        libc::free(message.cast());
    }
    Err(reason)
}

fn new_entry(
    books: &Books,
    root: &Path,
    relative: &Path,
    name: &str,
    folder: bool,
) -> Result<PathBuf> {
    leaf(name)?;
    let parent = books.resolve(root, relative)?;
    let mut path = parent.join(name);
    let created = if folder {
        fs::create_dir(&path)
    } else {
        if !editable(&path) {
            path.set_file_name(format!("{name}.md"));
        }
        fs::File::create_new(&path).map(drop)
    };
    created.map_err(|e| {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            "此位置已有同名项目，请换个名称".to_string()
        } else {
            error(e)
        }
    })?;
    Ok(path)
}
#[tauri::command]
pub fn book_folder(
    books: State<Books>,
    root: PathBuf,
    relative: PathBuf,
    name: String,
) -> Result<()> {
    new_entry(&books, &root, &relative, &name, true).map(|_| ())
}
#[tauri::command]
pub async fn book_doc(
    books: State<'_, Books>,
    state: State<'_, Backend>,
    root: PathBuf,
    relative: PathBuf,
    new_name: Option<String>,
) -> Result<Document> {
    let path = if let Some(name) = new_name {
        new_entry(&books, &root, &relative, &name, false)?
    } else {
        books.resolve(&root, &relative)?
    };
    if !editable(&path) || !path.is_file() {
        return Err("请选择 Markdown 或 TXT 文稿".into());
    }
    state.store()?.create_in_book(Some(path), Some(root))
}

fn create_markdown(books: &Books, root: &Path, relative: &str, text: &str) -> Result<()> {
    let destination = Path::new(relative);
    if !markdown(destination) || relative.split('/').any(|part| leaf(part).is_err()) {
        return Err("新文稿必须使用书籍内的相对 Markdown 路径".into());
    }
    let mut parent = books.resolve(root, Path::new(""))?;
    let mut segments = relative.split('/').peekable();
    while let Some(segment) = segments.next() {
        if segments.peek().is_none() {
            let mut temp = tempfile::NamedTempFile::new_in(&parent).map_err(error)?;
            temp.write_all(text.as_bytes()).map_err(error)?;
            temp.as_file().sync_all().map_err(error)?;
            temp.persist_noclobber(parent.join(segment)).map_err(|e| {
                if e.error.kind() == std::io::ErrorKind::AlreadyExists {
                    format!("「{relative}」已经存在")
                } else {
                    error(e)
                }
            })?;
            return Ok(());
        }
        let next = parent.join(segment);
        if let Err(e) = fs::create_dir(&next) {
            if e.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(error(e));
            }
        }
        if !next.symlink_metadata().map_err(error)?.is_dir() {
            return Err("目录包含符号链接或同名文件".into());
        }
        parent = books.resolve(root, next.strip_prefix(root).map_err(error)?)?;
    }
    Err("缺少文稿名称".into())
}

#[tauri::command]
pub async fn create_agent_markdown(
    books: State<'_, Books>,
    root: PathBuf,
    relative: String,
    text: String,
) -> Result<()> {
    create_markdown(&books, &root, &relative, &text)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn renaming_is_confined_and_never_replaces_an_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let books = Books::default();
        books.register(&root).unwrap();
        fs::create_dir(root.join("folder")).unwrap();
        fs::write(root.join("folder/a.txt"), "one").unwrap();
        fs::write(root.join("folder/b.txt"), "two").unwrap();
        assert!(rename_item(&books, &root, Path::new("folder/a.txt"), "b.txt").is_err());
        assert_eq!(
            fs::read_to_string(root.join("folder/b.txt")).unwrap(),
            "two"
        );
        assert!(rename_item(&books, &root, Path::new("folder/a.txt"), "../away").is_err());
        std::os::unix::fs::symlink(root.join("folder"), root.join("link")).unwrap();
        for relative in ["", "../folder", ".secret", "link", "link/a.txt"] {
            assert!(tree_path(&books, &root, Path::new(relative)).is_err());
        }
        assert!(
            rename_item(&books, &root, Path::new("folder"), "新目录")
                .unwrap()
                .directory
        );
        let entry = rename_item(&books, &root, Path::new("新目录/a.txt"), "page.html").unwrap();
        assert_eq!(entry.preview, Some("html"));
        assert_eq!(
            fs::read_to_string(root.join("新目录/page.html")).unwrap(),
            "one"
        );
    }
    #[test]
    fn text_documents_and_scoped_preview_resources() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let books = Books::default();
        books.register(&root).unwrap();
        let text = new_entry(&books, &root, Path::new(""), "notes.TXT", false).unwrap();
        assert_eq!(text.file_name().unwrap(), "notes.TXT");
        let folder = root.join("assets");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("title #1.HTML"), "<h1>标题</h1>").unwrap();
        fs::write(folder.join("main.css"), "body { color: blue }").unwrap();
        fs::write(root.join(".hidden.html"), "private").unwrap();
        let host = books.preview_host(&root).unwrap();
        let get = |relative: &str| {
            let request = tauri::http::Request::builder()
                .uri(format!("book-preview://{host}/{relative}"))
                .body(vec![])
                .unwrap();
            crate::preview::serve(&books, &request)
        };
        let html = get("assets/title%20%231.HTML");
        assert_eq!(html.status(), 200);
        assert!(html.headers()["Content-Security-Policy"]
            .to_str()
            .unwrap()
            .contains("sandbox"));
        assert_eq!(html.body(), "<h1>标题</h1>".as_bytes());
        assert_eq!(get("assets/main.css").headers()["Content-Type"], "text/css");
        for (name, kind) in [
            ("a.JPEG", "image"),
            ("page.htm", "html"),
            ("a.PDF", "pdf"),
            ("片段.MP4", "video"),
            ("配音.M4A", "audio"),
        ] {
            assert_eq!(crate::preview::kind(Path::new(name)), Some(kind));
            assert!(!editable(Path::new(name)));
        }
        assert!(crate::preview::kind(Path::new("main.css")).is_none());
        for path in [
            "notes.TXT",
            "assets/%2e%2e/.hidden.html",
            ".hidden.html",
            "missing.pdf",
        ] {
            assert_eq!(get(path).status(), 404);
        }
    }
    #[test]
    fn changed_images_get_fresh_urls_and_only_versioned_images_are_cacheable() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let books = Books::default();
        books.register(&root).unwrap();
        let path = root.join("封面 #1.png");
        let first = include_bytes!("../icons/icon.png");
        fs::write(&path, first).unwrap();
        let url = crate::preview::inline_url(&books, &root, &path, false).unwrap();
        let get = |url: &str| {
            let request = tauri::http::Request::builder()
                .uri(url)
                .body(vec![])
                .unwrap();
            crate::preview::serve(&books, &request)
        };
        let response = get(&url);
        assert_eq!(response.body().as_slice(), first);
        assert!(response.headers()["Cache-Control"]
            .to_str()
            .unwrap()
            .contains("max-age"));
        let fallback = crate::preview::inline_url(&books, &root, &path, true).unwrap();
        assert!(fallback.ends_with("&raster=1"));
        fs::write(&path, [first.as_slice(), &[0]].concat()).unwrap();
        let changed = crate::preview::inline_url(&books, &root, &path, false).unwrap();
        assert_ne!(changed, url);
        assert_eq!(get(&url).headers()["Cache-Control"], "no-store");
        assert_eq!(get(&changed).body().len(), first.len() + 1);
    }

    #[test]
    fn duplicate_avoids_collisions_and_preserves_folder_contents() {
        let temp = tempfile::tempdir().unwrap();
        let folder = temp.path().join("分卷.一");
        fs::create_dir(&folder).unwrap();
        let path = folder.join("第一章.txt");
        fs::write(&path, "正文").unwrap();
        assert_eq!(duplicate_item(&path).unwrap(), "第一章 副本.txt");
        fs::write(&path, "新正文").unwrap();
        assert_eq!(duplicate_item(&path).unwrap(), "第一章 副本 2.txt");
        let copied = duplicate_item(&folder).unwrap();
        assert_eq!(copied, "分卷.一 副本");
        let copied = temp.path().join(copied);
        assert_eq!(
            fs::read_to_string(copied.join("第一章 副本.txt")).unwrap(),
            "正文"
        );
        assert_eq!(
            fs::read_to_string(copied.join("第一章 副本 2.txt")).unwrap(),
            "新正文"
        );
    }

    #[test]
    fn scoped_tree_and_exclusive_creation() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let books = Books::default();
        assert!(books.resolve(&root, Path::new("")).is_err());
        books.register(&root).unwrap();
        let p = new_entry(&books, &root, Path::new(""), "章节", true).unwrap();
        let file = new_entry(&books, &root, Path::new("章节"), "草稿", false).unwrap();
        assert_eq!(file, p.join("草稿.md"));
        fs::write(&file, "original").unwrap();
        assert!(new_entry(&books, &root, Path::new("章节"), "草稿", false).is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "original");
        std::os::unix::fs::symlink(root.parent().unwrap(), root.join("outside")).unwrap();
        create_markdown(&books, &root, "阶段/下周.md", "正文").unwrap();
        assert!(create_markdown(&books, &root, "阶段/下周.md", "替换").is_err());
        assert_eq!(
            fs::read_to_string(root.join("阶段/下周.md")).unwrap(),
            "正文"
        );
        for path in [
            "../绕过.md",
            "outside/离开.md",
            "/absolute.md",
            "a/.hidden.md",
            "a.js",
        ] {
            assert!(create_markdown(&books, &root, path, "text").is_err());
        }
        assert!(books.resolve(&root, Path::new("outside")).is_err());
        assert!(new_entry(&books, &root, Path::new(""), "../outside", false).is_err());
    }
}

#[cfg(test)]
mod recovery_tests {
    use super::*;
    #[test]
    fn restore_nested_book_and_legacy_parent_without_touching_draft_contents() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let nested = root.join("章节");
        fs::create_dir(&nested).unwrap();
        let path = nested.join("第一篇.md");
        let mut doc = Document {
            id: "test".into(),
            book_root: Some(root.clone()),
            path: Some(path),
            text: "未保存".into(),
            revision: 4,
        };
        let books = Books::default();
        books.restore(&mut doc).unwrap();
        assert_eq!(doc.book_root, Some(root.clone()));
        assert_eq!(books.resolve(&root, Path::new("章节")).unwrap(), nested);
        doc.book_root = None;
        books.restore(&mut doc).unwrap();
        assert_eq!(doc.book_root, Some(nested));
        assert_eq!(doc.text, "未保存");
        doc.path = None;
        books.restore(&mut doc).unwrap();
        assert!(doc.book_root.is_none());
    }
}
