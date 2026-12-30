use crate::catalog::{valid_repo, Catalog};
use chrono::{DateTime, SecondsFormat, Utc};
use futures_util::future::join_all;
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock};
use tokio::sync::{Mutex, OnceCell, Semaphore};
use unicode_normalization::UnicodeNormalization;

const SELF: &str = "lsying-love/StarArc";

fn version_text(s: &str) -> &str {
    if s.encode_utf16().count() > 100 || s.bytes().any(|b| b.is_ascii_control()) {
        ""
    } else {
        s.trim()
    }
}

fn parse_version(text: &str) -> Option<([u32; 4], bool)> {
    static PATTERN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"(?i)^(?:版本\s*|version\s*)?v?([0-9]{1,9}(?:\.[0-9]{1,9}){1,3})(-(?:alpha|beta|rc|preview)(?:\.?[0-9]+)?)?(?:\+[a-z0-9_-]+(?:\.[a-z0-9_-]+)*)?$"
    ).unwrap()
    });
    let normalized: String = version_text(text).nfkc().collect();
    let caps = PATTERN.captures(&normalized)?;
    let mut numbers = [0; 4];
    for (index, component) in caps[1].split('.').enumerate() {
        numbers[index] = component.parse().ok()?;
    }
    Some((numbers, caps.get(2).is_some()))
}

fn compare(local: &str, latest: &str) -> &'static str {
    use std::cmp::Ordering;
    let (Some((a, preview)), Some((b, false))) = (parse_version(local), parse_version(latest))
    else {
        return "unknown";
    };
    // Don't infer an upgrade across calendar and semantic numbering.
    if (a[0] >= 1900) != (b[0] >= 1900) {
        return "unknown";
    }
    match a.cmp(&b) {
        Ordering::Less => "available",
        Ordering::Greater => "ahead",
        Ordering::Equal if preview => "available",
        Ordering::Equal => "current",
    }
}

fn aliases(id: &str) -> &'static [&'static str] {
    match id {
        "microsoft/powertoys" => &["PowerToys", "Microsoft PowerToys"],
        "microsoft/vscode" => &["Microsoft Visual Studio Code"],
        "komi-store/komi-store" => &["Komi Store", "GitHub Store"],
        "onlyoffice/desktopeditors" => &["ONLYOFFICE Desktop Editors", "ONLYOFFICE DesktopEditors"],
        "obsproject/obs-studio" => &["OBS Studio"],
        "gitextensions/gitextensions" => &["Git Extensions", "GitExtensions"],
        "flow-launcher/flow.launcher" => &["Flow Launcher", "Flow.Launcher"],
        "cherryhq/cherry-studio" => &["Cherry Studio", "CherryStudio"],
        "librehardwaremonitor/librehardwaremonitor" => {
            &["Libre Hardware Monitor", "LibreHardwareMonitor"]
        }
        _ => &[],
    }
}

struct Rule {
    name: String,
    pattern: Regex,
}

fn rules(apps: &Value) -> Vec<Rule> {
    let arch = r"(?:x(?:64|86)|arm64|(?:32|64)[- ]?(?:bit|位)(?: (?:x64|x86|arm64))?)";
    let suffix = format!(
        r"(?:\s+(?:\((?:Preview|User|Current User|Machine|用户|当前用户|{arch})\)|{arch})){{0,3}}"
    );
    let release = r"(?:\s+(?:(?:version|版本)\s*)?v?([0-9]+(?:\.[0-9]+){1,3}))?";
    apps.as_array()
        .into_iter()
        .flatten()
        .filter_map(|app| {
            let name = app["fullName"].as_str()?;
            if !valid_repo(name) || name.eq_ignore_ascii_case(SELF) {
                return None;
            }
            let mut names = app["name"]
                .as_str()
                .into_iter()
                .chain(aliases(&name.to_ascii_lowercase()).iter().copied())
                .map(version_text)
                .filter(|s| !s.is_empty())
                .map(regex::escape)
                .collect::<Vec<_>>();
            names.sort();
            names.dedup();
            if names.is_empty() {
                return None;
            }
            let literal = names.join("|");
            let pattern =
                Regex::new(&format!("(?i)^(?:{literal}){suffix}{release}{suffix}$")).ok()?;
            Some(Rule {
                name: name.to_owned(),
                pattern,
            })
        })
        .collect()
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    full_name: String,
    version: String,
    source: &'static str,
}

