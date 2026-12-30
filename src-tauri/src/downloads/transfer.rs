use super::checks::{redirect, response_size, Asset};
use super::Downloads;
use reqwest::{
    header::{LOCATION, RETRY_AFTER},
    Response,
};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};
use tokio::{
    fs::File,
    io::{AsyncSeekExt, AsyncWriteExt},
    time::sleep,
};

#[derive(Debug)]
enum Failure {
    Fatal(String),
    Retry(String, Option<u64>),
}

fn disk(_: std::io::Error) -> Failure {
    Failure::Fatal("无法写入下载文件，请检查磁盘空间和目录权限。".into())
}

fn network(message: String) -> Failure {
    if ["证书", "TLS", "不允许", "无效", "白名单"]
        .iter()
        .any(|s| message.contains(*s))
    {
        Failure::Fatal(message)
    } else {
        Failure::Retry(message, None)
    }
}

struct Progress {
    received: u64,
    total: u64,
    hash: Sha256,
}

impl Progress {
    fn offset(&self, digest: bool) -> u64 {
        if digest && self.received < self.total {
            self.received
        } else {
            0
        }
    }

    async fn restart(&mut self, file: &mut File) -> Result<(), Failure> {
        file.flush().await.map_err(disk)?;
        file.set_len(0).await.map_err(disk)?;
        file.rewind().await.map_err(disk)?;
        self.received = 0;
        self.hash = Sha256::new();
        Ok(())
    }

    fn verify(&self, expected: Option<&str>) -> Result<(), Failure> {
        if self.received != self.total {
            return Err(Failure::Retry(
                "下载文件不完整，大小校验失败。".into(),
                None,
            ));
        }
        if let Some(digest) = expected {
            if format!("{:x}", self.hash.clone().finalize()) != digest {
                return Err(Failure::Fatal("SHA-256 校验失败，已拒绝保存文件。".into()));
            }
        }
        Ok(())
    }
}

impl Downloads {
    async fn open_asset(&self, asset: &Asset, offset: u64) -> Result<Response, Failure> {
        // Start again at the public URL for each attempt. A signed CDN URL may
        // have expired, and must never be put in the task history or UI.
        let mut url = asset.url.clone();
        for _ in 0..=5 {
            let res = self
                .net
                .download(url.as_str(), offset)
                .await
                .map_err(network)?;
            if res.url() != &url {
                return Err(Failure::Fatal("下载请求发生了未经检查的跳转。".into()));
            }
            let code = res.status().as_u16();
            match code {
                301 | 302 | 303 | 307 | 308 => {
                    let location = res
                        .headers()
                        .get(LOCATION)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    url = redirect(&url, location).map_err(Failure::Fatal)?;
                }
                200 | 206 => return Ok(res),
                408 | 429 | 500..=599 => {
                    let delay = res.headers().get(RETRY_AFTER).map(|h| {
                        h.to_str()
                            .ok()
                            .and_then(|s| s.parse::<u64>().ok())
                            .unwrap_or(u64::MAX)
                    });
                    let error = format!("GitHub 暂时无法提供下载（HTTP {code}），请稍后重试。");
                    if (code == 429 && delay.is_none()) || delay.is_some_and(|d| d > 30) {
                        return Err(Failure::Fatal(error));
                    }
                    return Err(Failure::Retry(error, delay));
                }
                403 => return Err(Failure::Fatal("GitHub 暂时限制了下载，请稍后重试。".into())),
                _ => {
                    return Err(Failure::Fatal(format!(
                        "下载失败（HTTP {code}），请检查发布页。"
                    )))
                }
            }
        }
        Err(Failure::Fatal("GitHub 下载跳转次数过多。".into()))
    }

    async fn attempt(
        &self,
        id: &str,
        asset: &Asset,
        file: &mut File,
        p: &mut Progress,
    ) -> Result<(), Failure> {
        let offset = p.offset(asset.digest.is_some());
        let res = self.open_asset(asset, offset).await?;
        Self::receive(
            res,
            asset.digest.as_deref(),
            offset,
            file,
            p,
            |received, total| self.progress(id, received, total),
        )
        .await
    }

