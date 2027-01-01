use fs2::FileExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, String>;
pub fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Origin {
    pub book_root: Option<PathBuf>,
    pub path: Option<PathBuf>,
    pub digest: Option<String>,
    pub bom: bool,
    pub crlf: bool,
}

#[derive(Serialize, Deserialize)]
struct Draft {
    origin: Origin,
    text: String,
    revision: u64,
}

#[derive(Serialize)]
pub struct Document {
    pub book_root: Option<PathBuf>,
    pub id: String,
    pub path: Option<PathBuf>,
    pub text: String,
    pub revision: u64,
}

struct Session {
    origin: Origin,
    _lease: File,
    saved: u64,
    drafted: u64,
}

pub struct Store {
    root: PathBuf,
    sessions: HashMap<String, Session>,
}

pub(crate) fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
pub fn version(path: &Path) -> Result<Option<String>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(digest(&bytes))),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(error(e)),
    }
}

fn stage(path: &Path, bytes: &[u8]) -> Result<NamedTempFile> {
    let mut temp = NamedTempFile::new_in(path.parent().ok_or("路径没有父目录")?).map_err(error)?;
    if let Ok(metadata) = fs::metadata(path) {
        temp.as_file()
            .set_permissions(metadata.permissions())
            .map_err(error)?;
    }
    temp.write_all(bytes).map_err(error)?;
    temp.as_file().sync_all().map_err(error)?;
    Ok(temp)
}

fn unlink(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other.map_err(error),
    }
}

