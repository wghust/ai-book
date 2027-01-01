use crate::{
    books::Books,
    documents::{error, Result},
    images, media,
};
use percent_encoding::percent_decode_str;
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::{
    http::{Request, Response},
    State, Url,
};

fn mime(path: &Path) -> Option<&'static str> {
    Some(
        match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
            "html" | "htm" => "text/html",
            "pdf" => "application/pdf",
            // Sidecar resources for a local HTML document.
            "css" => "text/css",
            "woff" => "font/woff",
            "woff2" => "font/woff2",
            "ttf" => "font/ttf",
            "otf" => "font/otf",
            ext => return media::mime(ext),
        },
    )
}

pub fn kind(path: &Path) -> Option<&'static str> {
    match mime(path) {
        Some("text/html") => Some("html"),
        Some("application/pdf") => Some("pdf"),
        Some(t) if t.starts_with("audio/") => Some("audio"),
        Some(t) if t.starts_with("video/") => Some("video"),
        Some(_) => None,
        None => images::format(path).map(|_| "image"),
    }
}

#[derive(serde::Serialize)]
pub struct Preview {
    kind: &'static str,
    url: String,
    fallback_url: Option<String>,
}

fn resolve(books: &Books, root: &Path, relative: &Path) -> Result<PathBuf> {
    let path = books.resolve(root, relative)?;
    if !path.is_file()
        || path
            .strip_prefix(root)
            .map_err(error)?
            .iter()
            .any(|s| s.to_string_lossy().starts_with('.'))
    {
        return Err("请选择书籍内的预览文件".into());
    }
    Ok(path)
}

#[tauri::command]
pub async fn book_preview(
    books: State<'_, Books>,
    root: PathBuf,
    relative: PathBuf,
) -> Result<Preview> {
    let path = resolve(&books, &root, &relative)?;
    let kind = kind(&path).ok_or("不支持预览此格式")?;
    resource(&books, &root, &relative, &path, kind)
}

fn image_version(path: &Path) -> Option<String> {
    let metadata = path.metadata().ok()?;
    let modified = metadata
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?;
    Some(format!("v={}-{}", modified.as_nanos(), metadata.len()))
}

// Use the same scoped resource for the file viewer and images embedded in a book.
pub fn inline_url(books: &Books, root: &Path, path: &Path, rasterize: bool) -> Option<String> {
    let relative = path.strip_prefix(root).ok()?;
    let path = resolve(books, root, relative).ok()?;
    if kind(&path) != Some("image") {
        return None;
    }
    let preview = resource(books, root, relative, &path, "image").ok()?;
    if rasterize {
        preview.fallback_url
    } else {
        Some(preview.url)
    }
}

fn resource(
    books: &Books,
    root: &Path,
    relative: &Path,
    path: &Path,
    kind: &'static str,
) -> Result<Preview> {
    let host = books.preview_host(root)?;
    let mut url = Url::parse(&format!("book-preview://{host}/")).map_err(error)?;
    url.path_segments_mut()
        .unwrap()
        .pop_if_empty()
        .extend(relative.iter().map(|s| s.to_string_lossy()));
    if kind == "image" {
        url.set_query(image_version(path).as_deref());
    }
    let fallback_url =
        if kind == "image" && matches!(images::format(&path), Some(images::Format::Original(_))) {
            let mut fallback = url.clone();
            fallback.query_pairs_mut().append_pair("raster", "1");
            Some(fallback.into())
        } else {
            None
        };
    Ok(Preview {
        fallback_url,
        kind,
        url: url.into(),
    })
}

pub fn serve(books: &Books, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let resolve_request = || {
        let root = books.preview_root(request.uri().host()?)?;
        let name = percent_decode_str(request.uri().path().strip_prefix('/')?)
            .decode_utf8()
            .ok()?;
        resolve(books, &root, Path::new(name.as_ref())).ok()
    };
    let missing = || {
        Response::builder()
            .status(404)
            .header("Content-Type", "text/plain; charset=utf-8")
            .body("文件不存在或无法预览".as_bytes().to_vec())
            .unwrap()
    };
    let Some(path) = resolve_request() else {
        return missing();
    };
    let mime = mime(&path);
    if let Some(media_type) = mime.filter(|t| t.starts_with("video/") || t.starts_with("audio/")) {
        return match request.method().as_str() {
            "GET" | "HEAD" => {
                media::serve(&path, media_type, request).unwrap_or_else(|_| missing())
            }
            _ => missing(),
        };
    }
    if request.method() != "GET" {
        return missing();
    }
    let query = request.uri().query().unwrap_or_default();
    let rasterize = query.split('&').any(|part| part == "raster=1");
    let cacheable = mime.is_none()
        && query.starts_with("v=")
        && image_version(&path).as_deref() == query.split('&').next();
    let resource = match mime {
        Some(t) => fs::read(&path).ok().map(|bytes| (t, bytes)),
        None => images::format(&path).and_then(|f| f.read(&path, rasterize).ok()),
    };
    let Some((mime, bytes)) = resource else {
        return missing();
    };
    let mut response = Response::builder()
        .header("Content-Type", mime)
        .header("X-Content-Type-Options", "nosniff")
        .header(
            "Cache-Control",
            if cacheable {
                "private, max-age=86400"
            } else {
                "no-store"
            },
        );
    if mime == "text/html" || mime == "image/svg+xml" {
        response = response.header("Content-Security-Policy",
            "default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; form-action 'none'; base-uri 'none'; sandbox allow-same-origin");
    }
    response.body(bytes).unwrap()
}
