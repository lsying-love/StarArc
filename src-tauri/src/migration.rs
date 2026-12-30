//! Import only the Electron data used by StarArc. Opening LevelDB takes a lock,
//! rewrites the log and may compact data, so only open a disposable copy.
use rusty_leveldb::{Options, DB};
use serde_json::{Map, Value};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

const BOARDS: &[&str] = &["daily.json", "weekly.json", "monthly.json", "top.json"];
const STORAGE: &[&str] = &["prefs", "saved", "recent", "translations"];

// Avoid reading through junctions/symlinks in either profile.
fn regular(path: &Path, directory: bool) -> io::Result<bool> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e),
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(io::ErrorKind::InvalidInput.into());
        }
    }
    if (directory && meta.is_dir()) || (!directory && meta.is_file()) {
        Ok(true)
    } else {
        Err(io::ErrorKind::InvalidInput.into())
    }
}

fn read_limited(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    if !regular(path, false)? {
        return Err(io::ErrorKind::NotFound.into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(limit + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(bytes)
}

fn import_json(src: &Path, dest: &Path, name: &str) -> io::Result<()> {
    let source = src.join(name);
    let target = dest.join(name);
    if !regular(&source, false)? || regular(&target, false)? {
        return Ok(());
    }
    let bytes = read_limited(&source, 64 * 1024 * 1024)?;
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes);
    let value: Value = serde_json::from_slice(bytes).map_err(|_| io::ErrorKind::InvalidData)?;
    let valid = match name {
        "downloads.json" => value.is_array(),
        "updates.json" => value.is_object(),
        _ => value["id"].as_str() == name.strip_suffix(".json") && value["items"].is_array(),
    };
    if !valid {
        return Err(io::ErrorKind::InvalidData.into());
    }
    if !regular(dest, true)? {
        fs::create_dir(dest)?;
    }
    // create_new also handles another instance populating the destination
    // after the existence check. Never delete an existing profile file.
    let mut file = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&target)?;
    let result = file.write_all(bytes).and_then(|_| file.flush());
    drop(file);
    if result.is_err() {
        let _ = fs::remove_file(target);
    }
    result
}

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> io::Result<Self> {
        let root = std::env::temp_dir().canonicalize()?;
        let dir = root.join(format!("stararc-migration-{}", Uuid::new_v4()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            fs::DirBuilder::new().mode(0o700).create(&dir)?;
        }
        #[cfg(not(unix))]
        fs::create_dir(&dir)?;
        Ok(Self(dir))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        // Only this instance's newly created, absolute scratch directory.
        if self
            .0
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.starts_with("stararc-migration-"))
            && self.0.is_absolute()
            && regular(&self.0, true).unwrap_or(false)
            && fs::remove_dir_all(&self.0).is_err()
        {
            eprintln!("StarArc 迁移：无法清理临时数据库副本。");
        }
    }
}

fn digits(name: &str) -> bool {
    !name.is_empty() && name.bytes().all(|b| b.is_ascii_digit()) && name.parse::<u64>().is_ok()
}

fn copy_leveldb(source: &Path) -> io::Result<Scratch> {
    let current_path = source.join("CURRENT");
    let current = read_limited(&current_path, 128)?;
    let manifest = std::str::from_utf8(&current)
        .ok()
        .and_then(|s| s.strip_suffix('\n'))
        .filter(|s| s.strip_prefix("MANIFEST-").is_some_and(digits))
        .ok_or(io::ErrorKind::InvalidData)?;
    let tmp = Scratch::new()?;
    fs::write(tmp.0.join("CURRENT"), &current)?;
    // Only the selected manifest, data tables and numbered WAL files.
    // In particular, do not copy LOCK, LOG, temporary files or other stores.
    let mut budget = 128 * 1024 * 1024u64;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name != manifest
            && !name
                .split_once('.')
                .is_some_and(|(n, ext)| digits(n) && matches!(ext, "log" | "ldb" | "sst"))
        {
            continue;
        }
        let path = entry.path();
        if !regular(&path, false)? {
            return Err(io::ErrorKind::NotFound.into());
        }
        let mut out = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(tmp.0.join(&name))?;
        let length = io::copy(&mut fs::File::open(path)?.take(budget + 1), &mut out)?;
        budget = budget
            .checked_sub(length)
            .ok_or(io::ErrorKind::InvalidData)?;
    }
    if !regular(&tmp.0.join(manifest), false)? || read_limited(&current_path, 128)? != current {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(tmp)
}