impl Store {
    pub fn new(root: PathBuf) -> Result<Self> {
        fs::create_dir_all(&root).map_err(error)?;
        Ok(Self {
            root,
            sessions: HashMap::new(),
        })
    }
    fn lease(&self, id: &str) -> Result<File> {
        Uuid::parse_str(id).map_err(error)?;
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(self.root.join(format!("{id}.lock")))
            .map_err(error)?;
        file.try_lock_exclusive().map_err(error)?;
        Ok(file)
    }
    fn draft_path(&self, id: &str) -> PathBuf {
        self.root.join(format!("{id}.json"))
    }
    fn session(&self, id: &str) -> Result<&Session> {
        self.sessions.get(id).ok_or_else(|| "文稿已关闭".into())
    }
    pub fn create(&mut self, path: Option<PathBuf>) -> Result<Document> {
        self.create_in_book(path, None)
    }
    pub fn create_in_book(
        &mut self,
        path: Option<PathBuf>,
        book_root: Option<PathBuf>,
    ) -> Result<Document> {
        let mut origin = Origin {
            book_root,
            ..Origin::default()
        };
        let mut text = String::new();
        if let Some(path) = path {
            let path = fs::canonicalize(path).map_err(error)?;
            let data = fs::read(&path).map_err(error)?;
            let body = data.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&data);
            let raw = std::str::from_utf8(body).map_err(|_| "请选择 UTF-8 编码的文稿")?;
            let crlf = raw.contains("\r\n") && !raw.replace("\r\n", "").contains('\n');
            text = raw.replace("\r\n", "\n");
            origin = Origin {
                book_root: origin.book_root,
                path: Some(path),
                digest: Some(digest(&data)),
                bom: body.len() != data.len(),
                crlf,
            };
        }
        let id = Uuid::new_v4().to_string();
        let lease = self.lease(&id)?;
        self.attach(id, origin, text, 0, lease)
    }
    fn attach(
        &mut self,
        id: String,
        origin: Origin,
        text: String,
        revision: u64,
        lease: File,
    ) -> Result<Document> {
        let doc = Document {
            book_root: origin.book_root.clone(),
            id: id.clone(),
            path: origin.path.clone(),
            text,
            revision,
        };
        self.sessions.insert(
            id,
            Session {
                origin,
                _lease: lease,
                saved: 0,
                drafted: revision,
            },
        );
        Ok(doc)
    }
    pub fn pending(&self) -> Result<Vec<String>> {
        let mut records = Vec::new();
        for item in fs::read_dir(&self.root).map_err(error)? {
            let path = item.map_err(error)?.path();
            if path.extension().and_then(|s| s.to_str()) == Some("json") {
                if let Some(id) = path.file_stem().and_then(|s| s.to_str()) {
                    if self.lease(id).is_ok() {
                        records.push(id.to_string());
                    }
                }
            }
        }
        Ok(records)
    }
    pub fn recover(&mut self, id: String) -> Result<Document> {
        let lease = self.lease(&id)?;
        let content = fs::read(self.draft_path(&id)).map_err(error)?;
        let draft: Draft = serde_json::from_slice(&content).map_err(error)?;
        self.attach(id, draft.origin, draft.text, draft.revision, lease)
    }
    pub fn draft(&mut self, id: &str, text: String, revision: u64) -> Result<()> {
        let session = self.session(id)?;
        if revision <= session.saved || revision <= session.drafted {
            return Ok(());
        }
        let draft = Draft {
            origin: session.origin.clone(),
            text,
            revision,
        };
        let path = self.draft_path(id);
        stage(&path, &serde_json::to_vec(&draft).map_err(error)?)?
            .persist(path)
            .map_err(error)?;
        self.sessions.get_mut(id).unwrap().drafted = revision;
        Ok(())
    }
    pub fn origin(&self, id: &str) -> Result<Origin> {
        Ok(self.session(id)?.origin.clone())
    }
    pub fn save(
        &mut self,
        id: &str,
        path: PathBuf,
        expected: Option<String>,
        text: String,
        revision: u64,
    ) -> Result<Option<String>> {
        let origin = self.origin(id)?;
        let mut data = Vec::new();
        if origin.bom {
            data.extend([0xef, 0xbb, 0xbf]);
        }
        let disk_text = if origin.crlf {
            text.replace('\n', "\r\n")
        } else {
            text
        };
        data.extend(disk_text.as_bytes());
        // Serialize competing Book instances for the short compare-and-replace section.
        let gate = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(self.root.join("save.lock"))
            .map_err(error)?;
        gate.lock_exclusive().map_err(error)?;
        let temp = stage(&path, &data)?;
        if version(&path)? != expected {
            return Err("CONFLICT".into());
        }
        if expected.is_none() {
            temp.persist_noclobber(&path).map_err(|e| {
                if e.error.kind() == io::ErrorKind::AlreadyExists {
                    "CONFLICT".into()
                } else {
                    error(e)
                }
            })?;
        } else {
            temp.persist(&path).map_err(error)?;
        }
        let draft_path = self.draft_path(id);
        let s = self.sessions.get_mut(id).unwrap();
        s.origin.path = Some(path);
        s.origin.digest = Some(digest(&data));
        s.saved = revision;
        let maintain_draft = || -> Result<()> {
            if s.drafted <= revision {
                unlink(&draft_path)?;
            } else {
                let mut draft: Draft =
                    serde_json::from_slice(&fs::read(&draft_path).map_err(error)?)
                        .map_err(error)?;
                draft.origin = s.origin.clone();
                stage(&draft_path, &serde_json::to_vec(&draft).map_err(error)?)?
                    .persist(&draft_path)
                    .map_err(error)?;
            }
            Ok(())
        };
        Ok(maintain_draft()
            .err()
            .map(|e| format!("文稿已保存，恢复草稿维护失败：{e}")))
    }
    pub fn close(&mut self, id: &str) -> Result<()> {
        self.session(id)?;
        unlink(&self.draft_path(id))?;
        unlink(&self.root.join(format!("{id}.lock")))?;
        self.sessions.remove(id);
        Ok(())
    }
    pub fn image_path(&self, id: &str, relative: &str) -> Result<PathBuf> {
        let origin = &self.session(id)?.origin;
        let dir = origin
            .path
            .as_ref()
            .and_then(|p| p.parent())
            .ok_or("请先保存文稿")?;
        if Path::new(relative).is_absolute()
            || relative.contains("://")
            || relative.starts_with("data:")
        {
            return Err("仅展示文稿目录中的图片".into());
        }
        let path = fs::canonicalize(dir.join(relative)).map_err(error)?;
        if !path.starts_with(dir) {
            return Err("图片路径超出文稿目录".into());
        }
        if !path.is_file() {
            return Err("请选择图片文件".into());
        }
        Ok(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};
    use tempfile::tempdir;

    #[test]
    fn preserves_bytes_permissions_and_rejects_bad_encoding() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("规划.md");
        fs::write(&path, b"\xef\xbb\xbf# A\r\n\r\n<!--raw-->").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        let mut store = Store::new(dir.path().join("drafts")).unwrap();
        let doc = store.create(Some(path.clone())).unwrap();
        assert_eq!(doc.text, "# A\n\n<!--raw-->");
        let version = store.origin(&doc.id).unwrap().digest;
        store
            .save(
                &doc.id,
                path.clone(),
                version,
                doc.text.replace("A", "B"),
                1,
            )
            .unwrap();
        assert_eq!(
            fs::read(&path).unwrap(),
            b"\xef\xbb\xbf# B\r\n\r\n<!--raw-->"
        );
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o640
        );
        fs::write(&path, [0xff]).unwrap();
        assert!(store.create(Some(path)).is_err());
    }

    #[test]
    fn concurrent_editors_deletion_and_failing_save_as_preserve_content() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("方案.md");
        fs::write(&path, "v0").unwrap();
        let mut a = Store::new(dir.path().join("drafts")).unwrap();
        let mut b = Store::new(dir.path().join("drafts")).unwrap();
        let first = a.create(Some(path.clone())).unwrap();
        let second = b.create(Some(path.clone())).unwrap();
        let base = b.origin(&second.id).unwrap().digest;
        a.save(&first.id, path.clone(), base.clone(), "one".into(), 1)
            .unwrap();
        assert_eq!(
            b.save(&second.id, path.clone(), base.clone(), "two".into(), 1)
                .unwrap_err(),
            "CONFLICT"
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "one");
        assert!(b
            .save(
                &second.id,
                dir.path().join("missing/copy.md"),
                None,
                "two".into(),
                1
            )
            .is_err());
        assert_eq!(b.origin(&second.id).unwrap().digest, base);
        fs::remove_file(&path).unwrap();
        assert_eq!(
            b.save(&second.id, path.clone(), base, "two".into(), 1)
                .unwrap_err(),
            "CONFLICT"
        );
        let copy = dir.path().join("copy.md");
        b.save(&second.id, copy.clone(), None, "two".into(), 1)
            .unwrap();
        assert!(!path.exists());
        assert_eq!(fs::read_to_string(copy).unwrap(), "two");
    }

    #[test]
    fn recover_newer_revision_and_never_resurrect_discarded_draft() {
        let dir = tempdir().unwrap();
        let root = dir.path().join("drafts");
        let mut store = Store::new(root.clone()).unwrap();
        let doc = store.create(None).unwrap();
        store.draft(&doc.id, "later".into(), 2).unwrap();
        let path = dir.path().join("plan.md");
        store
            .save(&doc.id, path.clone(), None, "saved".into(), 1)
            .unwrap();
        assert!(Store::new(root.clone())
            .unwrap()
            .pending()
            .unwrap()
            .is_empty());
        drop(store);
        let mut store = Store::new(root).unwrap();
        assert_eq!(store.pending().unwrap(), [doc.id.as_str()]);
        let restored = store.recover(doc.id.clone()).unwrap();
        assert_eq!(restored.text, "later");
        assert_eq!(fs::read_to_string(&path).unwrap(), "saved");
        let base = store.origin(&doc.id).unwrap().digest;
        store.save(&doc.id, path, base, restored.text, 2).unwrap();
        store.draft(&doc.id, "late callback".into(), 1).unwrap();
        assert!(!store.draft_path(&doc.id).exists());
        store.close(&doc.id).unwrap();
        assert!(store.draft(&doc.id, "late".into(), 3).is_err());
    }

    #[test]
    fn recovered_document_detects_external_edits_and_saves_a_copy() {
        let dir = tempdir().unwrap();
        let root = dir.path().join("drafts");
        let path = dir.path().join("方案.md");
        fs::write(&path, "打开时的版本").unwrap();
        let mut s = Store::new(root.clone()).unwrap();
        let file = s.create(Some(path.clone())).unwrap();
        s.draft(&file.id, "本地编辑".into(), 1).unwrap();
        drop(s);
        fs::write(&path, "其他编辑器更新").unwrap();
        let mut s = Store::new(root).unwrap();
        let recovered = s.recover(file.id).unwrap();
        let old = s.origin(&recovered.id).unwrap().digest;
        assert_eq!(
            s.save(&recovered.id, path.clone(), old, recovered.text.clone(), 1)
                .unwrap_err(),
            "CONFLICT"
        );
        let copy = dir.path().join("恢复副本.md");
        s.save(&recovered.id, copy.clone(), None, recovered.text, 1)
            .unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), "其他编辑器更新");
        assert_eq!(fs::read_to_string(copy).unwrap(), "本地编辑");
    }

    #[test]
    fn untitled_recovery_and_image_scope() {
        let dir = tempdir().unwrap();
        let root = dir.path().join("recovery");
        let mut s = Store::new(root.clone()).unwrap();
        let blank = s.create(None).unwrap();
        s.draft(&blank.id, "未命名".into(), 1).unwrap();
        drop(s);
        let mut s = Store::new(root).unwrap();
        let restored = s.recover(blank.id).unwrap();
        assert_eq!(restored.text, "未命名");
        assert!(restored.path.is_none());
        s.close(&restored.id).unwrap();
        let folder = dir.path().join("docs");
        fs::create_dir(&folder).unwrap();
        let file = folder.join("文稿.md");
        fs::write(&file, "").unwrap();
        let doc = s.create(Some(file)).unwrap();
        fs::write(folder.join("流程.png"), include_bytes!("../icons/icon.png")).unwrap();
        fs::write(
            dir.path().join("outside.png"),
            include_bytes!("../icons/icon.png"),
        )
        .unwrap();
        symlink(dir.path().join("outside.png"), folder.join("shortcut.png")).unwrap();
        let image = s.image_path(&doc.id, "./流程.png").unwrap();
        assert!(crate::images::data_url(&image, false)
            .unwrap()
            .starts_with("data:image/png;base64,"));
        for path in [
            "../outside.png",
            "shortcut.png",
            "https://example.com/test.png",
            "missing.png",
        ] {
            assert!(s.image_path(&doc.id, path).is_err())
        }
    }
}
