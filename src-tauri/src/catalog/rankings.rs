use super::{count, key, map_repo, text, valid_repo, Catalog, ResultJson, API};
use chrono::{SecondsFormat, Utc};
use regex::Regex;
use scraper::{ElementRef, Html, Selector};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

const COMMUNITY: &str = "https://gitcn.org/";
const TOP: &str = "https://gitcn.org/top";
const STARS: &str = "q=stars:%3E10000&sort=stars&order=desc";
type Items = Result<Vec<Value>, String>;

fn trending_url(period: &str) -> String {
    format!("https://github.com/trending?spoken_language_code=zh&since={period}")
}

fn board(id: &str, source: &str, urls: &[&str], items: Vec<Value>) -> Value {
    json!({
        "id":id, "fetchedAt":Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
        "source":source, "url":urls[0], "sourceUrls":urls, "items":items
    })
}

fn clean(value: &Value) -> &str {
    let raw = text(value).trim();
    if raw
        .strip_prefix('$')
        .is_some_and(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_hexdigit()))
    {
        ""
    } else {
        raw
    }
}

fn community_item(row: &Value) -> ResultJson {
    let name = text(&row["fullName"]);
    if !valid_repo(name) {
        return Err("GitHub 中文社区项目名称异常。".into());
    }
    let stars = count(&row["starCount"]).ok_or("GitHub 中文社区项目数据格式异常。")?;
    let topics: Vec<_> = row["tags"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|tag| clean(&tag["name"]))
        .filter(|name| !name.is_empty())
        .collect();
    let remark = clean(&row["remark"]);
    let zh = if remark.is_empty() {
        clean(&row["summary"])
    } else {
        remark
    };
    let mut item = json!({
        "fullName":name, "description":clean(&row["description"]), "zh":zh,
        "language":clean(&row["lang"]), "stars":stars, "topics":topics,
        "category":clean(&row["category"]["screenName"]), "updatedAt":clean(&row["updateAt"])
    });
    if let Some(forks) = count(&row["forkCount"]) {
        item["forks"] = forks.into();
    }
    Ok(item)
}

fn project_group(data: &Value, top: bool) -> Option<Items> {
    let rows = if top && data["queryRef"]["fetchKey"] == "topRepos" {
        data.pointer("/queryRef/data/projects/edges")
            .and_then(Value::as_array)
    } else if !top
        && data["trends"]["dateRange"] == "daily"
        && text(&data["historyLink"]).is_empty()
    {
        // The homepage also has an international group with a history link.
        data.pointer("/trends/projects").and_then(Value::as_array)
    } else {
        None
    };
    if let Some(rows) = rows {
        if rows.is_empty() {
            return Some(Err("GitHub 中文社区榜单为空。".into()));
        }
        return Some(
            rows.iter()
                .map(|row| community_item(if top { &row["node"] } else { row }))
                .collect(),
        );
    }
    match data {
        Value::Array(array) => array.iter().find_map(|v| project_group(v, top)),
        Value::Object(obj) => obj.values().find_map(|v| project_group(v, top)),
        _ => None,
    }
}

// Join Next.js text chunks before parsing individual data records. No JS from
// the page is executed, and no URLs from repository metadata are followed.
fn parse_community(html: &str, top: bool) -> Items {
    let chunks = Regex::new(r"(?s)self\.__next_f\.push\((\[1,.*?\])\);?\s*</script>").unwrap();
    let mut payload = String::new();
    for m in chunks.captures_iter(html) {
        if let Ok((1, content)) = serde_json::from_str::<(u8, String)>(&m[1]) {
            payload.push_str(&content);
        }
    }
    for row in payload.lines().filter(|s| s.contains("\"fullName\"")) {
        let Some((_, record)) = row.split_once(':') else {
            continue;
        };
        if let Ok(root) = serde_json::from_str::<Value>(record) {
            if let Some(result) = project_group(&root, top) {
                return result;
            }
        }
    }
    Err("GitHub 中文社区页面未包含预期的榜单数据。".into())
}

