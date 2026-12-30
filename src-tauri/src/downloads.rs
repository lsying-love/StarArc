mod checks;
#[cfg(test)]
mod tests;
mod transfer;

use crate::{
    catalog::{valid_repo, Catalog},
    network::Network,
};
pub(crate) use checks::valid_package;
use checks::{valid_tag, Asset};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::Emitter;
use tokio::sync::{watch, Mutex};
use uuid::Uuid;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Task {
    id: String,
    full_name: String,
    name: String,
    tag: String,
    status: String,
    total: u64,
    received: u64,
    created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    saved_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    verified: Option<bool>,
}

fn numbered_name(name: &str, index: u32) -> String {
    if index == 0 {
        return name.to_owned();
    }
    let dot = name.rfind('.').unwrap_or(name.len());
    let split = if name[..dot].to_ascii_lowercase().ends_with(".tar") {
        dot - 4
    } else {
        dot
    };
    format!("{} ({index}){}", &name[..split], &name[split..])
}

fn valid_saved(name: &str, saved: &str) -> bool {
    if name == saved {
        return true;
    }
    let Some((_, suffix)) = saved.rsplit_once(" (") else {
        return false;
    };
    let Some((index, _)) = suffix.split_once(')') else {
        return false;
    };
    index
        .parse::<u32>()
        .is_ok_and(|n| n < 10000 && numbered_name(name, n) == saved)
}

fn restore(path: &Path) -> Vec<Task> {
    let rows: Vec<Value> = fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    rows.into_iter()
        .take(200)
        .filter_map(|row| {
            let mut t: Task = serde_json::from_value(row).ok()?;
            Uuid::parse_str(&t.id).ok()?;
            chrono::DateTime::parse_from_rfc3339(&t.created_at).ok()?;
            if !valid_repo(&t.full_name)
                || !valid_tag(&t.tag)
                || !valid_package(&t.full_name, &t.name)
            {
                return None;
            }
            t.error = None;
            if t.status == "completed" {
                if t.total == 0
                    || t.received != t.total
                    || !valid_saved(&t.name, t.saved_name.as_deref()?)
                {
                    return None;
                }
            } else {
                t.saved_name = None;
                t.verified = None;
                if t.status != "cancelled" {
                    t.error = Some(
                        if t.status == "failed" {
                            "上次下载失败，请重试。"
                        } else {
                            "上次下载中断，请重试。"
                        }
                        .into(),
                    );
                    t.status = "failed".into();
                }
            }
            Some(t)
        })
        .collect()
}

fn save(path: &Path, tasks: &[Task]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("{}.tmp", Uuid::new_v4()));
    let mut out = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&tmp)?;
    let result = serde_json::to_writer(&mut out, &tasks[..tasks.len().min(200)])
        .map_err(io::Error::other)
        .and_then(|_| out.flush());
    drop(out);
    let result = result.and_then(|_| fs::rename(&tmp, path));
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

fn plain_type(path: &Path, directory: bool) -> io::Result<fs::Metadata> {
    let meta = fs::symlink_metadata(path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(io::Error::from(io::ErrorKind::InvalidInput)); // Reparse point
        }
    }
    if (directory && meta.is_dir()) || (!directory && meta.is_file()) {
        Ok(meta)
    } else {
        Err(io::Error::from(io::ErrorKind::InvalidInput))
    }
}

struct Partial(PathBuf);
impl Drop for Partial {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

#[cfg(windows)]
fn move_exclusive(src: &Path, dest: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MoveFileW(existing: *const u16, target: *const u16) -> i32;
    }
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<u16>>()
    };
    let from = wide(src);
    let to = wide(dest);
    // SAFETY: both paths are NUL-terminated and live through this synchronous
    // Win32 call. MoveFileW refuses existing destinations, unlike fs::rename.
    if unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } != 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(not(windows))]
fn move_exclusive(src: &Path, dest: &Path) -> io::Result<()> {
    fs::hard_link(src, dest)
}

fn publish(folder: &Path, partial: &Partial, name: &str) -> Result<String, String> {
    let error = "无法保存文件，请检查下载目录权限和文件系统。";
    plain_type(folder, true).map_err(|_| error)?;
    plain_type(&partial.0, false).map_err(|_| error)?;
    #[cfg(windows)]
    {
        let mut zone = partial.0.as_os_str().to_owned();
        zone.push(":Zone.Identifier");
        fs::write(PathBuf::from(zone), b"[ZoneTransfer]\r\nZoneId=3\r\n").map_err(|_| error)?;
    }
    for n in 0..10000 {
        let saved = numbered_name(name, n);
        match move_exclusive(&partial.0, &folder.join(&saved)) {
            Ok(()) => return Ok(saved),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err(error.into()),
        }
    }
    Err("同名文件过多，请整理下载目录。".into())
}

struct State {
    tasks: Vec<Task>,
    active: HashMap<String, watch::Sender<bool>>,
    closing: bool,
}

pub struct Downloads {
    history: PathBuf,
    folder: PathBuf,
    catalog: Arc<Catalog>,
    net: Arc<Network>,
    app: tauri::AppHandle,
    state: Mutex<State>,
}

impl Downloads {
    pub fn new(
        root: PathBuf,
        folder: PathBuf,
        catalog: Arc<Catalog>,
        net: Arc<Network>,
        app: tauri::AppHandle,
    ) -> Self {
        let history = root.join("downloads.json");
        let state = State {
            tasks: restore(&history),
            active: HashMap::new(),
            closing: false,
        };
        Self {
            history,
            folder,
            catalog,
            net,
            app,
            state: Mutex::new(state),
        }
    }

    fn broadcast(&self, task: &Task) {
        let _ = self.app.emit("download-progress", json!(task));
    }