    async fn receive<F: std::future::Future<Output = ()>>(
        mut res: Response,
        digest: Option<&str>,
        offset: u64,
        file: &mut File,
        p: &mut Progress,
        mut progress: impl FnMut(u64, u64) -> F,
    ) -> Result<(), Failure> {
        let status = res.status().as_u16();
        p.total = response_size(status, res.headers(), p.total, offset).map_err(Failure::Fatal)?;
        if status == 200 && p.received != 0 {
            p.restart(file).await?;
        }
        progress(p.received, p.total).await;
        let mut last = Instant::now();
        while let Some(data) = res
            .chunk()
            .await
            .map_err(|_| Failure::Retry("下载传输中断，请检查网络后重试。".into(), None))?
        {
            if data.len() as u64 > p.total - p.received {
                return Err(Failure::Fatal("下载文件超过预期大小。".into()));
            }
            file.write_all(&data).await.map_err(disk)?;
            if digest.is_some() {
                p.hash.update(&data);
            }
            p.received += data.len() as u64;
            if last.elapsed() >= Duration::from_millis(150) {
                progress(p.received, p.total).await;
                last = Instant::now();
            }
        }
        file.flush().await.map_err(disk)?;
        progress(p.received, p.total).await;
        p.verify(digest)
    }

    pub(super) async fn transfer(
        &self,
        id: &str,
        asset: &Asset,
        file: &mut File,
    ) -> Result<(), String> {
        let mut p = Progress {
            received: 0,
            total: asset.size,
            hash: Sha256::new(),
        };
        for backoff in [1u64, 3, 0] {
            match self.attempt(id, asset, file, &mut p).await {
                Ok(()) => return Ok(()),
                Err(Failure::Retry(_, delay)) if backoff != 0 => {
                    self.progress(id, p.received, p.total).await;
                    sleep(Duration::from_secs(delay.unwrap_or(0).max(backoff))).await;
                }
                Err(Failure::Fatal(error) | Failure::Retry(error, _)) => return Err(error),
            }
        }
        unreachable!()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn interrupted_body_resumes_and_hashes_the_entire_file() {
        let path = std::env::temp_dir().join(format!("stararc-test-{}.part", uuid::Uuid::new_v4()));
        let mut file = File::options()
            .create_new(true)
            .write(true)
            .open(&path)
            .await
            .unwrap();
        let guard = super::super::Partial(path.clone());
        let mut p = Progress {
            received: 0,
            total: 7,
            hash: Sha256::new(),
        };
        let expected = format!("{:x}", Sha256::digest(b"StarArc"));
        let broken = reqwest::Body::wrap_stream(futures_util::stream::iter([
            Ok(b"Star".to_vec()),
            Err(std::io::Error::from(std::io::ErrorKind::ConnectionReset)),
        ]));
        let first = http::Response::builder()
            .status(200)
            .header("content-length", "7")
            .body(broken)
            .unwrap();
        let notify = |_, _| std::future::ready(());
        assert!(matches!(
            Downloads::receive(first.into(), Some(&expected), 0, &mut file, &mut p, notify).await,
            Err(Failure::Retry(..))
        ));
        let offset = p.offset(true);
        assert_eq!(offset, 4);
        let tail = http::Response::builder()
            .status(206)
            .header("content-range", "bytes 4-6/7")
            .header("content-length", "3")
            .body("Arc")
            .unwrap();
        assert!(Downloads::receive(
            tail.into(),
            Some(&expected),
            offset,
            &mut file,
            &mut p,
            notify
        )
        .await
        .is_ok());
        drop(file.into_std().await);
        assert_eq!(std::fs::read(&path).unwrap(), b"StarArc");
        drop(guard);
    }

    #[test]
    fn only_resume_a_partial_file_with_digest() {
        let mut p = Progress {
            received: 3,
            total: 10,
            hash: Sha256::new(),
        };
        assert_eq!(p.offset(true), 3);
        assert_eq!(p.offset(false), 0);
        p.received = p.total;
        assert_eq!(p.offset(true), 0);
    }

    #[tokio::test]
    async fn full_response_truncates_prefix_and_resets_digest() {
        let path = std::env::temp_dir().join(format!("stararc-test-{}.part", uuid::Uuid::new_v4()));
        let mut file = File::options()
            .create_new(true)
            .write(true)
            .open(&path)
            .await
            .unwrap();
        let guard = super::super::Partial(path.clone());
        let mut p = Progress {
            received: 3,
            total: 5,
            hash: Sha256::new(),
        };
        file.write_all(b"old").await.unwrap();
        p.hash.update(b"old");
        assert!(matches!(p.verify(None), Err(Failure::Retry(..))));
        p.restart(&mut file).await.unwrap();
        assert_eq!(p.received, 0);
        file.write_all(b"fresh").await.unwrap();
        p.hash.update(b"fresh");
        p.received = 5;
        let expected = format!("{:x}", Sha256::digest(b"fresh"));
        assert!(p.verify(Some(&expected)).is_ok());
        assert!(matches!(p.verify(Some("wrong")), Err(Failure::Fatal(_))));
        file.flush().await.unwrap();
        drop(file.into_std().await);
        assert_eq!(std::fs::read(&path).unwrap(), b"fresh");
        drop(guard);
        assert!(!path.exists());
    }
}
