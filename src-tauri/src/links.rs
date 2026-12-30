use std::os::windows::process::CommandExt;
use url::Url;
use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

fn profile(owner: &str) -> bool {
    !owner.is_empty()
        && owner.len() <= 39
        && owner
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        && !owner.starts_with('-')
        && !owner.ends_with('-')
        && !owner.contains("--")
        && !matches!(
            owner.to_ascii_lowercase().as_str(),
            "dashboard"
                | "login"
                | "logout"
                | "settings"
                | "account"
                | "search"
                | "signup"
                | "new"
                | "notifications"
                | "explore"
                | "marketplace"
                | "trending"
                | "issues"
                | "pulls"
                | "orgs"
                | "organizations"
                | "users"
                | "apps"
                | "sessions"
                | "features"
                | "pricing"
                | "security"
        )
}

fn allowed(value: &str) -> bool {
    if value.len() > 2048 || value.chars().any(|c| c <= ' ' || c == '\\') {
        return false;
    }
    let Ok(url) = Url::parse(value) else {
        return false;
    };
    if !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.as_str() != value
        || url.scheme() != "https"
        || url.port().is_some()
    {
        return false;
    }
    if matches!(
        value,
        "https://gitcn.org/"
            | "https://gitcn.org/top"
            | "https://github.com/dashboard"
            | "https://github.com/settings/personal-access-tokens/new"
            | "https://github.com/login/device"
    ) {
        return true;
    }
    if url.host_str() != Some("github.com") {
        return false;
    }
    if url.path() == "/trending" {
        return matches!(
            url.query(),
            Some(
                "spoken_language_code=zh&since=daily"
                    | "spoken_language_code=zh&since=weekly"
                    | "spoken_language_code=zh&since=monthly"
            )
        );
    }
    if url.path() == "/search" {
        return url.query() == Some("type=repositories&q=stars:%3E10000&sort=stars&order=desc");
    }
    if url.query().is_some() {
        return false;
    }
    let parts: Vec<_> = url.path()[1..].split('/').collect();
    match parts.as_slice() {
        [owner] => profile(owner),
        [owner, repo, rest @ ..] => {
            crate::catalog::valid_repo(&format!("{owner}/{repo}"))
                && matches!(
                    rest,
                    [] | ["releases"]
                        | ["releases", "latest"]
                        | ["releases", "tag", _, ..]
                        | ["releases", "download", _, _, ..]
                )
        }
        _ => false,
    }
}
pub fn open(value: &str) -> Result<(), String> {
    if !allowed(value) {
        return Err("仅支持打开 GitHub 主页、项目、发布页和榜单来源。".into());
    }
    let url: Vec<_> = value.encode_utf16().chain([0]).collect();
    let verb: Vec<_> = "open".encode_utf16().chain([0]).collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            url.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize <= 32 {
        return Err("无法打开默认浏览器。".into());
    }
    Ok(())
}
pub fn reveal(path: &std::path::Path) -> Result<(), String> {
    let explorer =
        std::path::PathBuf::from(std::env::var_os("SystemRoot").ok_or("无法定位系统资源管理器。")?)
            .join("explorer.exe");
    std::process::Command::new(explorer)
        .arg("/select,")
        .arg(path)
        .creation_flags(0x08000000)
        .spawn()
        .map(|_| ())
        .map_err(|_| "无法在文件夹中显示此文件。".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn github_or_known_origins_only() {
        for u in [
            "https://github.com/lsying-love",
            "https://github.com/dashboard",
            "https://gitcn.org/top",
            "https://github.com/lsying-love/StarArc/releases/download/v1.2.0/StarArc%20Setup.exe",
        ] {
            assert!(allowed(u))
        }
        for u in [
            "http://github.com/a/b",
            "https://x@github.com/a/b",
            "https://github.com/a/b/issues",
            "https://github.com/logout",
            "https://github.com/a/b?x",
            "https://github.com/../../logout",
            "https://github.com.fake/a/b",
            "file:///x",
            "javascript:void(0)",
        ] {
            assert!(!allowed(u), "{u}")
        }
    }
}