// Chromium prefixes DOM strings with 1 for Latin-1 or 0 for little-endian
// UTF-16. Storage keys start with "_" + serialized origin + one NUL.
fn storage_key(key: &str, latin: bool) -> Vec<u8> {
    let mut bytes = b"_file://\0".to_vec();
    bytes.push(u8::from(latin));
    if latin {
        bytes.extend_from_slice(key.as_bytes());
    } else {
        bytes.extend(key.encode_utf16().flat_map(u16::to_le_bytes));
    }
    bytes
}

fn decode_value(bytes: &[u8]) -> Option<Value> {
    let (encoding, data) = bytes.split_first()?;
    let text: String = match *encoding {
        1 => data.iter().copied().map(char::from).collect(),
        0 if data.len() % 2 == 0 => char::decode_utf16(
            data.chunks_exact(2)
                .map(|v| u16::from_le_bytes([v[0], v[1]])),
        )
        .collect::<Result<_, _>>()
        .ok()?,
        _ => return None,
    };
    serde_json::from_str(&text).ok()
}

fn validated(key: &str, value: Value) -> Option<Value> {
    if key == "prefs" {
        let mut prefs = value.as_object()?.clone();
        prefs.retain(|k, v| match k.as_str() {
            "theme" => matches!(v.as_str(), Some("light" | "dark" | "system")),
            "profile" => v.is_string(),
            "chinese" | "sync" => v.is_boolean(),
            _ => false,
        });
        return Some(Value::Object(prefs));
    }
    // JS reads these as new Map(entries). One invalid pair must not prevent
    // loading the rest of the collection or starting the renderer.
    let Value::Array(mut rows) = value else {
        return None;
    };
    let original = rows.len();
    rows.retain(|pair| {
        let Some([id, item]) = pair.as_array().map(Vec::as_slice) else {
            return false;
        };
        if !id.is_string() || !item.is_object() {
            return false;
        }
        if key == "translations" {
            item["original"].is_string() && item["zh"].is_string()
        } else {
            item["fullName"].is_string()
                && item
                    .get("topics")
                    .is_none_or(|v| v.as_array().is_some_and(|a| a.iter().all(Value::is_string)))
        }
    });
    if rows.len() != original {
        eprintln!("StarArc 迁移：{key} 中部分条目格式不正确，已跳过。");
    }
    Some(Value::Array(rows))
}

fn read_database(source: &Path) -> Result<Map<String, Value>, String> {
    let tmp = copy_leveldb(source)
        .map_err(|e| format!("无法复制旧版本地存储（{:?}），请关闭旧版后重试。", e.kind()))?;
    let opts = Options {
        create_if_missing: false,
        paranoid_checks: true,
        ..Options::default()
    };
    let mut db = DB::open(&tmp.0, opts).map_err(|_| "旧版本地存储损坏或格式不兼容。")?;
    let snapshot = db.get_snapshot();
    let mut result = Map::new();
    for &key in STORAGE {
        // Point lookups only. Never enumerate the database or other origins.
        for latin in [true, false] {
            let bytes = match db.get_at(&snapshot, &storage_key(key, latin)) {
                Ok(Some(raw)) => raw,
                Ok(None) => continue,
                Err(_) => {
                    eprintln!("StarArc 迁移：无法读取旧版 {key}。");
                    break;
                }
            };
            if let Some(value) = decode_value(&bytes).and_then(|v| validated(key, v)) {
                result.insert(key.into(), value);
            } else {
                eprintln!("StarArc 迁移：旧版 {key} 编码或 JSON 格式不正确，已跳过。");
            }
            break;
        }
    }
    drop(snapshot);
    let _ = db.close();
    Ok(result)
}

