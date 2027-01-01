fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=native/image_preview.m");
        println!("cargo:rerun-if-changed=native/file_actions.m");
        cc::Build::new()
            .file("native/file_actions.m")
            .file("native/image_preview.m")
            .flag("-fobjc-arc")
            .compile("book_image_preview");
        for framework in [
            "Foundation",
            "AppKit",
            "UniformTypeIdentifiers",
            "ImageIO",
            "CoreGraphics",
            "QuickLookThumbnailing",
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    tauri_build::build()
}
