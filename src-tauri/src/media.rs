use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::Path,
};
use tauri::http::{Method, Request, Response, StatusCode};

pub fn mime(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "mp4" | "m4v" => "video/mp4",
        "mov" | "qt" => "video/quicktime",
        "webm" => "video/webm",
        "ogv" => "video/ogg",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "mpeg" | "mpg" => "video/mpeg",
        "3gp" => "video/3gpp",
        "mp3" => "audio/mpeg",
        "m4a" | "m4b" => "audio/mp4",
        "aac" => "audio/aac",
        "wav" | "wave" => "audio/wav",
        "flac" => "audio/flac",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "aif" | "aiff" | "aifc" => "audio/aiff",
        "caf" => "audio/x-caf",
        "weba" => "audio/webm",
        _ => return None,
    })
}

// WebKit probes the first two bytes, then requests single ranges as playback
// advances or the user seeks. End offsets in HTTP ranges are inclusive.
fn byte_range(header: &str, size: u64) -> Option<(u64, u64)> {
    let (start, end) = header.strip_prefix("bytes=")?.trim().split_once('-')?;
    let last = size.checked_sub(1)?;
    if start.is_empty() {
        let suffix = end.parse::<u64>().ok()?;
        return (suffix > 0).then(|| (size.saturating_sub(suffix), last));
    }
    let start = start.parse::<u64>().ok()?;
    let end = if end.is_empty() {
        last
    } else {
        end.parse::<u64>().ok()?.min(last)
    };
    (start <= end).then_some((start, end))
}

pub fn serve(path: &Path, mime: &str, request: &Request<Vec<u8>>) -> io::Result<Response<Vec<u8>>> {
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    let mut response = Response::builder()
        .header("Content-Type", mime)
        .header("X-Content-Type-Options", "nosniff")
        .header("Accept-Ranges", "bytes");
    if request.method() == Method::HEAD {
        return Ok(response
            .header("Content-Length", size)
            .body(Vec::new())
            .unwrap());
    }
    let length = if let Some(header) = request.headers().get("Range") {
        let Some((start, end)) = header.to_str().ok().and_then(|s| byte_range(s, size)) else {
            return Ok(response
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header("Content-Range", format!("bytes */{size}"))
                .body(Vec::new())
                .unwrap());
        };
        // The scheme responder owns a complete buffer per response.
        let length = (end - start + 1).min(2 * 1024 * 1024);
        file.seek(SeekFrom::Start(start))?;
        response = response.status(StatusCode::PARTIAL_CONTENT).header(
            "Content-Range",
            format!("bytes {start}-{}/{size}", start + length - 1),
        );
        length
    } else {
        size
    };
    let mut bytes = Vec::new();
    file.take(length).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != length {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    Ok(response
        .header("Content-Length", length)
        .body(bytes)
        .unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn serves_probes_seeks_and_head_from_large_files() {
        let file = tempfile::NamedTempFile::new().unwrap();
        file.as_file().set_len(8_000_000).unwrap();
        let get = |range: &str| {
            let req = Request::get("/")
                .header("Range", range)
                .body(vec![])
                .unwrap();
            serve(file.path(), "video/mp4", &req).unwrap()
        };
        for (range, expected, length) in [
            ("bytes=0-1", "bytes 0-1/8000000", 2),
            ("bytes=3300000-", "bytes 3300000-5397151/8000000", 2097152),
            ("bytes=-100", "bytes 7999900-7999999/8000000", 100),
        ] {
            let response = get(range);
            assert_eq!(response.status(), 206);
            assert_eq!(response.headers()["Content-Range"], expected);
            assert_eq!(response.body().len(), length);
        }
        assert_eq!(get("bytes=8000000-").status(), 416);
        let head = serve(
            file.path(),
            "video/mp4",
            &Request::head("/").body(vec![]).unwrap(),
        )
        .unwrap();
        assert_eq!(head.headers()["Content-Length"], "8000000");
        assert!(head.body().is_empty());
    }
}
