// Only the flattened preview is persisted. Uploaded originals and model SVG stay out of the book.
use crate::{
    books::Books,
    documents::{digest, error, Result},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    fs,
    io::Write,
    os::unix::ffi::OsStrExt,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};
use tempfile::NamedTempFile;

const JPEG: &str = "data:image/jpeg;base64,";
const LIMIT: usize = 4 * 1024 * 1024;

fn destination(app: &AppHandle, root: &Path) -> Result<PathBuf> {
    if app.state::<Books>().preview_host(root).is_err()
        && !crate::recent::recent_books(app.clone())?
            .iter()
            .any(|p| p == root)
    {
        return Err("请先打开这本书".into());
    }
    let key = digest(root.as_os_str().as_bytes());
    Ok(app
        .path()
        .app_data_dir()
        .map_err(error)?
        .join("covers")
        .join(format!("{key}.jpg")))
}

fn read(path: &Path) -> Result<Option<String>> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(error(e)),
        Ok(meta) if meta.is_file() && meta.len() <= LIMIT as u64 => Ok(Some(format!(
            "{JPEG}{}",
            STANDARD.encode(fs::read(path).map_err(error)?)
        ))),
        _ => Err("封面文件异常".into()),
    }
}

fn write(path: &Path, image: &str) -> Result<()> {
    let data = image
        .strip_prefix(JPEG)
        .filter(|s| s.len() <= LIMIT * 4 / 3 + 4)
        .ok_or("封面格式或大小无效")?;
    let bytes = STANDARD.decode(data).map_err(error)?;
    if bytes.len() > LIMIT || !bytes.starts_with(&[255, 216, 255]) || !bytes.ends_with(&[255, 217])
    {
        return Err("封面须为 4 MiB 以内的 JPEG".into());
    }
    let parent = path.parent().ok_or("缺少封面目录")?;
    fs::create_dir_all(parent).map_err(error)?;
    let mut temp = NamedTempFile::new_in(parent).map_err(error)?;
    temp.write_all(&bytes).map_err(error)?;
    temp.as_file().sync_all().map_err(error)?;
    temp.persist(path).map_err(error)?;
    Ok(())
}

#[tauri::command]
pub async fn book_cover(app: AppHandle, root: PathBuf) -> Result<Option<String>> {
    read(&destination(&app, &root)?)
}

#[tauri::command]
pub async fn save_cover(app: AppHandle, root: PathBuf, image: String) -> Result<()> {
    write(&destination(&app, &root)?, &image)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cover_round_trip_and_failed_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("covers/book.jpg");
        assert_eq!(read(&path).unwrap(), None);
        let url = format!("{JPEG}{}", STANDARD.encode([255, 216, 255, 0, 255, 217]));
        write(&path, &url).unwrap();
        assert!(write(&path, "data:image/svg+xml,<svg/>").is_err());
        assert!(write(&path, &format!("{JPEG}AAAA")).is_err());
        assert_eq!(read(&path).unwrap(), Some(url));
    }
}
