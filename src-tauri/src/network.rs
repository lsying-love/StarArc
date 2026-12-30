//! Only this module constructs clients. A proxy failure never silently switches routes.
use crate::account;
use reqwest::{
    header::{ACCEPT, ACCEPT_ENCODING, RANGE, RETRY_AFTER},
    Client, Response,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    path::PathBuf,
    sync::RwLock,
    time::{Duration, Instant},
};
use url::Url;

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    #[default]
    System,
    Direct,
    Custom,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Service {
    Community,
    Translation,
    Api,
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Settings {
    mode: Mode,
    #[serde(default)]
    proxy: String,
    #[serde(default)]
    direct: Vec<Service>,
}

impl Settings {
    fn bypass(&self, host: &str) -> bool {
        self.direct.iter().any(|site| match site {
            Service::Community => host == "gitcn.org",
            Service::Translation => host == "api.mymemory.translated.net",
            Service::Api => host == "api.github.com",
        })
    }
}

fn checked_proxy(input: &str) -> Result<String, String> {
    let error = "请填写 HTTP、HTTPS 或 SOCKS5 代理地址和端口，不要包含账号、密码或路径。";
    let raw = input.trim();
    let url = Url::parse(raw).map_err(|_| error)?;
    if raw.len() > 512
        || raw.contains(['@', '\\'])
        || raw.chars().any(char::is_whitespace)
        || !matches!(url.scheme(), "http" | "https" | "socks5" | "socks5h")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || !matches!(url.path(), "" | "/")
        || url.query().is_some()
        || url.fragment().is_some()
        || !matches!(raw.trim_end_matches('/').rsplit_once(':'),Some((_,p)) if p.parse::<u16>().is_ok_and(|n| n>0))
    {
        return Err(error.into());
    }
    Ok(raw.trim_end_matches('/').to_owned())
}

#[derive(Clone)]
struct Route {
    settings: Settings,
    client: Client,
    direct: Option<Client>,
}
impl Route {
    fn for_host(&self, host: &str) -> &Client {
        if self.settings.bypass(host) {
            self.direct.as_ref().unwrap_or(&self.client)
        } else {
            &self.client
        }
    }

    fn new(mut settings: Settings) -> Result<Self, String> {
        let base = || {
            Client::builder()
                .user_agent(concat!("StarArc-Desktop/", env!("CARGO_PKG_VERSION")))
                .redirect(reqwest::redirect::Policy::none())
                .https_only(true)
                .connect_timeout(Duration::from_secs(9))
                .read_timeout(Duration::from_secs(90))
                .pool_idle_timeout(Duration::from_secs(45))
        };
        let mut builder = base();
        match settings.mode {
            Mode::System => {
                settings.proxy.clear();
            } // reqwest system-proxy reads Windows Internet Settings
            Mode::Direct => {
                settings.proxy.clear();
                settings.direct.clear();
                builder = builder.no_proxy();
            }
            Mode::Custom => {
                settings.proxy = checked_proxy(&settings.proxy)?;
                let proxy = reqwest::Proxy::all(&settings.proxy).map_err(|_| "代理地址无效。")?;
                builder = builder.no_proxy().proxy(proxy);
            }
        }
        Ok(Self {
            direct: if settings.direct.is_empty() {
                None
            } else {
                Some(base().no_proxy().build().map_err(|_| "初始化直连失败。")?)
            },
            settings,
            client: builder.build().map_err(|_| "初始化网络连接失败。")?,
        })
    }
}

pub struct Network {
    file: PathBuf,
    route: RwLock<Option<Route>>,
    account: RwLock<Option<account::Account>>,
}

fn transport_error(error: reqwest::Error) -> String {
    use std::error::Error;
    if error.is_timeout() {
        return "连接超时，请在设置中检查网络与代理。".into();
    }
    let mut src = error.source();
    while let Some(cause) = src {
        let msg = cause.to_string().to_ascii_lowercase();
        if [
            "certificate",
            "tls",
            "ssl",
            "证书",
            "schannel",
            "0x800b",
            "0x800903",
        ]
        .iter()
        .any(|s| msg.contains(s))
        {
            return "TLS 证书验证失败，请检查系统时间及代理设置。".into();
        }
        src = cause.source();
    }
    if error.is_builder() {
        return "请求地址无效。".into();
    }
    "网络连接失败，请检查网络与代理设置。".into()
}

fn validate(url: &str, download: bool) -> Result<Url, String> {
    let u = Url::parse(url).map_err(|_| "无效的网络地址。")?;
    let host = u.host_str().unwrap_or_default();
    let allowed = if download {
        matches!(
            host,
            "github.com"
                | "release-assets.githubusercontent.com"
                | "objects.githubusercontent.com"
                | "github-releases.githubusercontent.com"
                | "github-production-release-asset-2e65be.s3.amazonaws.com"
        )
    } else {
        matches!(
            host,
            "github.com" | "api.github.com" | "api.mymemory.translated.net" | "gitcn.org"
        )
    };
    if !allowed
        || u.scheme() != "https"
        || u.port().is_some()
        || u.password().is_some()
        || !u.username().is_empty()
        || u.fragment().is_some()
    {
        return Err("不允许访问该地址。".into());
    }
    Ok(u)
}

pub fn http_error(res: &Response) -> String {
    let status = res.status().as_u16();
    let header = |name: &str| {
        res.headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<i64>().ok())
    };
    let seconds = header("retry-after")
        .or_else(|| header("x-ratelimit-reset").map(|s| s - chrono::Utc::now().timestamp()));
    match status {
        403 | 429
            if header("x-ratelimit-remaining") == Some(0)
                || status == 429
                || header("retry-after").is_some() =>
        {
            let when = seconds
                .filter(|n| *n > 0)
                .map(|n| format!("{n} 秒后"))
                .unwrap_or_else(|| "稍后".to_owned());
            format!("GitHub 请求达到限额，请{when}重试，或在网络设置中连接 GitHub 账号。")
        }
        401 => "GitHub 授权已失效，请在网络设置中重新连接或退出账号。".into(),
        403 => "GitHub 拒绝访问（HTTP 403），请检查网络和账号权限。".into(),
        422 => "GitHub 无法处理搜索条件，请检查关键词或缩小范围。".into(),
        _ => format!("请求失败（HTTP {status}），请稍后重试。"),
    }
}

