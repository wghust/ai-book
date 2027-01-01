use crate::documents::{error, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{fs, io::Read, path::Path};

#[cfg(target_os = "macos")]
mod platform {
    use core_foundation::{
        base::TCFType,
        data::{CFData, CFDataRef},
        string::{CFString, CFStringRef},
        url::{CFURLRef, CFURL},
    };
    use std::path::Path;
    extern "C" {
        fn book_image_header(data: CFDataRef) -> bool;
        fn book_image_extension(ext: CFStringRef) -> bool;
        fn book_create_image_preview(file: CFURLRef) -> CFDataRef;
    }
    pub fn recognizes(header: &[u8]) -> bool {
        let data = CFData::from_buffer(header);
        unsafe { book_image_header(data.as_concrete_TypeRef()) }
    }
    pub fn supported(ext: &str) -> bool {
        let extension = CFString::new(ext);
        unsafe { book_image_extension(extension.as_concrete_TypeRef()) }
    }
    pub fn png(path: &Path) -> Option<Vec<u8>> {
        let url = CFURL::from_path(path, false)?;
        let data = unsafe { book_create_image_preview(url.as_concrete_TypeRef()) };
        if data.is_null() {
            return None;
        }
        Some(
            unsafe { CFData::wrap_under_create_rule(data) }
                .bytes()
                .to_vec(),
        )
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    pub fn recognizes(_: &[u8]) -> bool {
        false
    }
    pub fn supported(_: &str) -> bool {
        false
    }
    pub fn png(_: &std::path::Path) -> Option<Vec<u8>> {
        None
    }
}

pub enum Format {
    Original(&'static str),
    CompressedSvg,
    System,
}

fn signature(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(&[255, 216, 255]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else {
        None
    }
}

pub fn format(path: &Path) -> Option<Format> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "gif" => "image/gif",
        "png" | "apng" => "image/png",
        "jpg" | "jpeg" | "jpe" | "jfif" => "image/jpeg",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "svgz" => return Some(Format::CompressedSvg),
        "avif" | "avis" | "avifs" => "image/avif",
        "heics" => "image/heic-sequence",
        "heifs" => "image/heif-sequence",
        "jxl" => "image/jxl",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        // Let Image I/O render RAW, layered files, textures and other system types.
        // These common extensions also work when the type registry is unavailable.
        #[cfg(target_os = "macos")]
        "tif" | "tiff" | "heic" | "heif" | "dng" | "cr2" | "psd" | "psb" | "icns" | "tga" => {
            return Some(Format::System)
        }
        _ if !ext.is_empty() && platform::supported(&ext) => return Some(Format::System),
        _ => {
            // Some downloaded images have no extension, or a generic one.
            let mut header = [0; 4096];
            if !fs::metadata(path).ok()?.is_file() {
                return None;
            }
            let mut file = fs::File::open(path).ok()?;
            let n = file.read(&mut header).ok()?;
            let header = &header[..n];
            if let Some(mime) = signature(header) {
                return Some(Format::Original(mime));
            }
            return platform::recognizes(header).then_some(Format::System);
        }
    };
    Some(Format::Original(mime))
}

impl Format {
    pub fn read(&self, path: &Path, rasterize: bool) -> Result<(&'static str, Vec<u8>)> {
        if let Self::Original(mime) = self {
            if !rasterize {
                let bytes = fs::read(path).map_err(error)?;
                return Ok((signature(&bytes).unwrap_or(mime), bytes));
            }
        }
        if matches!(self, Self::CompressedSvg) {
            let file = fs::File::open(path).map_err(error)?;
            let mut bytes = Vec::new();
            const MAX_SVG_BYTES: u64 = 64 * 1024 * 1024;
            flate2::read::GzDecoder::new(file)
                .take(MAX_SVG_BYTES + 1)
                .read_to_end(&mut bytes)
                .map_err(error)?;
            if bytes.len() as u64 > MAX_SVG_BYTES {
                return Err("解压后的 SVG 超过 64 MiB".into());
            }
            return Ok(("image/svg+xml", bytes));
        }
        let bytes = platform::png(path).ok_or("系统未能解码这张图片或生成快速查看预览")?;
        Ok(("image/png", bytes))
    }
}

pub fn data_url(path: &Path, rasterize: bool) -> Result<String> {
    let (mime, bytes) = format(path)
        .ok_or("无法识别的图片格式")?
        .read(path, rasterize)?;
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gif_bytes_are_preserved_for_book_and_markdown_previews() {
        let dir = tempfile::tempdir().unwrap();
        // Two one-pixel frames in a GIF89a logical screen.
        let mut gif = b"GIF89a\x01\0\x01\0\x80\0\0\0\0\0\xff\xff\xff".to_vec();
        let frame = b"\x21\xf9\x04\0\x0a\0\0\0\x2c\0\0\0\0\x01\0\x01\0\0\x02\x02\x44\x01\0";
        gif.extend_from_slice(frame);
        gif.extend_from_slice(frame);
        gif.push(0x3b);
        for name in ["动图.GIF", "download", "img.cache"] {
            let path = dir.path().join(name);
            fs::write(&path, &gif).unwrap();
            assert_eq!(crate::preview::kind(&path), Some("image"));
            assert_eq!(
                format(&path).unwrap().read(&path, false).unwrap(),
                ("image/gif", gif.clone())
            );
            assert_eq!(
                data_url(&path, false).unwrap(),
                format!("data:image/gif;base64,{}", STANDARD.encode(&gif))
            );
        }
    }

    #[test]
    fn compressed_svg_is_served_as_svg_without_changing_the_file() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("diagram.SVGZ");
        let svg = br#"<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>"#;
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        gzip.write_all(svg).unwrap();
        let compressed = gzip.finish().unwrap();
        fs::write(&path, &compressed).unwrap();
        assert_eq!(
            format(&path).unwrap().read(&path, false).unwrap(),
            ("image/svg+xml", svg.to_vec())
        );
        assert_eq!(fs::read(path).unwrap(), compressed);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn native_image_types_render_without_modifying_the_source() {
        for name in [
            "layers.PSD",
            "capture.DNG",
            "sample.TGA",
            "camera.CR2",
            "icon.ICNS",
        ] {
            assert_eq!(
                crate::preview::kind(Path::new(name)),
                Some("image"),
                "{name}"
            );
        }
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sample.TGA");
        let original = [
            0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 0, 24, 32, 30, 20, 10, 100, 110, 120,
        ];
        fs::write(&path, original).unwrap();
        let (mime, bytes) = format(&path).unwrap().read(&path, false).unwrap();
        assert_eq!(mime, "image/png");
        assert!(bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
        assert_eq!(fs::read(&path).unwrap(), original);
    }
}