fn plain(element: ElementRef<'_>) -> String {
    element
        .text()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn parse_trending(html: &str) -> Items {
    let doc = Html::parse_document(html);
    let rows = Selector::parse("article.Box-row").unwrap();
    let heading = Selector::parse("h2 a[href]").unwrap();
    let stars = Selector::parse(r#"a[href$="/stargazers"]"#).unwrap();
    let forks = Selector::parse(r#"a[href$="/forks"]"#).unwrap();
    let lang = Selector::parse(r#"[itemprop="programmingLanguage"]"#).unwrap();
    let desc = Selector::parse("p").unwrap();
    let number = Regex::new(r"[0-9][0-9,]*").unwrap();
    let growth = Regex::new(r"([0-9][0-9,]*)\s+stars?\s+(?:today|this week|this month)\b").unwrap();
    let mut items = Vec::new();
    for row in doc.select(&rows) {
        let repository = row
            .select(&heading)
            .next()
            .and_then(|el| el.value().attr("href"))
            .and_then(|link| link.strip_prefix('/'))
            .filter(|s| valid_repo(s))
            .ok_or("GitHub 趋势项目名称格式异常。")?;
        let content =
            |selector: &Selector| row.select(selector).next().map(plain).unwrap_or_default();
        let metric = |selector: &Selector| {
            number
                .find(&content(selector))
                .and_then(|m| m.as_str().replace(',', "").parse::<u64>().ok())
        };
        let total = metric(&stars).ok_or("GitHub 趋势项目星标格式异常。")?;
        let mut item = json!({
            "fullName":repository, "description":content(&desc), "zh":"",
            "language":content(&lang), "stars":total, "topics":[]
        });
        if let Some(forks) = metric(&forks) {
            item["forks"] = forks.into();
        }
        let separated = row.text().collect::<Vec<_>>().join(" ");
        if let Some(gain) = growth
            .captures_iter(&separated)
            .last()
            .and_then(|m| m[1].replace(',', "").parse::<u64>().ok())
        {
            item["gain"] = gain.into();
        }
        items.push(item);
    }
    if items.is_empty() {
        return Err("GitHub 未返回中文趋势榜，请稍后重试。".into());
    }
    Ok(items)
}

fn merge_daily(cn: Items, github: Items) -> ResultJson {
    let url = trending_url("daily");
    match (cn, github) {
        (Ok(mut items), Ok(trends)) => {
            let gains: HashMap<_, _> = trends
                .iter()
                .filter_map(|r| Some((key(r), count(&r["gain"])?)))
                .collect();
            for item in &mut items {
                if let Some(&gain) = gains.get(&key(item)) {
                    item["gain"] = gain.into();
                }
            }
            Ok(board(
                "daily",
                "GitHub 中文社区 · GitHub Trending",
                &[COMMUNITY, &url],
                items,
            ))
        }
        (Ok(rows), Err(_)) => Ok(board("daily", "GitHub 中文社区", &[COMMUNITY], rows)),
        (Err(_), Ok(rows)) => Ok(board("daily", "GitHub Trending", &[&url], rows)),
        (Err(a), Err(b)) => Err(format!("{a} {b}")),
    }
}

fn merge_top(mut items: Vec<Value>, metadata: Vec<Value>) -> ResultJson {
    let ids: HashSet<_> = items.iter().map(key).collect();
    if items.len() != 200 || ids.len() != 200 {
        return Err("GitHub 星标总榜缺少项目，请稍后刷新。".into());
    }
    let url = format!("https://github.com/search?type=repositories&{STARS}");
    if metadata.is_empty() {
        return Ok(board("top", "GitHub", &[&url], items));
    }
    let by_name: HashMap<_, _> = metadata
        .into_iter()
        .map(|item| (key(&item), item))
        .collect();
    for row in &mut items {
        if let Some(details) = by_name.get(&key(row)) {
            row["zh"] = details["zh"].clone();
            row["category"] = details["category"].clone();
        }
    }
    Ok(board(
        "top",
        "GitHub 中文社区 · GitHub",
        &[TOP, &url],
        items,
    ))
}

impl Catalog {
    async fn community(&self, top: bool) -> Items {
        let html = self.page(if top { TOP } else { COMMUNITY }).await?;
        parse_community(&html, top)
    }

    async fn trending(&self, id: &str) -> Items {
        parse_trending(&self.page(&trending_url(id)).await?)
    }

    // The community renders the first 20 entries. Use the official API for
    // both full pages and only overlay metadata with an exact repository match.
    async fn by_stars(&self) -> Items {
        let mut result = Vec::with_capacity(200);
        for page in 1..=2 {
            let url = format!("{API}/search/repositories?q=stars:%3E10000+is%3Apublic&sort=stars&order=desc&per_page=100&page={page}");
            let data = self.api(&url, false).await?;
            let rows = data["items"].as_array().ok_or("GitHub 星标总榜不完整。")?;
            if rows.len() != 100 || data["incomplete_results"] == true {
                return Err("GitHub 星标总榜不完整。".into());
            }
            result.extend(rows.iter().filter_map(map_repo));
        }
        Ok(result)
    }

    pub(super) async fn fetch_board(&self, id: &str) -> ResultJson {
        match id {
            "daily" => {
                let (cn, gh) = tokio::join!(self.community(false), self.trending(id));
                merge_daily(cn, gh)
            }
            "weekly" | "monthly" => {
                let items = self.trending(id).await?;
                Ok(board(id, "GitHub Trending", &[&trending_url(id)], items))
            }
            "top" => {
                let (ranked, cn) = tokio::join!(self.by_stars(), self.community(true));
                merge_top(ranked?, cn.unwrap_or_default())
            }
            _ => Err("未知榜单。".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chunks(value: Value) -> String {
        let data = format!("1:{value}\n");
        let (a, b) = data.split_at(12);
        [a, b]
            .iter()
            .map(|chunk| format!("<script>self.__next_f.push({})</script>", json!([1, chunk])))
            .collect()
    }

    #[test]
    fn joins_public_chunks_and_merges_gains_in_community_order() {
        let item = json!({"fullName":"Example/Project","starCount":5000,"remark":"工具合集",
            "tags":[{"name":"cli"}],"category":{"screenName":"工具"}});
        let html = chunks(json!([
            {"trends":{"dateRange":"daily","projects":[{"fullName":"other/repo","starCount":3},item]}},
            {"trends":{"dateRange":"daily","projects":[item]},"historyLink":"/trending"}
        ]));
        let cn = parse_community(&html, false).unwrap();
        assert_eq!(cn.len(), 2);
        assert_eq!(cn[1]["topics"], json!(["cli"]));
        let gh = parse_trending(r#"<article class="Box-row"><h2><a href="/example/project">project</a></h2>
            <p>Tools &amp; &#x1f9f0; &#39;cli&#39;</p><span itemprop="programmingLanguage">C++</span>
            <a href="/example/project/stargazers"><svg></svg>5,001</a>
            <a href="/example/project/forks">34</a><span>1,234 stars today</span></article>"#).unwrap();
        assert_eq!(gh[0]["description"], "Tools & 🧰 'cli'");
        assert_eq!(gh[0]["stars"], 5001);
        let merged = merge_daily(Ok(cn), Ok(gh)).unwrap();
        assert_eq!(merged["items"][1]["gain"], 1234);
        assert_eq!(merged["items"][1]["stars"], 5000);
        assert!(merged["items"][0].get("gain").is_none());
    }

    #[test]
    fn fallback_source_and_incomplete_top() {
        assert!(merge_daily(Err("bad".into()), Err("bad".into())).is_err());
        let daily = merge_daily(Err("bad".into()), Ok(vec![json!({"fullName":"a/b"})])).unwrap();
        assert_eq!(daily["url"], trending_url("daily"));
        let row = json!({"fullName":"OWNER/r0","starCount":8,"remark":"简介"});
        let html = chunks(
            json!({"queryRef":{"fetchKey":"topRepos","data":{"projects":{"edges":[{"node":row}]}}}}),
        );
        let meta = parse_community(&html, true).unwrap();
        let mut top: Vec<_> = (0..200)
            .map(|i| json!({"fullName":format!("owner/r{i}")}))
            .collect();
        assert_eq!(
            merge_top(top.clone(), meta).unwrap()["items"][0]["zh"],
            "简介"
        );
        top[199] = top[0].clone();
        assert!(merge_top(top, vec![]).is_err());
    }
}