impl Entry {
    fn new(name: &str, version: &str, source: &'static str) -> Self {
        Self {
            full_name: name.to_owned(),
            version: version.to_owned(),
            source,
        }
    }
}

fn find(items: &[Entry], name: &str) -> Option<usize> {
    items
        .iter()
        .position(|item| item.full_name.eq_ignore_ascii_case(name))
}

fn upsert(items: &mut Vec<Entry>, item: Entry) {
    if let Some(i) = find(items, &item.full_name) {
        let previous = &items[i].version;
        if item.source != "detected"
            || parse_version(previous).is_none()
            || compare(previous, &item.version) == "available"
        {
            items[i] = item;
        }
    } else {
        items.push(item);
    }
}

// Only the stable Windows Terminal family is eligible. Its full package name
// is <name>_<version>_<architecture>_<resource ID>_<publisher ID>.
fn terminal_version(full_name: &str) -> Option<&str> {
    let mut parts = full_name.split('_');
    let (name, version, arch, resource, publisher) = (
        parts.next()?,
        parts.next()?,
        parts.next()?,
        parts.next()?,
        parts.next()?,
    );
    if !name.eq_ignore_ascii_case("Microsoft.WindowsTerminal")
        || !publisher.eq_ignore_ascii_case("8wekyb3d8bbwe")
        || arch.is_empty()
        || !resource.is_empty()
        || parts.next().is_some()
        || parse_version(version).is_none()
    {
        return None;
    }
    Some(version)
}

#[cfg(windows)]
fn terminal_versions() -> Vec<String> {
    use std::ptr::null_mut;
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::Storage::Packaging::Appx::GetPackagesByPackageFamily;

    let family = windows_sys::core::w!("Microsoft.WindowsTerminal_8wekyb3d8bbwe");
    let mut names = [null_mut(); 32];
    let mut buffer = [0u16; 8192];
    let mut count = names.len() as u32;
    let mut length = buffer.len() as u32;
    // SAFETY: family is NUL-terminated. Both output arrays supply exactly
    // their allocated capacities. Read only the safe slice of UTF-16 data.
    let status = unsafe {
        GetPackagesByPackageFamily(
            family,
            &mut count,
            names.as_mut_ptr(),
            &mut length,
            buffer.as_mut_ptr(),
        )
    };
    if status != ERROR_SUCCESS {
        return Vec::new();
    }
    buffer
        .split(|c| *c == 0)
        .filter(|s| !s.is_empty())
        .filter_map(|s| String::from_utf16(s).ok())
        .filter_map(|name| terminal_version(&name).map(str::to_owned))
        .collect()
}

#[cfg(windows)]
fn detect(rules: &[Rule]) -> Option<Vec<Entry>> {
    use winreg::{enums::*, RegKey};
    const UNINSTALL: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall";
    let mut items = Vec::new();
    let mut readable = false;
    for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        let root = RegKey::predef(hive);
        for view in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
            let Ok(folder) = root.open_subkey_with_flags(UNINSTALL, KEY_READ | view) else {
                continue;
            };
            readable = true;
            for id in folder.enum_keys().flatten() {
                let Ok(key) = folder.open_subkey_with_flags(id, KEY_READ | view) else {
                    continue;
                };
                let Ok(display) = key.get_value::<String, _>("DisplayName") else {
                    continue;
                };
                let name = display.trim();
                if name.is_empty() || name.encode_utf16().count() > 200 {
                    continue;
                }
                // Only store products can match. Never read paths or uninstall commands.
                for rule in rules {
                    let Some(caps) = rule.pattern.captures(name) else {
                        continue;
                    };
                    if key.get_value::<u32, _>("SystemComponent").ok() == Some(1)
                        || key
                            .get_value::<String, _>("SystemComponent")
                            .ok()
                            .as_deref()
                            == Some("1")
                    {
                        break;
                    }
                    let display_version: String =
                        key.get_value("DisplayVersion").unwrap_or_default();
                    let version = if display_version.trim().is_empty() {
                        caps.get(1).map_or("", |m| m.as_str())
                    } else {
                        display_version.trim()
                    };
                    let version = version_text(version);
                    if !version.is_empty() {
                        upsert(&mut items, Entry::new(&rule.name, version, "detected"));
                    }
                    break;
                }
            }
        }
    }
    if let Some(rule) = rules
        .iter()
        .find(|r| r.name.eq_ignore_ascii_case("microsoft/terminal"))
    {
        for version in terminal_versions() {
            upsert(&mut items, Entry::new(&rule.name, &version, "detected"));
        }
    }
    (readable || !items.is_empty()).then_some(items)
}

