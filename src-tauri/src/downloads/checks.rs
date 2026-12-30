use percent_encoding::percent_decode_str;
use regex::Regex;
use reqwest::header::{HeaderMap, CONTENT_ENCODING, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE};
use serde_json::Value;
use std::sync::LazyLock;
use url::Url;

const HOSTS: &[&str] = &[
    "release-assets.githubusercontent.com",
    "objects.githubusercontent.com",
    "github-releases.githubusercontent.com",
    "github-production-release-asset-2e65be.s3.amazonaws.com",
];
const MAX_SIZE: u64 = (1 << 53) - 1;

pub(super) fn valid_tag(tag: &str) -> bool {
    static BAD: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)[\x00-\x20\\?#]|%(?:2e|2f|5c)").unwrap());
    tag.encode_utf16().count() <= 256
        && !BAD.is_match(tag)
        && tag.split('/').all(|s| !matches!(s, "" | "." | ".."))
}

// Keep in step with ui/packages.mjs. Architecture determines recommendation,
// not eligibility: e.g. a user can manually select a package for another PC.
pub(crate) fn valid_package(repo: &str, name: &str) -> bool {
    static BAD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r#"(?i)^[.]|[<>:"/\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|%(?:2e|2f|5c|3a)|^(?:con(?:in\$|out\$)?|aux|prn|nul|clock\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)"#
    ).unwrap()
    });
    static CAMEL: LazyLock<Regex> = LazyLock::new(|| Regex::new("([a-z])([A-Z])").unwrap());
    static WINDOWS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"^(?:(?:windows|win)(?:10|11|32|64|(?:32)?(?:x64|x86|arm64|amd64|aarch64))?|msvc)$",
        )
        .unwrap()
    });
    static SPECIAL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^librehardwaremonitor(?:\.net\.[0-9]+)?\.zip$").unwrap());
    static SKIP: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
        r"^(?:linux(?:32|64)?|gnu|ubuntu|centos|debian|fedora|glibc|musl|darwin|mac(?:osx?|book)?|osx|apple|ios|android|apk|appimage|flatpak|snap|chromeos|(?:free|net|open)?bsd|solaris|aix|unix|riscv\d*|mips\w*|ppc\w*|s390x|armv\d\w*|armhf|arm32|aarch32|",
        r"debug(?:ger|ging|symbols?)?|dbg|pdbs?|dsym|symbols?|sym|sources?|src|headers?|sdk|devel|checksums?|sha\d+|signatures?|sig|uninstall(?:er)?|updater|patch|delta|tests?|testing|nightlydebug|withdebinfo|relwithdebinfo|bootstrapper|dependencies|driver|assets|resources|translations?)$"
    )).unwrap()
    });

    if name.trim() != name || name.encode_utf16().count() > 220 || BAD.is_match(name) {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    let installer = [
        ".exe",
        ".msi",
        ".msix",
        ".appx",
        ".msixbundle",
        ".appxbundle",
    ]
    .iter()
    .any(|suffix| lower.ends_with(*suffix));
    if !installer
        && ![".zip", ".7z", ".rar", ".tar.gz", ".tar.xz"]
            .iter()
            .any(|s| lower.ends_with(*s))
    {
        return false;
    }
    let mut windows = installer
        || (repo.eq_ignore_ascii_case("librehardwaremonitor/librehardwaremonitor")
            && SPECIAL.is_match(&lower));
    let parts = CAMEL.replace_all(name, "$1-$2").to_ascii_lowercase();
    for token in parts.split(|c: char| !c.is_ascii_alphanumeric()) {
        if SKIP.is_match(token) {
            return false;
        }
        windows |= WINDOWS.is_match(token);
    }
    windows
}

fn secure(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
}

