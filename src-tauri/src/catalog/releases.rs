use super::{count, non_public, read_body, text, valid_repo, Catalog, ResultJson, API, GITHUB};
use crate::downloads::valid_package;
use crate::network::http_error;
use percent_encoding::percent_decode_str;
use regex::Regex;
use scraper::{Html, Selector};
use serde_json::{json, Value};
use std::{
    cmp::Reverse,
    time::{Duration, Instant},
};
use url::Url;

const RELEASE_TTL: Duration = Duration::from_secs(600);

fn valid_tag(tag: &str) -> bool {
    let lower = tag.to_ascii_lowercase();
    (1..=256).contains(&tag.encode_utf16().count())
        && !tag
            .chars()
            .any(|c| c <= ' ' || matches!(c, '\\' | '?' | '#'))
        && !["%2e", "%2f", "%5c"].iter().any(|s| lower.contains(*s))
        && tag.split('/').all(|part| !matches!(part, "" | "." | ".."))
}

fn valid_filename(name: &str) -> bool {
    !matches!(name, "" | "." | "..")
        && !name
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\'))
}

fn github_url(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("github.com")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
}

fn suffix<'a>(path: &'a str, prefix: &str) -> Option<&'a str> {
    if !path.get(..prefix.len())?.eq_ignore_ascii_case(prefix) {
        return None;
    }
    path.get(prefix.len()..)
}

fn decoded(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    if value.match_indices('%').any(|(i, _)| {
        !bytes.get(i + 1).is_some_and(u8::is_ascii_hexdigit)
            || !bytes.get(i + 2).is_some_and(u8::is_ascii_hexdigit)
    }) {
        return None;
    }
    percent_decode_str(value)
        .decode_utf8()
        .ok()
        .map(|s| s.into_owned())
}