#[cfg(not(windows))]
fn detect(_: &[Rule]) -> Option<Vec<Entry>> {
    Some(Vec::new())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Check {
    full_name: String,
    checked_at: String,
    latest: String,
    error: String,
}

#[derive(Default)]
struct State {
    manual: Vec<Entry>,
    detected: Vec<Entry>,
    checks: HashMap<String, Check>,
}

fn string<'a>(obj: &'a Value, key: &str) -> &'a str {
    obj[key].as_str().unwrap_or("")
}

impl State {
    fn load(data: &Value) -> Self {
        let mut state = Self::default();
        for row in data["manual"].as_array().into_iter().flatten() {
            let name = string(row, "fullName");
            let version = version_text(string(row, "version"));
            if valid_repo(name) && !name.eq_ignore_ascii_case(SELF) && !version.is_empty() {
                upsert(&mut state.manual, Entry::new(name, version, "manual"));
            }
        }
        for row in data["checks"].as_array().into_iter().flatten() {
            let name = string(row, "fullName");
            let checked = string(row, "checkedAt");
            if valid_repo(name) && DateTime::parse_from_rfc3339(checked).is_ok() {
                state.checks.insert(
                    name.to_ascii_lowercase(),
                    Check {
                        full_name: name.to_owned(),
                        checked_at: checked.to_owned(),
                        latest: version_text(string(row, "latest")).to_owned(),
                        error: version_text(string(row, "error")).to_owned(),
                    },
                );
            }
        }
        state
    }

    fn snapshot(&self) -> Value {
        json!({"manual": self.manual, "checks": self.checks.values().collect::<Vec<_>>()})
    }

    fn rows(&self, version: &str) -> Value {
        let mut all = vec![Entry::new(SELF, version, "self")];
        all.extend_from_slice(&self.detected);
        for manual in &self.manual {
            upsert(&mut all, manual.clone());
        }
        Value::Array(
            all.into_iter()
                .map(|item| {
                    let mut row = json!(item);
                    row["status"] = json!("unknown");
                    if let Some(check) = self.checks.get(&item.full_name.to_ascii_lowercase()) {
                        row["checkedAt"] = json!(check.checked_at);
                        if !check.latest.is_empty() {
                            row["latest"] = json!(check.latest);
                        }
                        if check.error.is_empty() {
                            row["status"] = json!(compare(&item.version, &check.latest));
                        } else {
                            row["status"] = json!("error");
                            row["error"] = json!(check.error);
                        }
                    }
                    row
                })
                .collect(),
        )
    }

    fn record(&mut self, name: &str, result: Result<Value, String>) {
        if !name.eq_ignore_ascii_case(SELF)
            && find(&self.manual, name).is_none()
            && find(&self.detected, name).is_none()
        {
            return; // The user removed this item during the network request.
        }
        let id = name.to_ascii_lowercase();
        let (latest, error) = match &result {
            Ok(release) if release["prerelease"] != true && release["draft"] != true => {
                (version_text(string(release, "tag")), "")
            }
            Ok(_) => ("", ""),
            Err(_) => (
                self.checks.get(&id).map_or("", |old| old.latest.as_str()),
                "无法获取最新版本，请稍后重试。",
            ),
        };
        let check = Check {
            full_name: name.to_owned(),
            checked_at: Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
            latest: latest.to_owned(),
            error: error.to_owned(),
        };
        self.checks.insert(id, check);
    }
}

pub struct Updates {
    file: PathBuf,
    version: String,
    rules: Arc<Vec<Rule>>,
    catalog: Arc<Catalog>,
    state: Mutex<State>,
    scanning: Mutex<()>,
    tasks: Mutex<HashMap<String, Arc<OnceCell<()>>>>,
    permits: Semaphore,
}

impl Updates {
    pub fn new(root: PathBuf, apps: Value, version: &str, catalog: Arc<Catalog>) -> Self {
        let file = root.join("updates.json");
        let state = fs::read(&file)
            .ok()
            .and_then(|raw| serde_json::from_slice(&raw).ok())
            .map(|data| State::load(&data))
            .unwrap_or_default();
        Self {
            file,
            version: version.to_owned(),
            rules: Arc::new(rules(&apps)),
            catalog,
            state: Mutex::new(state),
            scanning: Mutex::new(()),
            tasks: Mutex::new(HashMap::new()),
            permits: Semaphore::new(3),
        }
    }