pub(super) fn redirect(base: &Url, location: &str) -> Result<Url, String> {
    let invalid = "下载跳转目标不在 GitHub 允许列表中。";
    let next = base.join(location).map_err(|_| invalid.to_owned())?;
    if location.trim().is_empty()
        || !secure(&next)
        || !HOSTS.contains(&next.host_str().unwrap_or(""))
    {
        return Err(invalid.into());
    }
    Ok(next)
}

pub(super) struct Asset {
    pub url: Url,
    pub size: u64,
    pub digest: Option<String>,
}

impl Asset {
    pub fn from_release(repo: &str, tag: &str, name: &str, asset: &Value) -> Result<Self, String> {
        let invalid = "下载地址与 GitHub 发布信息不符。";
        let raw = asset["url"].as_str().ok_or(invalid)?;
        let url = Url::parse(raw).map_err(|_| invalid)?;
        let prefix = format!("/{repo}/releases/download/");
        let path = url.path();
        if asset["name"].as_str() != Some(name)
            || raw != url.as_str()
            || !secure(&url)
            || url.host_str() != Some("github.com")
            || url.query().is_some()
            || !path
                .get(..prefix.len())
                .is_some_and(|s| s.eq_ignore_ascii_case(&prefix))
            || percent_decode_str(&path[prefix.len()..])
                .decode_utf8()
                .map_err(|_| invalid)?
                != format!("{tag}/{name}")
        {
            return Err(invalid.into());
        }
        let digest = match &asset["digest"] {
            Value::Null => None,
            Value::String(s) if s.is_empty() => None,
            Value::String(s)
                if s.len() == 71
                    && s.to_ascii_lowercase().starts_with("sha256:")
                    && s.as_bytes()[7..].iter().all(u8::is_ascii_hexdigit) =>
            {
                Some(s[7..].to_ascii_lowercase())
            }
            _ => return Err("发布文件的 SHA-256 格式无效。".into()),
        };
        let size = asset["size"].as_u64().ok_or("发布文件大小无效。")?;
        if size > MAX_SIZE || (size == 0 && digest.is_none()) {
            return Err("发布文件缺少可核对的大小或摘要，请打开发布页。".into());
        }
        Ok(Self { url, size, digest })
    }
}

// A 200 response to Range replaces the local prefix. A 206 may only supply
// precisely the suffix requested for the same total, never a different slice.
pub(super) fn response_size(
    status: u16,
    headers: &HeaderMap,
    expected: u64,
    offset: u64,
) -> Result<u64, String> {
    let invalid = "下载文件大小或续传范围与发布信息不符。";
    let header = |name: &str| -> Result<&str, String> {
        if headers.get_all(name).iter().nth(1).is_some() {
            return Err(invalid.into());
        }
        headers
            .get(name)
            .map_or(Ok(""), |v| v.to_str().map_err(|_| invalid.to_owned()))
    };
    let mime = header(CONTENT_TYPE.as_str())?.to_ascii_lowercase();
    let encoding = header(CONTENT_ENCODING.as_str())?;
    if mime.starts_with("text/html")
        || mime.starts_with("application/json")
        || (!encoding.is_empty() && !encoding.eq_ignore_ascii_case("identity"))
    {
        return Err("GitHub 未返回原始发布文件。".into());
    }
    let raw = header(CONTENT_LENGTH.as_str())?;
    let length = if headers.contains_key(CONTENT_LENGTH) {
        Some(raw.parse::<u64>().map_err(|_| invalid)?)
    } else {
        None
    };
    match status {
        200 if !headers.contains_key(CONTENT_RANGE) => {
            let total = if expected > 0 {
                expected
            } else {
                length.unwrap_or(0)
            };
            if total > 0 && total <= MAX_SIZE && length.unwrap_or(total) == total {
                return Ok(total);
            }
        }
        206 if offset > 0 && offset < expected && length == Some(expected - offset) => {
            if header(CONTENT_RANGE.as_str())?
                == format!("bytes {offset}-{}/{expected}", expected - 1)
            {
                return Ok(expected);
            }
        }
        _ => {}
    }
    Err(invalid.into())
}