// Only the repository name is case-insensitive. Preserve GitHub's original URL
// encoding and require the decoded tag and asset basename to match exactly.
fn release_link(raw: &str, name: &str, wanted: &str) -> Option<String> {
    if raw.contains('\\') || raw.chars().any(char::is_control) {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    let prefix = format!("/{name}/releases/");
    if !github_url(&url) || decoded(suffix(url.path(), &prefix)?)? != wanted {
        return None;
    }
    Some(url.to_string())
}

fn digest(value: &str) -> Option<String> {
    let lower = value.to_ascii_lowercase();
    let hex = lower.strip_prefix("sha256:")?;
    if hex.len() != 64 || !hex.bytes().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    Some(lower)
}

// The webview also checks compatibility before suggesting a package. This
// sort only puts Windows artifacts first and never removes non-Windows assets.
fn priority(repo: &str, file: &str) -> u8 {
    if !valid_package(repo, file) {
        return 0;
    }
    let name = file
        .to_ascii_lowercase()
        .replace("x86_64", "x64")
        .replace("x86-64", "x64")
        .replace("arm-64", "arm64")
        .replace("arm_64", "arm64");
    let tokens: Vec<_> = name.split(|c: char| !c.is_ascii_alphanumeric()).collect();
    let has = |names: &[&str]| names.iter().any(|n| tokens.contains(n));
    let cpu = if has(&["arm64", "arm64ec", "aarch64", "winarm64", "windowsarm64"]) {
        "aarch64"
    } else if has(&["amd64", "x64", "win64", "winx64", "windows64", "windowsx64"]) {
        "x86_64"
    } else if has(&["x86", "ia32", "win32", "i386", "i586", "i686", "windows32"]) {
        "x86"
    } else if has(&["allarch", "neutral", "anycpu", "universal", "multiarch"]) {
        "universal"
    } else {
        "unknown"
    };
    let base = match cpu {
        std::env::consts::ARCH => 8,
        "universal" => 6,
        "unknown" => 4,
        _ => 2,
    };
    let installer = matches!(
        tokens.last().copied(),
        Some("exe" | "msi" | "appx" | "msix" | "appxbundle" | "msixbundle")
    );
    let portable = has(&["portable", "standalone", "paf", "noinstall"])
        || file.contains("免安装")
        || file.contains("便携");
    base + u8::from(installer && !portable)
}

fn parse_api(data: &Value, repo: &str) -> ResultJson {
    if data.is_null() || non_public(data) || non_public(&data["repository"]) {
        return Ok(Value::Null);
    }
    let tag = text(&data["tag_name"]);
    if !valid_tag(tag) || data["draft"] == true || data["prerelease"] == true {
        return Err("GitHub 发布信息格式异常。".into());
    }
    let title = text(&data["name"]);
    let url = release_link(text(&data["html_url"]), repo, &format!("tag/{tag}"))
        .unwrap_or_else(|| format!("{GITHUB}/{repo}/releases/latest"));
    let files = data["assets"]
        .as_array()
        .ok_or("GitHub 发布信息格式异常。")?;
    let mut assets: Vec<Value> = files
        .iter()
        .filter_map(|raw| {
            let name = text(&raw["name"]);
            if !valid_filename(name) || !matches!(text(&raw["state"]), "" | "uploaded") {
                return None;
            }
            let link = release_link(
                text(&raw["browser_download_url"]),
                repo,
                &format!("download/{tag}/{name}"),
            )?;
            let mut asset =
                json!({"name":name, "url":link, "size":count(&raw["size"]).unwrap_or(0)});
            if let Some(hash) = digest(text(&raw["digest"])) {
                asset["digest"] = hash.into();
            }
            Some(asset)
        })
        .collect();
    assets.sort_by_cached_key(|item| Reverse(priority(repo, text(&item["name"]))));
    let title = if title.is_empty() { tag } else { title };
    Ok(
        json!({"tag":tag, "name":title, "url":url, "publishedAt":text(&data["published_at"]), "assets":assets}),
    )
}

fn release_redirect(repo: &str, location: &str) -> Result<(String, String, String), String> {
    if location.is_empty() || location.contains('\\') || location.chars().any(char::is_control) {
        return Err("发布地址不匹配。".into());
    }
    let url = Url::parse(GITHUB)
        .unwrap()
        .join(location)
        .map_err(|_| "发布地址不匹配。")?;
    if !github_url(&url) {
        return Err("发布地址不匹配。".into());
    }
    let encoded =
        suffix(url.path(), &format!("/{repo}/releases/tag/")).ok_or("发布地址不匹配。")?;
    let tag = decoded(encoded)
        .filter(|tag| valid_tag(tag))
        .ok_or("版本标签无效。")?;
    Ok((url.to_string(), encoded.to_string(), tag))
}

fn parse_assets(html: &str, repo: &str, encoded: &str, tag: &str) -> Items {
    let has_assets = html.contains("/releases/download/");
    if !has_assets && !html.contains("/archive/refs/tags/") {
        return Err("无法识别附件列表。".into());
    }
    let doc = Html::parse_fragment(html);
    let rows = Selector::parse("li").unwrap();
    let anchor = Selector::parse("a[href]").unwrap();
    let size = Regex::new(r"(?i)^\d+(?:\.\d+)? (?:KB|MB|GB|Bytes)$").unwrap();
    let prefix = format!("/{repo}/releases/download/");
    let version = format!("{encoded}/");
    let mut files = Vec::new();
    for row in doc.select(&rows) {
        let Some(link) = row
            .select(&anchor)
            .next()
            .and_then(|a| a.value().attr("href"))
        else {
            continue;
        };
        let Some(part) = suffix(link, &prefix).and_then(|s| s.strip_prefix(version.as_str()))
        else {
            continue;
        };
        let Some(name) = decoded(part).filter(|s| valid_filename(s)) else {
            continue;
        };
        let raw = format!("{GITHUB}{link}");
        let Some(url) = release_link(&raw, repo, &format!("download/{tag}/{name}")) else {
            continue;
        };
        if url != raw {
            continue;
        }
        // The UI size is rounded. Only the download response or the API
        // provides an exact byte count suitable for verification.
        let mut asset = json!({"name":name, "url":url, "size":0});
        for value in row.text().map(str::trim) {
            if let Some(hash) = digest(value) {
                asset["digest"] = hash.into();
            } else if size.is_match(value) {
                asset["approxSize"] = value.into();
            }
        }
        files.push(asset);
    }
    if files.is_empty() && has_assets {
        return Err("附件链接不匹配。".into());
    }
    Ok(files)
}

type Items = Result<Vec<Value>, String>;

fn checked_asset(release: &Value, repo: &str, tag: &str, file: &str) -> ResultJson {
    if release["tag"] != tag {
        return Err("版本不存在或已更新，请重新打开项目详情。".into());
    }
    let mut matches = release["assets"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|a| a["name"] == file);
    let asset = matches.next().ok_or("发布文件不存在，请刷新发布信息。")?;
    if matches.next().is_some() {
        return Err("发布文件名称重复，请刷新发布信息。".into());
    }
    let url = text(&asset["url"]);
    if release_link(url, repo, &format!("download/{tag}/{file}")).as_deref() != Some(url) {
        return Err("下载地址与 GitHub 发布信息不符。".into());
    }
    let hash = digest(text(&asset["digest"]));
    if asset.get("digest").is_some() && hash.is_none() {
        return Err("发布文件的 SHA-256 格式无效。".into());
    }
    if count(&asset["size"]).is_none() || (asset["size"] == 0 && hash.is_none()) {
        return Err("发布文件缺少可核对的大小或摘要，请打开发布页。".into());
    }
    Ok(asset.clone())
}

impl Catalog {
    async fn api_release(&self, name: &str) -> ResultJson {
        // GitHub's release payload does not normally include repository
        // visibility. With credentials, explicitly require a public repository.
        if self.net.config()["login"].is_string() {
            let repo = self.api(&format!("{API}/repos/{name}"), true).await?;
            if non_public(&repo)
                || repo["private"] != false
                || !text(&repo["full_name"]).eq_ignore_ascii_case(name)
            {
                return Ok(Value::Null);
            }
        }
        let data = self
            .api(&format!("{API}/repos/{name}/releases/latest"), true)
            .await?;
        parse_api(&data, name)
    }

    async fn public_release(&self, name: &str) -> ResultJson {
        let root = format!("{GITHUB}/{name}/releases/");
        let response = self.net.get(&format!("{root}latest")).await?;
        if !response.status().is_redirection() {
            return Err(http_error(&response));
        }
        let location = response
            .headers()
            .get("location")
            .and_then(|h| h.to_str().ok())
            .ok_or("没有公开的版本标签。")?;
        let (url, encoded, tag) = release_redirect(name, location)?;
        drop(response);
        let files = self
            .net
            .get(&format!("{root}expanded_assets/{encoded}"))
            .await?;
        if !files.status().is_success() {
            return Err(http_error(&files));
        }
        if !files
            .headers()
            .get("content-type")
            .and_then(|s| s.to_str().ok())
            .is_some_and(|s| s.to_ascii_lowercase().contains("text/html"))
        {
            return Err("公开附件列表不可用。".into());
        }
        let body = read_body(files).await?;
        let assets = parse_assets(&body, name, &encoded, &tag)?;
        Ok(json!({"tag":tag, "name":tag, "url":url, "publishedAt":"", "assets":assets}))
    }

    pub async fn release(&self, name: &str) -> ResultJson {
        if !valid_repo(name) {
            return Err("无效的 GitHub 仓库名称。".into());
        }
        let id = name.to_ascii_lowercase();
        self.pending
            .run(format!("release:{id}"), async {
                let result = match self.api_release(name).await {
                    Ok(value) => value,
                    Err(api_error) => self.public_release(name).await.map_err(|_| api_error)?,
                };
                let mut cache = self.recent.lock().unwrap();
                cache.retain(|(repo, at, _)| repo != &id && at.elapsed() < RELEASE_TTL);
                if !result.is_null() {
                    cache.push_back((id, Instant::now(), result.clone()));
                    if cache.len() > 100 {
                        cache.pop_front();
                    }
                }
                Ok(result)
            })
            .await
    }

    pub async fn asset(&self, name: &str, tag: &str, file: &str) -> ResultJson {
        if !valid_repo(name)
            || !valid_tag(tag)
            || !valid_filename(file)
            || !valid_package(name, file)
        {
            return Err("无效的仓库、版本或 Windows 文件名。".into());
        }
        let cached = {
            let cache = self.recent.lock().unwrap();
            cache
                .iter()
                .find(|(id, at, r)| {
                    id.eq_ignore_ascii_case(name) && at.elapsed() < RELEASE_TTL && r["tag"] == tag
                })
                .map(|(_, _, release)| release.clone())
        };
        let release = match cached {
            Some(data) => data,
            None => self.release(name).await?,
        };
        checked_asset(&release, name, tag, file)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn release_api_filters_unsafe_links_and_orders_packages() {
        let file =
            |name: &str, link: &str| json!({"name":name,"browser_download_url":link,"size":99});
        let data = json!({"tag_name":"v1+1","html_url":"https://example.com/not-github","assets":[
            file("demo-darwin.zip","https://github.com/Demo/App/releases/download/v1%2B1/demo-darwin.zip"),
            file("demo win.zip","https://github.com/Demo/App/releases/download/v1%2B1/demo%20win.zip"),
            file("other.exe","https://github.com/other/app/releases/download/v1%2B1/other.exe"),
            file("wrong.exe","https://github.com/demo/app/releases/download/v2/wrong.exe"),
            file("bad.exe","https://user@github.com/demo/app/releases/download/v1%2B1/bad.exe"),
            {"name":"unfinished.exe","state":"starter","browser_download_url":"https://github.com/demo/app/releases/download/v1%2B1/unfinished.exe"}
        ]});
        let release = parse_api(&data, "demo/app").unwrap();
        assert_eq!(release["assets"].as_array().unwrap().len(), 2);
        assert_eq!(release["assets"][0]["name"], "demo win.zip");
        assert_eq!(
            release["url"],
            "https://github.com/demo/app/releases/latest"
        );
        assert!(parse_api(&Value::Null, "demo/app").unwrap().is_null());
        assert!(
            parse_api(&json!({"repository":{"private":true}}), "demo/app")
                .unwrap()
                .is_null()
        );
        assert!(checked_asset(&release, "demo/app", "v1+1", "demo win.zip").is_ok());
        assert!(checked_asset(&release, "demo/app", "v2", "demo win.zip").is_err());
    }

    #[test]
    fn fallback_digests_and_rechecked_asset_identity() {
        for dest in [
            "https://github.com.evil.org/a/b/releases/tag/v1",
            "/a/c/releases/tag/v1",
            "/a/b/releases/tag/%2f",
            "/a/b/releases/tag/v1?x=1",
        ] {
            assert!(release_redirect("a/b", dest).is_err());
        }
        let (_, encoded, tag) = release_redirect("a/b", "/A/B/releases/tag/v1%2B2").unwrap();
        let hash = format!("sha256:{}", "a".repeat(64));
        let html = format!(
            r#"<ul><li><a href="/a/b/releases/download/v1%2B2/App%20win.zip"></a>
            <span>1.2 MB</span><code>{hash}</code></li><li>
            <a href="/a/b/releases/download/v1%2B2/..%2Foutside"></a></li></ul>"#
        );
        let files = parse_assets(&html, "a/b", &encoded, &tag).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0]["approxSize"], "1.2 MB");
        assert_eq!(files[0]["size"], 0);
        assert_eq!(files[0]["digest"], hash);
        let mut result = json!({"tag":"v1+2","assets":files});
        assert!(checked_asset(&result, "a/b", "v1+2", "App win.zip").is_ok());
        result["assets"][0]
            .as_object_mut()
            .unwrap()
            .remove("digest");
        assert!(checked_asset(&result, "a/b", "v1+2", "App win.zip").is_err());
        result["assets"] = json!([files[0], files[0]]);
        assert!(checked_asset(&result, "a/b", "v1+2", "App win.zip").is_err());
    }
}