    // Keep the state lock until rename completes, so concurrent edits can't
    // overwrite a newer snapshot with a stale one.
    async fn persist(&self, state: &State) -> Result<(), String> {
        use tokio::fs;
        let error = "无法保存本机版本记录。";
        let tmp = self.file.with_extension("json.tmp");
        let data = serde_json::to_vec(&state.snapshot()).map_err(|_| error)?;
        fs::create_dir_all(self.file.parent().unwrap())
            .await
            .map_err(|_| error)?;
        fs::write(&tmp, data).await.map_err(|_| error)?;
        fs::rename(&tmp, &self.file)
            .await
            .map_err(|_| error.to_string())
    }

    pub async fn list(&self) -> Result<Value, String> {
        if let Ok(_scan) = self.scanning.try_lock() {
            let rules = self.rules.clone();
            if let Ok(Some(detected)) = tokio::task::spawn_blocking(move || detect(&rules)).await {
                self.state.lock().await.detected = detected;
            }
        } else {
            // Another caller is already refreshing the same registry snapshot.
            drop(self.scanning.lock().await);
        }
        Ok(self.state.lock().await.rows(&self.version))
    }

    async fn query(&self, name: &str) {
        let id = name.to_ascii_lowercase();
        let task = self
            .tasks
            .lock()
            .await
            .entry(id.clone())
            .or_default()
            .clone();
        task.get_or_init(|| async {
            let _permit = self
                .permits
                .acquire()
                .await
                .expect("update semaphore is never closed");
            let release = self.catalog.release(name).await;
            self.state.lock().await.record(name, release);
        })
        .await;
        let mut tasks = self.tasks.lock().await;
        if tasks
            .get(&id)
            .is_some_and(|pending| Arc::ptr_eq(pending, &task))
        {
            tasks.remove(&id);
        }
    }

    pub async fn check(&self, name: Option<String>) -> Result<Value, String> {
        if name.as_deref().is_some_and(|name| !valid_repo(name)) {
            return Err("无效的 GitHub 仓库名称。".into());
        }
        let all = self.list().await?;
        let chosen = all
            .as_array()
            .into_iter()
            .flatten()
            .map(|row| string(row, "fullName"))
            .filter(|repo| name.as_deref().is_none_or(|s| repo.eq_ignore_ascii_case(s)))
            .collect::<Vec<_>>();
        if chosen.is_empty() {
            return Err("该项目没有本机版本记录。".into());
        }
        join_all(chosen.into_iter().map(|name| self.query(name))).await;
        let state = self.state.lock().await;
        self.persist(&state).await?;
        Ok(state.rows(&self.version))
    }

    pub async fn track(&self, name: &str, local: &str) -> Result<Value, String> {
        if !valid_repo(name) || name.eq_ignore_ascii_case(SELF) {
            return Err("无法为该项目手动记录版本。".into());
        }
        let version = version_text(local);
        if version.is_empty() {
            return Err("请输入有效的本机版本号。".into());
        }
        let mut state = self.state.lock().await;
        let saved = state.manual.clone();
        upsert(&mut state.manual, Entry::new(name, version, "manual"));
        if let Err(error) = self.persist(&state).await {
            state.manual = saved;
            return Err(error);
        }
        drop(state);
        self.list().await
    }