    pub async fn list(&self) -> Result<Value, String> {
        let state = self.state.lock().await;
        Ok(json!(&state.tasks))
    }

    pub async fn start(
        self: &Arc<Self>,
        name: &str,
        tag: &str,
        file: &str,
    ) -> Result<Value, String> {
        if !valid_repo(name) || !valid_tag(tag) || !valid_package(name, file) {
            return Err("无效的仓库、版本或 Windows 文件名。".into());
        }
        let mut state = self.state.lock().await;
        if state.closing {
            return Err("应用正在退出。".into());
        }
        if let Some(task) = state.tasks.iter().find(|t| {
            t.status == "downloading"
                && t.full_name.eq_ignore_ascii_case(name)
                && t.tag == tag
                && t.name == file
        }) {
            return Ok(json!(task));
        }
        let task = Task {
            id: Uuid::new_v4().to_string(),
            full_name: name.into(),
            name: file.into(),
            tag: tag.into(),
            status: "downloading".into(),
            total: 0,
            received: 0,
            created_at: chrono::Utc::now().to_rfc3339(),
            error: None,
            saved_name: None,
            verified: None,
        };
        let (tx, rx) = watch::channel(false);
        state.active.insert(task.id.clone(), tx);
        state.tasks.insert(0, task.clone());
        let _ = save(&self.history, &state.tasks);
        let result = json!(&task);
        self.broadcast(&task);
        let manager = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            manager.run(task, rx).await;
        });
        Ok(result)
    }

    async fn progress(&self, id: &str, received: u64, total: u64) {
        let mut state = self.state.lock().await;
        if let Some(t) = state
            .tasks
            .iter_mut()
            .find(|t| t.id == id && t.status == "downloading")
        {
            t.received = received;
            t.total = total;
            self.broadcast(t);
        }
    }

    async fn prepare(
        &self,
        task: &Task,
        cancel: &mut watch::Receiver<bool>,
    ) -> Result<(Partial, bool), String> {
        let info = tokio::select! {
            biased;
            _ = cancel.changed() => return Err("已取消".into()),
            result = self.catalog.asset(&task.full_name, &task.tag, &task.name) => result?,
        };
        let asset = Asset::from_release(&task.full_name, &task.tag, &task.name, &info)?;
        let error = "下载目录不可用，请检查文件夹和写入权限。";
        if !self.folder.is_absolute() {
            return Err(error.into());
        }
        fs::create_dir_all(&self.folder).map_err(|_| error)?;
        plain_type(&self.folder, true).map_err(|_| error)?;
        let path = self.folder.join(format!(".stararc-{}.part", task.id));
        let mut options = fs::OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(0);
        }
        let fd = options.open(&path).map_err(|_| error)?;
        let partial = Partial(path);
        let mut file = tokio::fs::File::from_std(fd);
        let result = tokio::select! {
            biased;
            _ = cancel.changed() => Err("已取消".to_owned()),
            result = self.transfer(&task.id, &asset, &mut file) => result,
        };
        // Wait for any pending blocking write before removing or publishing.
        drop(file.into_std().await);
        result?;
        Ok((partial, asset.digest.is_some()))
    }

    async fn run(&self, task: Task, mut cancel: watch::Receiver<bool>) {
        let outcome = self.prepare(&task, &mut cancel).await;
        let mut state = self.state.lock().await;
        state.active.remove(&task.id);
        if let Some(t) = state.tasks.iter_mut().find(|t| t.id == task.id) {
            if t.status == "downloading" {
                let result = outcome.and_then(|(part, verified)| {
                    publish(&self.folder, &part, &t.name).map(|saved| (saved, verified))
                });
                match result {
                    Ok((saved, verified)) => {
                        t.status = "completed".into();
                        t.saved_name = Some(saved);
                        t.verified = Some(verified);
                    }
                    Err(error) => {
                        t.status = "failed".into();
                        t.error = Some(error);
                    }
                }
                self.broadcast(t);
            }
        }
        let _ = save(&self.history, &state.tasks);
    }

    pub async fn cancel(&self, id: &str) -> Result<Value, String> {
        let mut state = self.state.lock().await;
        if let Some(tx) = state.active.get(id) {
            if *tx.borrow() {
                return Ok(json!(false));
            }
            let _ = tx.send(true);
            if let Some(t) = state.tasks.iter_mut().find(|t| t.id == id) {
                t.status = "cancelled".into();
                self.broadcast(t);
            }
            let _ = save(&self.history, &state.tasks);
            return Ok(json!(true));
        }
        Ok(json!(false))
    }

    pub async fn reveal(&self, id: &str) -> Result<PathBuf, String> {
        let state = self.state.lock().await;
        let t = state
            .tasks
            .iter()
            .find(|t| t.id == id && t.status == "completed")
            .ok_or("请先完成下载。")?;
        let saved = t.saved_name.as_deref().ok_or("找不到下载文件。")?;
        let missing = "下载文件已移动、删除或发生变化。";
        if !valid_saved(&t.name, saved) || !self.folder.is_absolute() {
            return Err(missing.into());
        }
        plain_type(&self.folder, true).map_err(|_| missing)?;
        let file = self.folder.join(saved);
        if plain_type(&file, false).map_err(|_| missing)?.len() != t.total {
            return Err(missing.into());
        }
        Ok(file)
    }

    pub async fn shutdown(&self) {
        let mut state = self.state.lock().await;
        state.closing = true;
        let jobs: Vec<_> = state.active.values().cloned().collect();
        for t in &mut state.tasks {
            if t.status == "downloading" {
                t.status = "cancelled".into();
            }
        }
        for tx in &jobs {
            let _ = tx.send(true);
        }
        drop(state);
        for tx in jobs {
            tx.closed().await;
        }
    }
}
