#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod account;
mod catalog;
mod downloads;
mod links;
mod migration;
mod network;
mod translate;
mod updates;

use catalog::Catalog;
use downloads::Downloads;
use network::{Network, Settings};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tauri::{Manager, State, WebviewWindowBuilder, WindowEvent};
use updates::Updates;

const VERSION: &str = env!("CARGO_PKG_VERSION");
const HOMEPAGE: &str = "https://github.com/lsying-love/StarArc";
const STORE: &str = include_str!("../../data/store.json");

struct Desktop {
    net: Arc<Network>,
    catalog: Arc<Catalog>,
    downloads: Arc<Downloads>,
    updates: Updates,
    apps: Value,
    migration: Result<Value, String>,
    import_marker: PathBuf,
}
type AppState<'a> = State<'a, Desktop>;
type Reply = Result<Value, String>;

fn smoke_root() -> Option<PathBuf> {
    if !std::env::args_os().any(|a| a == "--stararc-smoke-test") {
        return None;
    }
    let root = PathBuf::from(std::env::var_os("STARARC_TEST_ROOT")?);
    (root.is_absolute() && root.is_dir()).then_some(root)
}

fn architecture() -> &'static str {
    if cfg!(target_arch = "aarch64")
        || std::env::var("PROCESSOR_ARCHITEW6432").is_ok_and(|s| s.eq_ignore_ascii_case("ARM64"))
        || std::env::var("PROCESSOR_ARCHITECTURE").is_ok_and(|s| s.eq_ignore_ascii_case("ARM64"))
    {
        "arm64"
    } else if cfg!(target_arch = "x86") {
        "ia32"
    } else {
        "x64"
    }
}

#[tauri::command]
fn snapshot(state: AppState<'_>) -> Value {
    let mut data = state.catalog.snapshot();
    data["homepage"] = json!(HOMEPAGE);
    data["version"] = json!(VERSION);
    data["arch"] = json!(architecture());
    data["apps"] = state.apps.clone();
    data["smokeTest"] = json!(smoke_root().is_some());
    data
}
#[tauri::command]
fn legacy_data(state: AppState<'_>) -> Reply {
    state.migration.clone()
}
#[tauri::command]
fn finish_migration(state: AppState<'_>) -> Result<(), String> {
    if state.migration.is_err() {
        return Err("旧版记录导入未完成。".into());
    }
    std::fs::write(&state.import_marker, b"1").map_err(|_| "无法保存迁移标记。".into())
}
#[tauri::command]
async fn refresh(state: AppState<'_>, id: String) -> Reply {
    state.catalog.refresh(&id).await
}
#[tauri::command]
async fn search(state: AppState<'_>, query: String, page: u32) -> Reply {
    state.catalog.search(&query, page).await
}
#[tauri::command]
async fn release(state: AppState<'_>, name: String) -> Reply {
    state.catalog.release(&name).await
}
#[tauri::command]
async fn translate(state: AppState<'_>, text: String) -> Result<String, String> {
    translate::translate(&state.net, &text).await
}
#[tauri::command]
async fn open(url: String) -> Result<(), String> {
    links::open(&url)
}
#[tauri::command]
fn theme(window: tauri::WebviewWindow, choice: String) -> Result<(), String> {
    let theme = match choice.as_str() {
        "dark" => Some(tauri::Theme::Dark),
        "light" => Some(tauri::Theme::Light),
        _ => None,
    };
    window
        .set_theme(theme)
        .map_err(|_| "无法切换窗口外观。".into())
}
#[tauri::command]
async fn downloads(state: AppState<'_>) -> Reply {
    state.downloads.list().await
}
#[tauri::command]
async fn download(state: AppState<'_>, name: String, tag: String, file: String) -> Reply {
    state.downloads.start(&name, &tag, &file).await
}
#[tauri::command]
async fn cancel_download(state: AppState<'_>, id: String) -> Reply {
    state.downloads.cancel(&id).await
}
#[tauri::command]
async fn reveal_download(state: AppState<'_>, id: String) -> Result<(), String> {
    links::reveal(&state.downloads.reveal(&id).await?)
}
#[tauri::command]
async fn installed(state: AppState<'_>) -> Reply {
    state.updates.list().await
}
#[tauri::command]
async fn check_updates(state: AppState<'_>, name: Option<String>) -> Reply {
    state.updates.check(name).await
}
#[tauri::command]
async fn track_version(state: AppState<'_>, name: String, local: String) -> Reply {
    state.updates.track(&name, &local).await
}
#[tauri::command]
async fn untrack_version(state: AppState<'_>, name: String) -> Reply {
    state.updates.untrack(&name).await
}
#[tauri::command]
fn network_config(state: AppState<'_>) -> Value {
    state.net.config()
}
#[tauri::command]
fn save_network(state: AppState<'_>, settings: Settings) -> Reply {
    state.net.configure(settings)
}
#[tauri::command]
async fn diagnose(state: AppState<'_>, settings: Settings) -> Reply {
    state.net.diagnose(settings).await
}
#[tauri::command]
async fn connect_github(state: AppState<'_>, token: String) -> Reply {
    state.net.connect(token).await
}
#[tauri::command]
fn logout_github(state: AppState<'_>) -> Reply {
    state.net.logout()
}

