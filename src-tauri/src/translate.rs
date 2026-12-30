use crate::network::Network;
use regex::{Captures, Regex};
use serde_json::Value;
use std::sync::LazyLock;
use tokio::time::{timeout, Duration};
use url::Url;

const LIMIT: &str = "MyMemory 翻译额度已用完，请稍后再试。";
const TIMEOUT: &str = "翻译超时，请稍后重试。";
const OFFLINE: &str = "无法连接翻译服务，请检查网络。";

static LITERAL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)`[^`\r\n]+`|(?-u:\b)[a-z][a-z0-9_.-]*\([1-9][a-z]?\)|ZXCODE[0-9]+XZ").unwrap()
});
static MARKER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)ZXCODE\s*([0-9]+)\s*XZ").unwrap());
static FOREIGN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{L}--\p{Script=Han}]").unwrap());
static HAN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\p{Script=Han}").unwrap());

fn prepare(text: &str) -> Result<(String, Vec<String>), String> {
    if text.trim().is_empty() {
        return Err("没有可翻译的项目简介。".into());
    }
    if text.len() > 2400 {
        return Err("项目简介过长，无法翻译。".into());
    }
    let mut literals = Vec::new();
    let masked = LITERAL.replace_all(text, |caps: &Captures<'_>| {
        let marker = format!("ZXCODE{}XZ", literals.len());
        literals.push(caps[0].to_owned());
        marker
    });
    Ok((masked.into_owned(), literals))
}

// MyMemory limits each query to 500 UTF-8 bytes. Prefer word boundaries.
fn segments(text: &str) -> Result<Vec<&str>, String> {
    let mut parts = Vec::new();
    for mut line in text.lines().map(str::trim) {
        while line.len() > 500 {
            let mut end = 500;
            while !line.is_char_boundary(end) {
                end -= 1;
            }
            let cut = line[..end].rfind(char::is_whitespace).unwrap_or(end);
            parts.push(line[..cut].trim_end());
            line = line[cut..].trim_start();
        }
        if !line.is_empty() {
            parts.push(line);
        }
    }
    if parts.len() > 8 {
        return Err("项目简介分段过多，无法翻译。".into());
    }
    Ok(parts)
}

fn restore(result: &str, literals: &[String]) -> Result<String, String> {
    let mut seen = vec![false; literals.len()];
    let translation = MARKER.replace_all(result, |caps: &Captures<'_>| {
        if let Ok(i) = caps[1].parse::<usize>() {
            if let Some(literal) = literals.get(i) {
                seen[i] = true;
                return literal.clone();
            }
        }
        caps[0].to_string()
    });
    if seen.contains(&false) {
        return Err("翻译服务未保留代码片段，请查看原文。".into());
    }
    if !HAN.is_match(&translation) {
        return Err("翻译服务未返回中文，请查看原文。".into());
    }
    Ok(translation.into_owned())
}

fn translated(data: &Value) -> Result<String, String> {
    let status = data["responseStatus"]
        .as_u64()
        .or_else(|| data["responseStatus"].as_str()?.trim().parse().ok());
    let text = data["responseData"]["translatedText"]
        .as_str()
        .unwrap_or("")
        .trim();
    if data["quotaFinished"] == true
        || status == Some(429)
        || text
            .get(..16)
            .is_some_and(|s| s.eq_ignore_ascii_case("MYMEMORY WARNING"))
    {
        return Err(LIMIT.into());
    }
    if status != Some(200) || text.is_empty() {
        return Err("未能翻译这段简介，请稍后重试。".into());
    }
    Ok(text.into())
}

fn endpoint(part: &str) -> Url {
    // Short English software descriptions are frequently misdetected.
    // Never retry a quota refusal with another language or on another route.
    static ENGLISH: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b(the|and|your|for|with|from|an|open source|a)\b").unwrap()
    });
    let pair = if part.is_ascii() && ENGLISH.is_match(part) {
        "en|zh-CN"
    } else {
        "autodetect|zh-CN"
    };
    Url::parse_with_params(
        "https://api.mymemory.translated.net/get",
        &[("q", part), ("langpair", pair)],
    )
    .unwrap()
}

async fn request(net: &Network, part: &str) -> Result<String, String> {
    let response = net.get(endpoint(part).as_str()).await.map_err(|err| {
        if err.contains("超时") {
            TIMEOUT
        } else {
            OFFLINE
        }
    })?;
    if response.status().as_u16() == 429 {
        return Err(LIMIT.into());
    }
    if !response.status().is_success() {
        return Err("翻译服务暂不可用，请稍后重试。".into());
    }
    let data: Value = response.json().await.map_err(|err| {
        if err.is_timeout() {
            TIMEOUT
        } else if err.is_decode() {
            "翻译服务返回了无效数据，请稍后重试。"
        } else {
            OFFLINE
        }
    })?;
    translated(&data)
}

pub async fn translate(net: &Network, text: &str) -> Result<String, String> {
    let (masked, literals) = prepare(text)?;
    let parts = segments(&masked)?;
    // One budget across all paragraphs, including any network retries.
    timeout(Duration::from_secs(15), async {
        let mut result = Vec::new();
        for part in parts {
            result.push(if FOREIGN.is_match(part) {
                request(net, part).await?
            } else {
                part.to_owned()
            });
        }
        restore(&result.join(" "), &literals)
    })
    .await
    .map_err(|_| TIMEOUT)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn protects_literals_and_reports_lost_markers() {
        let (text, literals) =
            prepare("An alternative to cat(1) with `--color` and ZXCODE1XZ").unwrap();
        assert_eq!(
            text,
            "An alternative to ZXCODE0XZ with ZXCODE1XZ and ZXCODE2XZ"
        );
        assert_eq!(
            restore("支持 zxcode 1 xz 的 ZXCODE0XZ、ZXCODE2XZ", &literals).unwrap(),
            "支持 `--color` 的 cat(1)、ZXCODE1XZ"
        );
        assert!(restore("漏译", &literals).unwrap_err().contains("代码"));
        assert!(restore("English", &[]).unwrap_err().contains("中文"));
    }

    #[test]
    fn splits_without_breaking_utf8_and_skips_chinese() {
        assert!(!FOREIGN.is_match("开源项目。🔧"));
        assert!(FOREIGN.is_match("開発ツール"));
        let first = "a".repeat(499);
        let s = format!("{first}🚀 App\r\nAnother line");
        assert_eq!(
            segments(&s).unwrap(),
            vec![&first[..], "🚀 App", "Another line"]
        );
        assert!(prepare("   ").is_err());
        assert!(prepare(&"中".repeat(801)).is_err());
        assert!(segments(&"abc\n".repeat(9)).is_err());
    }

    #[test]
    fn escapes_parameters_and_checks_quota() {
        let source = "A C++ & C# editor? de=invalid 🐈";
        let url = endpoint(source);
        assert_eq!(url.query_pairs().count(), 2);
        assert_eq!(url.query_pairs().next().unwrap().1, source);
        assert_eq!(
            translated(&json!({"responseStatus":"200","responseData":{"translatedText":" 中文 "}}))
                .unwrap(),
            "中文"
        );
        for data in [
            json!({"responseStatus":"429"}),
            json!({"quotaFinished":true}),
            json!({"responseStatus":200,"responseData":{"translatedText":"MYMEMORY WARNING: quota"}}),
        ] {
            assert_eq!(translated(&data).unwrap_err(), LIMIT);
        }
    }
}
