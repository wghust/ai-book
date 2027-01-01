mod agent_stream;
mod agents;
mod books;
mod covers;
mod documents;
mod images;
mod local_skills;
mod manuscript;
mod media;
mod models;
mod preview;
mod recent;
mod runtime_paths;

use documents::{error, version, Document, Result, Store};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, MutexGuard,
    },
};
use tauri::{
    menu::{Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder},
    AppHandle, Emitter, Manager, State,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

struct Backend(Mutex<Store>);
impl Backend {
    fn store(&self) -> Result<MutexGuard<'_, Store>> {
        self.0.lock().map_err(error)
    }
}
#[tauri::command]
fn new_doc(state: State<Backend>) -> Result<Document> {
    state.store()?.create(None)
}

#[tauri::command]
async fn open_doc(app: AppHandle, state: State<'_, Backend>) -> Result<Option<Document>> {
    let Some(selected) = app
        .dialog()
        .file()
        .add_filter("文稿", &["md", "markdown", "txt"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    state
        .store()?
        .create(Some(selected.into_path().map_err(error)?))
        .map(Some)
}
#[tauri::command]
fn refresh_doc(state: State<Backend>, id: String) -> Result<Document> {
    let mut store = state.store()?;
    let origin = store.origin(&id)?;
    let fresh = store.create_in_book(origin.path, origin.book_root)?;
    store.close(&id)?;
    Ok(fresh)
}
#[derive(serde::Serialize)]
struct Saved {
    path: PathBuf,
    warning: Option<String>,
}
#[tauri::command]
async fn save_doc(
    app: AppHandle,
    state: State<'_, Backend>,
    id: String,
    text: String,
    revision: u64,
    as_copy: bool,
) -> Result<Option<Saved>> {
    let origin = state.store()?.origin(&id)?;
    let (path, expected) = if let Some(path) = origin.path.as_ref().filter(|_| !as_copy) {
        (path.clone(), origin.digest.clone())
    } else {
        let mut picker = app.dialog().file();
        picker = if origin
            .path
            .as_ref()
            .and_then(|p| p.extension())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("txt"))
        {
            picker.add_filter("纯文本", &["txt"])
        } else {
            picker.add_filter("Markdown", &["md", "markdown"])
        };
        let mut name = "未命名.md";
        if let Some(p) = &origin.path {
            if let Some(parent) = p.parent() {
                picker = picker.set_directory(parent);
            }
            if let Some(file) = p.file_name().and_then(|v| v.to_str()) {
                name = file;
            }
        }
        let Some(selected) = picker.set_file_name(name).blocking_save_file() else {
            return Ok(None);
        };
        let mut path = selected.into_path().map_err(error)?;
        if path.exists() {
            path = path.canonicalize().map_err(error)?;
        }
        if !books::editable(&path) {
            return Err("文稿须使用 .md、.markdown 或 .txt 扩展名".into());
        }
        let expected = if origin.path.as_ref() == Some(&path) {
            origin.digest.clone()
        } else {
            let observed = version(&path)?;
            if observed.is_some()
                && !app
                    .dialog()
                    .message(format!("替换已有文稿「{}」？", path.display()))
                    .buttons(MessageDialogButtons::OkCancelCustom(
                        "替换".into(),
                        "取消".into(),
                    ))
                    .blocking_show()
            {
                return Ok(None);
            }
            observed
        };
        (path, expected)
    };
    let warning = state
        .store()?
        .save(&id, path.clone(), expected, text, revision)?;
    Ok(Some(Saved { path, warning }))
}
#[tauri::command]
async fn write_draft(
    state: State<'_, Backend>,
    id: String,
    text: String,
    revision: u64,
) -> Result<()> {
    state.store()?.draft(&id, text, revision)
}
#[tauri::command]
fn list_drafts(window: tauri::Window, state: State<Backend>) -> Result<Vec<String>> {
    if window.label() == "main" {
        state.store()?.pending()
    } else {
        Ok(Vec::new())
    }
}
#[tauri::command]
fn recover_doc(state: State<Backend>, books: State<books::Books>, id: String) -> Result<Document> {
    let mut doc = state.store()?.recover(id)?;
    books.restore(&mut doc)?;
    Ok(doc)
}
#[tauri::command]
fn release_doc(state: State<Backend>, id: String) -> Result<()> {
    state.store()?.close(&id)
}
#[tauri::command]
async fn read_image(
    books: State<'_, books::Books>,
    state: State<'_, Backend>,
    id: String,
    relative: String,
    rasterize: Option<bool>,
) -> Result<String> {
    let (path, root) = {
        let store = state.store()?;
        (
            store.image_path(&id, &relative)?,
            store.origin(&id)?.book_root,
        )
    };
    if let Some(url) =
        root.and_then(|root| preview::inline_url(&books, &root, &path, rasterize.unwrap_or(false)))
    {
        return Ok(url);
    }
    tauri::async_runtime::spawn_blocking(move || {
        images::data_url(&path, rasterize.unwrap_or(false))
    })
    .await
    .map_err(error)?
}
fn selected_path(
    books: &books::Books,
    state: &Backend,
    root: Option<PathBuf>,
    relative: Option<PathBuf>,
    id: Option<String>,
) -> Result<PathBuf> {
    match (root, relative, id) {
        (Some(root), Some(relative), None) => books.resolve(&root, &relative),
        (None, None, Some(id)) => state
            .store()?
            .origin(&id)?
            .path
            .ok_or_else(|| "请先保存文稿".into()),
        _ => Err("请选择文件".into()),
    }
}

#[derive(serde::Serialize)]
struct FileInfo {
    bytes: u64,
    modified_ms: Option<i64>,
}

#[tauri::command]
async fn file_info(
    books: State<'_, books::Books>,
    state: State<'_, Backend>,
    root: Option<PathBuf>,
    relative: Option<PathBuf>,
    id: Option<String>,
) -> Result<FileInfo> {
    let path = selected_path(&books, &state, root, relative, id)?;
    let metadata = path.metadata().map_err(error)?;
    if !metadata.is_file() {
        return Err("请选择文件".into());
    }
    let modified_ms =
        metadata
            .modified()
            .ok()
            .map(|t| match t.duration_since(std::time::UNIX_EPOCH) {
                Ok(duration) => duration.as_millis() as i64,
                Err(err) => -(err.duration().as_millis() as i64),
            });
    Ok(FileInfo {
        bytes: metadata.len(),
        modified_ms,
    })
}

#[tauri::command]
async fn reveal_file(
    books: State<'_, books::Books>,
    state: State<'_, Backend>,
    root: Option<PathBuf>,
    relative: Option<PathBuf>,
    id: Option<String>,
) -> Result<()> {
    let path = selected_path(&books, &state, root, relative, id)?;
    if !path.exists() {
        return Err("项目已移动或删除".into());
    }
    let status = std::process::Command::new("/usr/bin/open")
        .arg("-R")
        .arg(path)
        .status()
        .map_err(error)?;
    if status.success() {
        Ok(())
    } else {
        Err("无法在访达中显示文件".into())
    }
}

#[derive(Default)]
struct LaunchBooks(Mutex<HashMap<String, PathBuf>>);

#[tauri::command]
async fn new_window(app: AppHandle, root: Option<PathBuf>) -> Result<()> {
    let mut config = app.config().app.windows[0].clone();
    config.label = format!("book-{}", uuid::Uuid::new_v4());
    let builder = tauri::WebviewWindowBuilder::from_config(&app, &config).map_err(error)?;
    let launches = app.state::<LaunchBooks>();
    if let Some(root) = root {
        if !recent::recent_books(app.clone())?.contains(&root) {
            return Err("请先通过文件夹选择器打开这本书".into());
        }
        launches
            .0
            .lock()
            .map_err(error)?
            .insert(config.label.clone(), root);
    }
    if let Err(e) = builder.build() {
        launches.0.lock().map_err(error)?.remove(&config.label);
        return Err(error(e));
    }
    Ok(())
}

#[tauri::command]
fn launch_book(window: tauri::Window, launches: State<LaunchBooks>) -> Result<Option<PathBuf>> {
    Ok(launches.0.lock().map_err(error)?.remove(window.label()))
}

fn route_action(app: &AppHandle, action: &str) {
    let windows = app.webview_windows();
    let target = windows
        .values()
        .find(|w| w.is_focused().unwrap_or(false))
        .or_else(|| {
            (action == "leave")
                .then(|| windows.values().next())
                .flatten()
        });
    if let Some(window) = target {
        let _ = window.emit_to(window.label(), "action", action);
    }
}

#[tauri::command]
fn finish_exit(app: AppHandle, window: tauri::Window, quit: bool) -> Result<()> {
    // Each window runs its own save prompt. Cancelling stops the quit chain.
    let next = app
        .webview_windows()
        .into_values()
        .find(|w| w.label() != window.label());
    if let Some(next) = next {
        window.destroy().map_err(error)?;
        if quit {
            let _ = next.unminimize();
            let _ = next.set_focus();
            next.emit_to(next.label(), "action", "leave")
                .map_err(error)?;
        }
    } else {
        app.state::<AtomicBool>().store(true, Ordering::SeqCst);
        app.state::<agents::WindowJobs>().close(window.label());
        app.exit(0);
    }
    Ok(())
}

fn menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let item = |id, title, key| {
        MenuItemBuilder::with_id(id, title)
            .accelerator(key)
            .build(app)
    };
    let application = SubmenuBuilder::new(app, "Book")
        .about(None)
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&item("leave", "退出 Book", "Cmd+Q")?)
        .build()?;
    let file = SubmenuBuilder::new(app, "文件")
        .item(&item("newWindow", "新建窗口", "Cmd+Shift+N")?)
        .item(&item("new", "新建文稿", "Cmd+N")?)
        .item(&item("open", "打开书籍…", "Cmd+O")?)
        .separator()
        .item(&item("save", "保存", "Cmd+S")?)
        .item(&item("saveAs", "另存为…", "Cmd+Shift+S")?)
        .item(&MenuItemBuilder::with_id("copyFile", "拷贝当前文件").build(app)?)
        .separator()
        .item(&item("close", "关闭窗口", "Cmd+W")?)
        .build()?;
    let edit = SubmenuBuilder::new(app, "编辑")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .separator()
        .item(&item("find", "查找", "Cmd+F")?)
        .build()?;
    let view = SubmenuBuilder::new(app, "显示")
        .item(&item("focus", "切换专注写作", "Cmd+Shift+F")?)
        .item(&item("mode", "切换源码模式", "Cmd+Shift+M")?)
        .item(&item("outline", "切换导航栏", "Cmd+Shift+L")?)
        .separator()
        .item(&item("largerText", "增大编辑字号", "Cmd+Equal")?)
        .item(&item("smallerText", "减小编辑字号", "Cmd+Minus")?)
        .item(&item("defaultText", "恢复默认字号", "Cmd+0")?)
        .build()?;
    MenuBuilder::new(app)
        .items(&[&application, &file, &edit, &view])
        .build()
}
fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AtomicBool::new(false))
        .manage(books::Books::default())
        .manage(recent::History::default())
        .register_asynchronous_uri_scheme_protocol("book-preview", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(preview::serve(&app.state::<books::Books>(), &request))
            });
        })
        .manage(runtime_paths::Locator::default())
        .manage(agents::WindowJobs::default())
        .manage(LaunchBooks::default())
        .setup(|app| {
            let store = Store::new(app.path().app_data_dir()?.join("drafts"))
                .map_err(std::io::Error::other)?;
            app.manage(Backend(Mutex::new(store)));
            Ok(())
        })
        .menu(menu)
        .on_menu_event(|app, event| {
            route_action(app, event.id().as_ref());
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.emit_to(window.label(), "action", "close");
            } else if let tauri::WindowEvent::Destroyed = event {
                window.state::<agents::WindowJobs>().close(window.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            covers::book_cover,
            covers::save_cover,
            new_window,
            launch_book,
            books::pick_book,
            recent::recent_books,
            recent::reopen_book,
            books::copy_entry,
            books::duplicate_entry,
            books::rename_entry,
            books::trash_entry,
            books::book_entries,
            books::book_folder,
            books::book_doc,
            preview::book_preview,
            books::create_agent_markdown,
            manuscript::manuscript_files,
            local_skills::local_skills,
            local_skills::read_local_skills,
            agents::runtime_models,
            agents::runtime_list,
            agents::runtime_pick,
            agents::runtime_auto,
            agents::runtime_add,
            agents::runtime_enable,
            agents::run_agent,
            agents::cancel_agent,
            refresh_doc,
            new_doc,
            open_doc,
            save_doc,
            write_draft,
            list_drafts,
            recover_doc,
            release_doc,
            read_image,
            file_info,
            reveal_file,
            finish_exit
        ])
        .build(tauri::generate_context!())
        .expect("无法初始化 Book")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if !app.state::<AtomicBool>().load(Ordering::SeqCst) {
                    api.prevent_exit();
                    route_action(app, "leave");
                }
            }
        })
}
