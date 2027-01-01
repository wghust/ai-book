// Only directories chosen with the system picker are recorded and can be reopened.
use crate::{
    books::Books,
    documents::{error, Result},
};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager, State};

#[derive(Default)]
pub struct History(Mutex<()>);

fn file(app: &AppHandle) -> Result<PathBuf> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(error)?
        .join("recent-books.json"))
}
fn read(path: &Path) -> Result<Vec<PathBuf>> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(error),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(error(e)),
    }
}
fn promote(file: &Path, root: &Path) -> Result<()> {
    let mut entries = read(file)?;
    entries.retain(|p| p != root);
    entries.insert(0, root.into());
    let mut temp =
        tempfile::NamedTempFile::new_in(file.parent().ok_or("缺少历史目录")?).map_err(error)?;
    temp.write_all(&serde_json::to_vec(&entries).map_err(error)?)
        .map_err(error)?;
    temp.persist(file).map_err(error)?;
    Ok(())
}
pub fn remember(app: &AppHandle, root: &Path) -> Result<()> {
    let state = app.state::<History>();
    let _guard = state.0.lock().map_err(error)?;
    promote(&file(app)?, root)
}
#[tauri::command]
pub fn recent_books(app: AppHandle) -> Result<Vec<PathBuf>> {
    read(&file(&app)?)
}
#[tauri::command]
pub fn reopen_book(app: AppHandle, books: State<Books>, root: PathBuf) -> Result<PathBuf> {
    if !recent_books(app.clone())?.contains(&root) {
        return Err("请先通过文件夹选择器打开这本书".into());
    }
    if !root.is_dir() || root.canonicalize().map_err(error)? != root {
        return Err("找不到原书籍目录，请重新选择文件夹".into());
    }
    books.register(&root)?;
    remember(&app, &root)?;
    Ok(root)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn history_persists_distinct_paths_in_recent_order() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("history");
        for path in ["/A/同名", "/B/同名", "/A/同名"] {
            promote(&file, Path::new(path)).unwrap();
        }
        assert_eq!(
            read(&file).unwrap(),
            vec![PathBuf::from("/A/同名"), PathBuf::from("/B/同名")]
        );
    }
}