pub fn migrate(legacy: &Path, root: &Path) -> Result<Value, String> {
    let empty = || Value::Object(Map::new());
    match regular(legacy, true) {
        Ok(false) => return Ok(empty()),
        Err(_) => return Err("无法访问旧版 StarArc 目录，已跳过迁移。".into()),
        Ok(true) => {}
    }
    if root.starts_with(legacy) {
        return Err("迁移目标不能位于旧版目录内。".into());
    }
    if !regular(root, true).map_err(|_| "新版数据目录不可用。")? {
        fs::create_dir_all(root).map_err(|_| "无法创建新版数据目录。")?;
    }
    let old_path = legacy.canonicalize().map_err(|_| "无法确认旧版目录。")?;
    if root
        .canonicalize()
        .map_err(|_| "无法确认新版目录。")?
        .starts_with(&old_path)
    {
        return Err("迁移目标不能位于旧版目录内。".into());
    }

    for name in ["downloads.json", "updates.json"] {
        if let Err(e) = import_json(legacy, root, name) {
            eprintln!("StarArc 迁移：跳过 {name}（{:?}）。", e.kind());
        }
    }
    let boards = legacy.join("boards");
    match regular(&boards, true) {
        Ok(true) => {
            for name in BOARDS {
                if let Err(e) = import_json(&boards, &root.join("boards"), name) {
                    eprintln!("StarArc 迁移：跳过榜单 {name}（{:?}）。", e.kind());
                }
            }
        }
        Err(_) => eprintln!("StarArc 迁移：无法读取旧版榜单目录。"),
        Ok(false) => {}
    }

    let local = legacy.join("Local Storage");
    let db = local.join("leveldb");
    for folder in [&local, &db] {
        match regular(folder, true) {
            Ok(false) => return Ok(empty()),
            Ok(true) => {}
            Err(_) => {
                return Err("旧版本地存储目录不可用。".into());
            }
        }
    }
    match std::panic::catch_unwind(|| read_database(&db)) {
        Ok(Ok(data)) => Ok(Value::Object(data)),
        Ok(Err(reason)) => Err(reason),
        Err(_) => Err("旧版本地存储损坏，已跳过。".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn write_fixture_db(dir: &Path) {
        fs::create_dir_all(dir).unwrap();
        let mut db = DB::open(dir, Options::default()).unwrap();
        let utf16 = |data: Value| {
            let mut bytes = vec![0];
            bytes.extend(data.to_string().encode_utf16().flat_map(u16::to_le_bytes));
            bytes
        };
        db.put(
            b"_file://\0\x01prefs",
            b"\x01{\"theme\":\"dark\",\"sync\":false,\"chinese\":true,\"profile\":\"demo\"}",
        )
        .unwrap();
        db.put(
            b"_file://\0\x01saved",
            b"\x01[[\"demo/app\",{\"fullName\":\"demo/App\",\"description\":\"caf\xe9\"}]]",
        )
        .unwrap();
        db.put(
            &storage_key("recent", false),
            &utf16(json!([
                ["demo/app", {"fullName":"demo/App","zh":"示例 🗂"}], null
            ])),
        )
        .unwrap();
        db.put(
            b"_file://\0\x01translations",
            &utf16(json!([
                ["demo/app", {"original":"Example", "zh":"示例"}]
            ])),
        )
        .unwrap();
        // Unrelated records and origins must not be imported.
        db.put(b"_file://\0\x01unrelated", b"\x01{}").unwrap();
        db.put(
            b"_https://example.org\0\x01prefs",
            b"\x01{\"theme\":\"light\"}",
        )
        .unwrap();
        db.flush().unwrap();
        db.close().unwrap();
    }

    #[test]
    fn import_chromium_latin1_and_utf16_without_touching_source() {
        let temp = Scratch::new().unwrap();
        let old = temp.0.join("legacy");
        let new = temp.0.join("new");
        let source = old.join("Local Storage").join("leveldb");
        write_fixture_db(&source);
        fs::write(source.join("LOCK"), b"do not copy").unwrap();
        let dump = || {
            let mut files = fs::read_dir(&source)
                .unwrap()
                .map(|e| {
                    let path = e.unwrap().path();
                    (
                        path.file_name().unwrap().to_owned(),
                        fs::read(path).unwrap(),
                    )
                })
                .collect::<Vec<_>>();
            files.sort();
            files
        };
        let before = dump();
        let copy = copy_leveldb(&source).unwrap();
        assert!(!copy.0.join("LOCK").exists());
        assert!(!copy.0.join("LOG").exists());
        drop(copy);
        let imported = migrate(&old, &new).unwrap();
        assert_eq!(
            imported,
            json!({
                "prefs":{"theme":"dark","sync":false,"chinese":true,"profile":"demo"},
                "saved":[["demo/app", {"fullName":"demo/App","description":"café"}]],
                "recent":[["demo/app", {"fullName":"demo/App","zh":"示例 🗂"}]],
                "translations":[["demo/app", {"original":"Example","zh":"示例"}]]
            })
        );
        assert_eq!(before, dump());
    }

    #[test]
    fn json_import_is_allowlisted_and_never_overwrites() {
        let temp = Scratch::new().unwrap();
        let old = temp.0.join("legacy");
        let new = temp.0.join("new");
        fs::create_dir_all(old.join("boards")).unwrap();
        fs::create_dir(&new).unwrap();
        fs::write(old.join("downloads.json"), b"[]").unwrap();
        fs::write(old.join("updates.json"), b"{}").unwrap();
        fs::write(new.join("updates.json"), b"keep").unwrap();
        fs::write(old.join("unrelated.json"), b"{}").unwrap();
        fs::write(
            old.join("boards/daily.json"),
            br#"{"id":"daily","items":[]}"#,
        )
        .unwrap();
        fs::write(old.join("boards/weekly.json"), b"broken").unwrap();
        fs::write(old.join("boards/other.json"), b"{}").unwrap();
        assert_eq!(migrate(&old, &new).unwrap(), json!({}));
        assert_eq!(fs::read(new.join("downloads.json")).unwrap(), b"[]");
        assert_eq!(fs::read(new.join("updates.json")).unwrap(), b"keep");
        assert_eq!(fs::read(old.join("updates.json")).unwrap(), b"{}");
        assert!(new.join("boards/daily.json").is_file());
        assert!(!new.join("boards/weekly.json").exists());
        assert!(!new.join("boards/other.json").exists());
        assert!(!new.join("unrelated.json").exists());
        assert!(migrate(&old, &old).is_err());
        fs::write(old.join("downloads.json"), b"[1]").unwrap();
        migrate(&old, &new).unwrap();
        assert_eq!(fs::read(new.join("downloads.json")).unwrap(), b"[]");
    }

    #[test]
    fn absent_or_corrupt_storage_is_nonfatal() {
        let temp = Scratch::new().unwrap();
        let old = temp.0.join("legacy");
        let new = temp.0.join("new");
        assert_eq!(migrate(&old, &new).unwrap(), json!({}));
        assert!(!new.exists());
        let source = old.join("Local Storage").join("leveldb");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("CURRENT"), b"../invalid\n").unwrap();
        fs::write(old.join("updates.json"), br#"{"manual":[]}"#).unwrap();
        assert!(migrate(&old, &new).is_err());
        assert!(new.join("updates.json").exists());
        assert_eq!(fs::read(source.join("CURRENT")).unwrap(), b"../invalid\n");
        assert!(decode_value(&[0, 0]).is_none());
        assert!(decode_value(&[2, 3]).is_none());
        assert!(decode_value(b"\x01not json").is_none());
    }
}