fn main() {
    let mut builder = tauri::Builder::default();
    if smoke_root().is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }));
    }
    builder
        .invoke_handler(tauri::generate_handler![
            snapshot,
            legacy_data,
            finish_migration,
            refresh,
            search,
            release,
            translate,
            open,
            theme,
            downloads,
            download,
            cancel_download,
            reveal_download,
            installed,
            check_updates,
            track_version,
            untrack_version,
            network_config,
            save_network,
            diagnose,
            connect_github,
            logout_github
        ])
        .setup(|app| {
            let (root, legacy, folder) = if let Some(root) = smoke_root() {
                (root.clone(), root.join("legacy"), root.join("downloads"))
            } else {
                (
                    app.path().app_data_dir()?,
                    app.path().data_dir()?.join("StarArc"),
                    app.path().download_dir()?.join("StarArc"),
                )
            };
            std::fs::create_dir_all(&root)?;
            let import_marker = root.join("electron-imported");
            let migration = if import_marker.is_file() {
                Ok(json!({}))
            } else {
                std::panic::catch_unwind(|| migration::migrate(&legacy, &root))
                    .unwrap_or_else(|_| Err("旧版记录读取失败，原文件已保留。".into()))
            };
            let net = Arc::new(Network::new(root.clone()));
            let catalog = Arc::new(Catalog::new(root.clone(), net.clone()));
            let apps: Value = serde_json::from_str(STORE)?;
            let updates = Updates::new(root.clone(), apps.clone(), VERSION, catalog.clone());
            let downloads = Arc::new(Downloads::new(
                root,
                folder,
                catalog.clone(),
                net.clone(),
                app.handle().clone(),
            ));
            app.manage(Desktop {
                net,
                catalog,
                downloads: downloads.clone(),
                updates,
                apps,
                migration,
                import_marker,
            });
            let mut cfg = app.config().app.windows[0].clone();
            if let Some(monitor) = app.primary_monitor()? {
                let size = monitor
                    .work_area()
                    .size
                    .to_logical::<f64>(monitor.scale_factor());
                cfg.width = cfg.width.min(size.width);
                cfg.height = cfg.height.min(size.height);
            }
            let win = WebviewWindowBuilder::from_config(app, &cfg)?
                .on_navigation(|url| {
                    matches!(url.scheme(), "http" | "https")
                        && url.host_str() == Some("tauri.localhost")
                        && url.port().is_none()
                        && matches!(url.path(), "/" | "/index.html")
                })
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                .build()?;
            let quitting = AtomicBool::new(false);
            let handle = app.handle().clone();
            win.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    if !quitting.swap(true, Ordering::AcqRel) {
                        let downloads = downloads.clone();
                        let handle = handle.clone();
                        tauri::async_runtime::spawn(async move {
                            downloads.shutdown().await;
                            handle.exit(0);
                        });
                    }
                }
            });
            win.show()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("StarArc 启动失败");
}