    pub async fn untrack(&self, name: &str) -> Result<Value, String> {
        let mut state = self.state.lock().await;
        let i = find(&state.manual, name)
            .filter(|_| valid_repo(name))
            .ok_or("仅可移除手动记录的版本。")?;
        let item = state.manual.remove(i);
        let id = name.to_ascii_lowercase();
        let deleted = if find(&state.detected, name).is_none() {
            state.checks.remove(&id)
        } else {
            None
        };
        if let Err(error) = self.persist(&state).await {
            state.manual.insert(i, item);
            if let Some(check) = deleted {
                state.checks.insert(id, check);
            }
            return Err(error);
        }
        drop(state);
        self.list().await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_accept_windows_revisions_but_reject_ambiguous_tags() {
        for (a, b, status) in [
            ("1.9.10", "v1.10.0", "available"),
            ("v1.10", "1.9.99", "ahead"),
            ("版本 Ｖ１．２．３", "v1.2.3+win.64", "current"),
            ("25.01", "25.02.0.0", "available"),
            ("1.0.0.2", "v1.0.0.1", "ahead"),
            ("1.2.3.0", "v1.2.3", "current"),
            ("1.2.3-rc.3", "v1.2.3", "available"),
            ("1.0.0", "v2.0.0-beta.2", "unknown"),
            ("1.0.0", "nightly-2027.03", "unknown"),
            ("2026.04.01", "v3.0.0", "unknown"),
            ("build 42 rev 1.3", "v2.0", "unknown"),
            ("", "v1.0", "unknown"),
        ] {
            assert_eq!(compare(a, b), status, "{a} vs {b}");
        }
        assert_eq!(version_text("1.0\n2.0"), "");
        assert_eq!(version_text(&"🚀".repeat(51)), "");
    }

    #[test]
    fn appx_accepts_only_the_stable_terminal_main_package() {
        assert_eq!(
            terminal_version("Microsoft.WindowsTerminal_1.22.111.0_x64__8wekyb3d8bbwe"),
            Some("1.22.111.0")
        );
        for invalid in [
            "Microsoft.WindowsTerminalPreview_1.0.0.0_x64__8wekyb3d8bbwe",
            "Microsoft.WindowsTerminal_1.0.0.0_neutral_zh-CN_8wekyb3d8bbwe",
            "Microsoft.WindowsTerminal_1.0.0.0_x64__unrelated",
            "Microsoft.WindowsTerminal_1.0.0.0_neutral_~_8wekyb3d8bbwe",
        ] {
            assert_eq!(terminal_version(invalid), None);
        }
    }

    #[test]
    fn registry_matching_is_literal_and_anchored() {
        for (repo, name, valid, invalid) in [
            (
                "sample/Editor",
                "示例编辑器",
                "示例编辑器 版本 1.2.3 (64 位)",
                "示例编辑器 插件",
            ),
            (
                "microsoft/PowerToys",
                "PowerToys",
                "Microsoft PowerToys (Preview) x64 (User)",
                "PowerToys Run",
            ),
            ("ip7z/7zip", "7-Zip", "7-Zip 25.01 (x64)", "7-Zip Extra"),
            (
                "notepad-plus-plus/notepad-plus-plus",
                "Notepad++",
                "Notepad++ (64-bit x64)",
                "Notepad",
            ),
            (
                "flow-launcher/flow.launcher",
                "Flow Launcher",
                "Flow.Launcher",
                "FlowxLauncher",
            ),
            ("vendor/test", "X [.*] (v2)", "X [.*] (v2)", "X evil (v2)"),
        ] {
            let products = rules(&json!([{"fullName":repo,"name":name}]));
            let pattern = &products[0].pattern;
            assert!(pattern.is_match(valid), "{valid}");
            assert!(!pattern.is_match(invalid));
            assert!(!pattern.is_match(&format!("Other {valid}")));
        }
    }

    #[test]
    fn manual_overrides_detected_without_persisting_the_registry() {
        let mut state = State::load(&json!({"manual":[
            {"fullName":SELF,"version":"0.1"},
            {"fullName":"../bad","version":"0.1"},
            {"fullName":"a/tool","version":"1.8"}
        ]}));
        for v in ["2.1", "1.9", "2.2"] {
            upsert(&mut state.detected, Entry::new("A/Tool", v, "detected"));
        }
        assert_eq!(state.rows("1.2")[1]["source"], "manual");
        assert_eq!(state.snapshot()["manual"].as_array().unwrap().len(), 1);
        state.manual.clear();
        assert_eq!(state.rows("1.2")[1]["version"], "2.2");
        assert_eq!(state.snapshot(), json!({"manual":[],"checks":[]}));
    }

    #[test]
    fn errors_keep_previous_tag_and_removed_items_stay_removed() {
        let mut state = State::default();
        state.record(SELF, Ok(json!({"tag":"v1.2.0"})));
        assert_eq!(state.rows("1.1")[0]["status"], "available");
        let mut state = State::load(&state.snapshot());
        assert_eq!(state.rows("1.2")[0]["status"], "current");
        state.record(SELF, Err("offline".into()));
        let rows = state.rows("1.2");
        assert_eq!(rows[0]["status"], "error");
        assert_eq!(rows[0]["latest"], "v1.2.0");
        state.record("a/forgotten", Ok(json!({"tag":"v2.0"})));
        assert_eq!(state.checks.len(), 1);
        state.record(SELF, Ok(json!({"tag":"v5.0","draft":true})));
        assert_eq!(state.rows("1.2")[0]["status"], "unknown");
        state.record(SELF, Ok(Value::Null));
        assert_eq!(state.rows("1.2")[0]["status"], "unknown");
    }
}