impl Network {
    pub fn new(root: PathBuf) -> Self {
        let file = root.join("network.json");
        let settings = match fs::read(&file) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(Settings::default()),
            Ok(bytes) => serde_json::from_slice::<Settings>(&bytes).ok(),
            Err(_) => None,
        };
        // A damaged configuration must not silently bypass the user's proxy.
        let route = settings.and_then(|s| Route::new(s).ok());
        Self {
            file,
            route: RwLock::new(route),
            account: RwLock::new(account::read()),
        }
    }
    pub fn config(&self) -> Value {
        let route = self.route.read().unwrap();
        let s = route
            .as_ref()
            .map(|r| r.settings.clone())
            .unwrap_or_default();
        let login = self
            .account
            .read()
            .unwrap()
            .as_ref()
            .map(|a| a.login.clone());
        json!({"mode":s.mode, "proxy":s.proxy, "direct":s.direct, "login":login, "invalid":route.is_none()})
    }
    pub fn configure(&self, settings: Settings) -> Result<Value, String> {
        let route = Route::new(settings)?;
        let tmp = self.file.with_extension("tmp");
        {
            let mut current = self.route.write().unwrap();
            fs::write(&tmp, serde_json::to_vec(&route.settings).unwrap())
                .and_then(|_| fs::rename(tmp, &self.file))
                .map_err(|_| "网络设置保存失败，请检查文件权限。")?;
            *current = Some(route);
        }
        Ok(self.config())
    }
    fn client(&self, host: &str) -> Result<Client, String> {
        self.route
            .read()
            .unwrap()
            .as_ref()
            .map(|r| r.for_host(host).clone())
            .ok_or_else(|| "网络配置无效，请在「设置 → 网络与账号」中重新保存。".to_owned())
    }
    pub async fn connect(&self, token: String) -> Result<Value, String> {
        let account = account::verify(&self.client("api.github.com")?, token).await?;
        {
            let mut guard = self.account.write().unwrap();
            account::save(&account)?;
            *guard = Some(account);
        }
        Ok(self.config())
    }
    pub fn logout(&self) -> Result<Value, String> {
        {
            let mut guard = self.account.write().unwrap();
            account::forget()?;
            *guard = None;
        }
        Ok(self.config())
    }
    fn request(&self, client: &Client, url: Url) -> reqwest::RequestBuilder {
        let api = url.host_str() == Some("api.github.com");
        let mut req = client.get(url).timeout(Duration::from_secs(16));
        if api {
            req = req
                .header(ACCEPT, "application/vnd.github+json")
                .header("X-GitHub-Api-Version", "2026-03-10");
            if let Some(a) = self.account.read().unwrap().as_ref() {
                req = req.bearer_auth(&a.token)
            }
        }
        req
    }
    pub async fn get(&self, url: &str) -> Result<Response, String> {
        let u = validate(url, false)?;
        let client = self.client(u.host_str().unwrap_or_default())?;
        for i in 0..=2 {
            match self.request(&client, u.clone()).send().await {
                Ok(res)
                    if i < 2
                        && matches!(res.status().as_u16(), 408 | 500 | 502 | 503 | 504)
                        && !res.headers().contains_key(RETRY_AFTER) => {}
                Ok(res) => return Ok(res),
                Err(e) => {
                    let message = transport_error(e);
                    if i == 2 || message.contains("TLS") || message.contains("无效") {
                        return Err(message);
                    }
                }
            }
            tokio::time::sleep(Duration::from_millis(if i == 0 { 450 } else { 1400 })).await;
        }
        unreachable!()
    }
    pub async fn download(&self, url: &str, offset: u64) -> Result<Response, String> {
        let mut req = self
            .client("github.com")?
            .get(validate(url, true)?)
            .header(ACCEPT_ENCODING, "identity");
        if offset > 0 {
            req = req.header(RANGE, format!("bytes={offset}-"))
        }
        req.send().await.map_err(transport_error)
    }

    async fn probe(&self, route: &Route, label: &str, address: &str) -> Value {
        let start = Instant::now();
        let endpoint = Url::parse(address).unwrap();
        let client = route.for_host(endpoint.host_str().unwrap_or_default());
        let api = endpoint.host_str() == Some("api.github.com");
        let request = if api {
            self.request(client, endpoint)
        } else if label == "中文社区" {
            client.get(endpoint).header(ACCEPT, "text/html")
        } else {
            client.head(endpoint)
        };
        let result = request.timeout(Duration::from_secs(10)).send().await;
        let (ok, note) = match result {
            Ok(r) if api && r.status().is_success() => {
                match r.json::<Value>().await.ok().and_then(|v| {
                    v.pointer("/resources/core/remaining")
                        .and_then(Value::as_u64)
                }) {
                    Some(0) => (false, "配额已用完".to_owned()),
                    Some(n) => (true, format!("剩余 {n} 次")),
                    None => (false, "响应格式异常".to_owned()),
                }
            }
            Ok(r) if r.status().is_success() || r.status().is_redirection() => {
                (true, "可连接".to_owned())
            }
            Ok(r) if label == "发布文件节点" && matches!(r.status().as_u16(), 400 | 404 | 405) => {
                (true, "节点可达".to_owned())
            }
            Ok(r) => (false, format!("HTTP {}", r.status().as_u16())),
            Err(e) => (
                false,
                transport_error(e)
                    .split('，')
                    .next()
                    .unwrap_or("未连接")
                    .to_owned(),
            ),
        };
        json!({"name":label,"ok":ok,"message":note,"ms":start.elapsed().as_millis()})
    }
    pub async fn diagnose(&self, settings: Settings) -> Result<Value, String> {
        let route = Route::new(settings)?;
        let urls = [
            ("GitHub 网页", "https://github.com/"),
            ("GitHub API", "https://api.github.com/rate_limit"),
            (
                "发布文件节点",
                "https://release-assets.githubusercontent.com/",
            ),
            ("中文社区", "https://gitcn.org/"),
            ("翻译服务", "https://api.mymemory.translated.net/"),
        ];
        let results = futures_util::future::join_all(
            urls.iter()
                .map(|(label, url)| self.probe(&route, label, url)),
        )
        .await;
        Ok(Value::Array(results))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn direct_connections_are_explicit_and_site_specific() {
        let s = Settings {
            direct: vec![Service::Community],
            ..Settings::default()
        };
        assert!(s.bypass("gitcn.org"));
        assert!(!s.bypass("github.com"));
        assert!(!s.bypass("api.github.com"));
        assert!(!s.bypass("api.mymemory.translated.net"));
        assert!(!Settings::default().bypass("gitcn.org"));
    }
    #[test]
    fn proxy_validation() {
        for s in [
            "http://127.0.0.1:7890",
            "https://proxy.example:443",
            "socks5h://[::1]:8888",
        ] {
            assert!(checked_proxy(s).is_ok(), "{s}")
        }
        for s in [
            "http://user:pw@proxy:65",
            "http://x:65/?token=x",
            "socks5h://proxy",
            "file:///x:80",
            "http://host:0",
            "http://host:99999",
        ] {
            assert!(checked_proxy(s).is_err(), "{s}")
        }
    }
    #[test]
    fn strict_origins() {
        for s in [
            "https://api.github.com.attacker.org",
            "http://github.com",
            "https://x:y@github.com",
            "https://github.com:8080/",
        ] {
            assert!(validate(s, false).is_err())
        }
        assert!(validate("https://api.github.com/", true).is_err());
        assert!(validate("https://release-assets.githubusercontent.com/", false).is_err());
    }
}
