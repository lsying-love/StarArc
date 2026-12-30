use super::checks::{redirect, response_size};
use super::*;
use reqwest::header::{HeaderMap, CONTENT_ENCODING, CONTENT_LENGTH, CONTENT_RANGE};
use url::Url;

#[test]
fn reject_unsafe_or_unrelated_packages() {
    for file in [
        "../A.exe",
        "..\\A.exe",
        "x.zip:evil.exe",
        "CON.exe",
        "A%2Fbad.msi",
        "COM1.exe",
        "x\u{202e}cod.exe",
        ".hidden.exe",
        "app-win64-symbols.7z",
        "app-darwin-x64.zip",
        "app-debug-x64.exe",
        "app-linux-win64.zip",
        "LibreHardwareMonitor.zip",
        "app.zip",
        "app.exe.bat",
        "Test-win-x64.zip.sig",
    ] {
        assert!(!valid_package("demo/app", file), "{file}");
    }
    for file in [
        "StarArc-1.1.0-win-x64.7z",
        "StarArc-1.1.0-win-x64-portable-SFX.exe",
        "App-ARM64.msixbundle",
        "LocalSend-1.19.1-windows-x86-64.zip",
        "Code-win32-x64.zip",
    ] {
        assert!(valid_package("demo/app", file), "{file}");
    }
    assert!(valid_package(
        "LibreHardwareMonitor/LibreHardwareMonitor",
        "LibreHardwareMonitor.zip"
    ));
    assert!(!valid_tag("v1/../bad"));
    assert!(!valid_tag("v1%5c2"));
    assert!(valid_tag("release/v1.2.3"));
}

#[test]
fn release_and_cdn_are_bound_to_trusted_origins() {
    let raw = "https://github.com/Demo/App/releases/download/v1%2B1/app%20x64.exe";
    let mut info = json!({"name":"app x64.exe", "size":0, "url":raw});
    let asset = |v: &Value| Asset::from_release("demo/app", "v1+1", "app x64.exe", v);
    assert!(asset(&info).is_err());
    info["digest"] = json!(format!("sha256:{}", "AB".repeat(32)));
    let verified = asset(&info).unwrap();
    assert_eq!(verified.digest.unwrap(), "ab".repeat(32));
    info["url"] = json!(raw.replace("Demo/", "another/"));
    assert!(asset(&info).is_err());
    info["url"] = json!(raw.replace("v1%2B1", "v2"));
    assert!(asset(&info).is_err());
    info["url"] = json!(raw);
    info["digest"] = json!("sha256:short");
    assert!(asset(&info).is_err());

    let base = Url::parse(raw).unwrap();
    assert!(redirect(
        &base,
        "https://release-assets.githubusercontent.com/asset?key=demo"
    )
    .is_ok());
    for target in [
        "https://github.com/external",
        "https://objects.githubusercontent.com.evil.test/a",
        "http://release-assets.githubusercontent.com/a",
        "https://example@objects.githubusercontent.com/a",
        "https://objects.githubusercontent.com:4433/a",
    ] {
        assert!(redirect(&base, target).is_err(), "{target}");
    }
}

#[test]
fn validate_ranges_and_full_restart() {
    let mut h = HeaderMap::new();
    h.insert(CONTENT_LENGTH, "6".parse().unwrap());
    h.insert(CONTENT_RANGE, "bytes 4-9/10".parse().unwrap());
    assert_eq!(response_size(206, &h, 10, 4).unwrap(), 10);
    assert!(response_size(206, &h, 10, 0).is_err());
    assert!(response_size(200, &h, 10, 4).is_err());
    for range in [
        "bytes 0-5/10",
        "bytes 4-8/10",
        "bytes 4-9/11",
        "bytes 4-9/*",
    ] {
        h.insert(CONTENT_RANGE, range.parse().unwrap());
        assert!(response_size(206, &h, 10, 4).is_err());
    }
    h.remove(CONTENT_RANGE);
    assert!(response_size(206, &h, 10, 4).is_err());
    assert!(response_size(200, &h, 10, 4).is_err());
    h.insert(CONTENT_LENGTH, "10".parse().unwrap());
    assert_eq!(response_size(200, &h, 10, 4).unwrap(), 10);
    assert_eq!(response_size(200, &h, 0, 0).unwrap(), 10);
    h.insert(CONTENT_ENCODING, "gzip".parse().unwrap());
    assert!(response_size(200, &h, 10, 0).is_err());
}

#[test]
fn name_collisions_and_history_do_not_escape_folder() {
    assert_eq!(numbered_name("Tool-win.tar.gz", 2), "Tool-win (2).tar.gz");
    assert!(valid_saved("Tool-win.tar.gz", "Tool-win (2).tar.gz"));
    assert!(!valid_saved("Tool.exe", "../Tool.exe"));
    assert!(!valid_saved("Tool.exe", "Tool (2).exe:foo"));
    let folder = std::env::temp_dir().join(format!("stararc-test-{}", Uuid::new_v4()));
    fs::create_dir(&folder).unwrap();
    let original = folder.join("Tool-win.zip");
    fs::write(&original, b"existing").unwrap();
    let tmp = Partial(folder.join("scratch.part"));
    fs::write(&tmp.0, b"new").unwrap();
    let saved = publish(&folder, &tmp, "Tool-win.zip").unwrap();
    assert_eq!(saved, "Tool-win (1).zip");
    drop(tmp);
    assert!(!folder.join("scratch.part").exists());
    assert_eq!(fs::read(&original).unwrap(), b"existing");
    assert_eq!(fs::read(folder.join(&saved)).unwrap(), b"new");
    fs::remove_file(original).unwrap();
    fs::remove_file(folder.join(saved)).unwrap();
    fs::remove_dir(folder).unwrap();
}
