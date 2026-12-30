//! GitHub repository search, local ranking snapshots and verified release metadata.
mod rankings;
mod releases;

use crate::network::{http_error, Network};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    future::Future,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, Weak},
    time::Instant,
};
use tokio::sync::OnceCell;
use url::Url;

type ResultJson = Result<Value, String>;
const API: &str = "https://api.github.com";
const GITHUB: &str = "https://github.com";
const BOARDS: [(&str, &str); 4] = [
    ("daily", include_str!("../../data/boards/daily.json")),
    ("weekly", include_str!("../../data/boards/weekly.json")),
    ("monthly", include_str!("../../data/boards/monthly.json")),
    ("top", include_str!("../../data/boards/top.json")),
];

pub fn valid_repo(name: &str) -> bool {
    let Some((owner, repo)) = name.split_once('/') else {
        return false;
    };
    let allowed = |c: u8| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_');
    (1..=100).contains(&owner.len())
        && owner.as_bytes()[0].is_ascii_alphanumeric()
        && owner.bytes().all(allowed)
        && (1..=100).contains(&repo.len())
        && !matches!(repo, "." | "..")
        && repo.bytes().all(|c| allowed(c) || c == b'.')
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

fn count(v: &Value) -> Option<u64> {
    v.as_u64().filter(|n| *n <= 9_007_199_254_740_991)
}

fn key(item: &Value) -> String {
    text(&item["fullName"]).to_ascii_lowercase()
}

fn non_public(data: &Value) -> bool {
    data["private"] == true || matches!(text(&data["visibility"]), "private" | "internal")
}

fn map_repo(raw: &Value) -> Option<Value> {
    let name = text(&raw["full_name"]);
    if !valid_repo(name) || non_public(raw) {
        return None;
    }
    let topics: Vec<_> = raw["topics"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|s| !s.is_empty())
        .collect();
    let mut item = json!({
        "fullName":name, "description":text(&raw["description"]), "zh":"",
        "language":text(&raw["language"]), "topics":topics,
        "stars":count(&raw["stargazers_count"]).unwrap_or_default(),
        "forks":count(&raw["forks_count"]).unwrap_or_default(),
        "updatedAt":text(&raw["updated_at"])
    });
    if let Some(id) = count(&raw["owner"]["id"]) {
        item["ownerId"] = id.into();
    }
    Some(item)
}

fn localize(item: &mut Value, translations: &Value) {
    let id = key(item);
    let entry = &translations[id.as_str()];
    if text(&item["zh"]).is_empty()
        && !text(&entry["original"]).is_empty()
        && entry["original"] == item["description"]
        && entry["zh"].is_string()
    {
        item["zh"] = entry["zh"].clone();
    }
}

fn timestamp(board: &Value) -> Option<chrono::DateTime<chrono::FixedOffset>> {
    chrono::DateTime::parse_from_rfc3339(text(&board["fetchedAt"])).ok()
}

fn usable(board: &Value, id: &str) -> bool {
    board["id"] == id
        && timestamp(board).is_some()
        && board["source"].is_string()
        && board["items"].as_array().is_some_and(|items| {
            !items.is_empty()
                && items.iter().all(|item| {
                    valid_repo(text(&item["fullName"]))
                        && item["description"].is_string()
                        && count(&item["stars"]).is_some()
                        && item["topics"].is_array()
                })
        })
}

fn load_board(folder: &Path, id: &str, embedded: &str) -> Value {
    let bundled = serde_json::from_str(embedded).expect("内置榜单数据格式错误");
    let cached = std::fs::read(folder.join(format!("{id}.json")))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .filter(|board| usable(board, id) && timestamp(board) >= timestamp(&bundled));
    let (mut board, origin) = match cached {
        Some(data) => (data, "cache"),
        None => (bundled, "bundle"),
    };
    board["origin"] = origin.into();
    board
}

async fn save_board(folder: &Path, id: &str, board: &Value) -> std::io::Result<()> {
    tokio::fs::create_dir_all(folder).await?;
    let temp = folder.join(format!("{id}.json.tmp"));
    tokio::fs::write(&temp, board.to_string()).await?;
    tokio::fs::rename(temp, folder.join(format!("{id}.json"))).await
}

// One waiter performs the request, the rest share its result. Weak entries
// expire after the last waiter, so failures and cancellations remain retryable.
#[derive(Default)]
struct Pending(Mutex<HashMap<String, Weak<OnceCell<ResultJson>>>>);

impl Pending {
    async fn run<F: Future<Output = ResultJson>>(&self, key: String, action: F) -> ResultJson {
        let cell = {
            let mut map = self.0.lock().unwrap();
            map.retain(|_, value| value.strong_count() > 0);
            let slot = map.entry(key).or_default();
            slot.upgrade().unwrap_or_else(|| {
                let cell = Arc::new(OnceCell::new());
                *slot = Arc::downgrade(&cell);
                cell
            })
        };
        cell.get_or_init(|| action).await.clone()
    }
}

pub struct Catalog {
    net: Arc<Network>,
    folder: PathBuf,
    boards: Mutex<Vec<Value>>,
    picks: Value,
    translations: Value,
    pending: Pending,
    recent: Mutex<VecDeque<(String, Instant, Value)>>,
}

impl Catalog {
    pub fn new(root: PathBuf, net: Arc<Network>) -> Self {
        let folder = root.join("boards");
        let boards = BOARDS
            .iter()
            .map(|(id, data)| load_board(&folder, id, data))
            .collect();
        Self {
            net,
            folder,
            boards: Mutex::new(boards),
            picks: serde_json::from_str(include_str!("../../data/picks.json"))
                .expect("精选数据异常"),
            translations: serde_json::from_str(include_str!("../../data/zh.json"))
                .expect("译文数据异常"),
            pending: Pending::default(),
            recent: Mutex::new(VecDeque::new()),
        }
    }

    fn view(&self, mut board: Value) -> Value {
        if let Some(items) = board["items"].as_array_mut() {
            for item in items {
                localize(item, &self.translations);
            }
        }
        board
    }

    pub fn snapshot(&self) -> Value {
        let copy = self.boards.lock().unwrap().clone();
        let boards: Vec<_> = copy.into_iter().map(|b| self.view(b)).collect();
        json!({"boards":boards, "picks":self.picks})
    }

    pub async fn refresh(&self, id: &str) -> ResultJson {
        let index = BOARDS
            .iter()
            .position(|(name, _)| *name == id)
            .ok_or("未知榜单。")?;
        self.pending
            .run(format!("board:{id}"), async {
                let mut board = self.fetch_board(id).await?;
                if !usable(&board, id) {
                    return Err("榜单数据不完整，已保留上次结果。".into());
                }
                if save_board(&self.folder, id, &board).await.is_err() {
                    board["cacheWarning"] = true.into();
                }
                board["origin"] = "network".into();
                self.boards.lock().unwrap()[index] = board.clone();
                Ok(self.view(board))
            })
            .await
    }

    async fn page(&self, url: &str) -> Result<String, String> {
        let res = self.net.get(url).await?;
        if !res.status().is_success() {
            return Err(http_error(&res));
        }
        read_body(res).await
    }

    async fn api(&self, url: &str, optional: bool) -> ResultJson {
        let res = self.net.get(url).await?;
        if optional && res.status().as_u16() == 404 {
            return Ok(Value::Null);
        }
        if !res.status().is_success() {
            return Err(http_error(&res));
        }
        serde_json::from_str(&read_body(res).await?)
            .map_err(|_| "GitHub 返回的数据格式异常。".into())
    }

    pub async fn search(&self, query: &str, page: u32) -> ResultJson {
        let (url, limit) = search_url(query, page)?;
        let data = self.api(url.as_str(), false).await?;
        let total = count(&data["total_count"]).ok_or("GitHub 搜索结果格式异常。")?;
        let items = data["items"]
            .as_array()
            .ok_or("GitHub 搜索结果格式异常。")?;
        let mut rows: Vec<_> = items.iter().take(limit).filter_map(map_repo).collect();
        for item in &mut rows {
            localize(item, &self.translations);
        }
        Ok(json!({"total":total, "items":rows}))
    }
}

fn search_url(query: &str, page: u32) -> Result<(Url, usize), String> {
    let q = query.trim();
    if q.is_empty() || q.encode_utf16().count() > 256 {
        return Err("请输入 256 个字符以内的搜索关键词。".into());
    }
    if !(1..=34).contains(&page) {
        return Err("搜索页码无效，GitHub 仅提供前 1000 条结果。".into());
    }
    let mut url = Url::parse("https://api.github.com/search/repositories").unwrap();
    url.query_pairs_mut()
        .append_pair("q", &format!("{q} is:public"))
        .append_pair("per_page", "30")
        .append_pair("page", &page.to_string());
    Ok((url, (1000 - (page as usize - 1) * 30).min(30)))
}

// Bound decompressed HTML and JSON independently of Content-Length.
async fn read_body(mut res: reqwest::Response) -> Result<String, String> {
    let mut bytes = Vec::new();
    while let Some(part) = res
        .chunk()
        .await
        .map_err(|_| "网络响应读取失败，请稍后重试。")?
    {
        if bytes.len() + part.len() > 16 * 1024 * 1024 {
            return Err("网络响应过大。".into());
        }
        bytes.extend_from_slice(&part);
    }
    String::from_utf8(bytes).map_err(|_| "网络响应编码错误。".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_repos_and_search_limits() {
        for invalid in [
            "a/b/c",
            "a/..",
            "a/%2e",
            "a/b?c",
            "a/b#tag",
            "a\\b",
            "-bad/repo",
            "a/",
        ] {
            assert!(!valid_repo(invalid));
        }
        assert!(valid_repo("some-org/.github"));
        assert!(search_url("", 1).is_err() && search_url("demo", 35).is_err());
        let query = "笔记 C++ A&B stars:>100";
        let (url, limit) = search_url(query, 34).unwrap();
        assert_eq!(limit, 10);
        assert_eq!(
            url.query_pairs().next().unwrap().1,
            format!("{query} is:public")
        );
        assert!(map_repo(&json!({"full_name":"a/b","private":true})).is_none());
        let repo = map_repo(
            &json!({"full_name":"a/b", "description":null, "owner":{"id":1},
            "topics":["desktop",null], "stargazers_count":100}),
        )
        .unwrap();
        assert_eq!(repo["ownerId"], 1);
        assert_eq!(repo["topics"], json!(["desktop"]));
        assert_eq!(repo["description"], "");
    }

    #[test]
    fn bundled_boards_are_usable_and_translation_must_match() {
        for (id, data) in BOARDS {
            assert!(usable(&serde_json::from_str(data).unwrap(), id));
        }
        let translations = json!({"a/b":{"original":"v1","zh":"旧版"}});
        let mut item = json!({"fullName":"A/B","description":"v2"});
        localize(&mut item, &translations);
        assert!(item.get("zh").is_none());
        item["description"] = "v1".into();
        localize(&mut item, &translations);
        assert_eq!(item["zh"], "旧版");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn snapshot_prefers_only_newer_valid_cache_files() {
        let folder = std::env::temp_dir().join(format!("stararc-boards-{}", uuid::Uuid::new_v4()));
        let (id, data) = BOARDS[0];
        let mut board: Value = serde_json::from_str(data).unwrap();
        board["fetchedAt"] = "2000-01-01T00:00:00Z".into();
        save_board(&folder, id, &board).await.unwrap();
        assert_eq!(load_board(&folder, id, data)["origin"], "bundle");
        board["fetchedAt"] = "2100-01-01T00:00:00Z".into();
        save_board(&folder, id, &board).await.unwrap();
        assert_eq!(load_board(&folder, id, data)["origin"], "cache");
        board["items"] = json!([]);
        save_board(&folder, id, &board).await.unwrap();
        assert_eq!(load_board(&folder, id, data)["origin"], "bundle");
        std::fs::remove_file(folder.join(format!("{id}.json"))).unwrap();
        std::fs::remove_dir(folder).unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn concurrent_requests_share_work_and_allow_retry() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let calls = AtomicUsize::new(0);
        let pending = Pending::default();
        let action = || async {
            calls.fetch_add(1, Ordering::Relaxed);
            tokio::task::yield_now().await;
            Ok(json!(42))
        };
        let (a, b) = tokio::join!(
            pending.run("a".into(), action()),
            pending.run("a".into(), action())
        );
        assert_eq!(a, b);
        assert_eq!(calls.load(Ordering::Relaxed), 1);
        pending.run("a".into(), action()).await.unwrap();
        assert_eq!(calls.load(Ordering::Relaxed), 2);
    }
}
