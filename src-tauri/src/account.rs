//! The WebView never receives a stored credential. Only an authenticated
//! api.github.com request uses it; redirects are disabled on the client.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{ptr, time::Duration};
use windows_sys::Win32::Security::Credentials::*;

#[derive(Serialize, Deserialize)]
pub struct Account {
    pub login: String,
    pub token: String,
}

fn target() -> Vec<u16> {
    "StarArc/com.stararc.desktop/GitHub"
        .encode_utf16()
        .chain([0])
        .collect()
}
fn valid_token(t: &str) -> bool {
    (20..=255).contains(&t.len())
        && (t.starts_with("github_pat_") || t.starts_with("ghp_") || t.starts_with("gho_"))
        && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

pub async fn verify(client: &reqwest::Client, token: String) -> Result<Account, String> {
    if !valid_token(&token) {
        return Err("请使用 GitHub 个人访问令牌。".into());
    }
    let r = client
        .get("https://api.github.com/user")
        .bearer_auth(&token)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| "无法连接 GitHub，未保存令牌。")?;
    if !r.status().is_success() {
        return Err(crate::network::http_error(&r));
    }
    let data: Value = r.json().await.map_err(|_| "无法解析 GitHub 账号信息。")?;
    let login = data["login"]
        .as_str()
        .filter(|s| {
            !s.is_empty()
                && s.len() <= 39
                && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        .ok_or("账号信息无效。")?;
    Ok(Account {
        login: login.into(),
        token,
    })
}

pub fn read() -> Option<Account> {
    if crate::smoke_root().is_some() {
        return None;
    }
    let mut cred = ptr::null_mut();
    unsafe {
        if CredReadW(target().as_ptr(), CRED_TYPE_GENERIC, 0, &mut cred) == 0 || cred.is_null() {
            return None;
        }
        let c = &*cred;
        let result = if !c.CredentialBlob.is_null() && (1..=2048).contains(&c.CredentialBlobSize) {
            serde_json::from_slice::<Account>(std::slice::from_raw_parts(
                c.CredentialBlob,
                c.CredentialBlobSize as usize,
            ))
            .ok()
            .filter(|a| valid_token(&a.token))
        } else {
            None
        };
        CredFree(cred.cast());
        result
    }
}
pub fn save(account: &Account) -> Result<(), String> {
    if crate::smoke_root().is_some() {
        return Err("测试环境不保存账号。".into());
    }
    let mut bytes = serde_json::to_vec(account).map_err(|_| "账号保存失败。")?;
    let mut key = target();
    let mut user: Vec<_> = account.login.encode_utf16().chain([0]).collect();
    let c = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: key.as_mut_ptr(),
        UserName: user.as_mut_ptr(),
        CredentialBlobSize: bytes.len() as u32,
        CredentialBlob: bytes.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        ..Default::default()
    };
    let result = unsafe { CredWriteW(&c, 0) };
    bytes.fill(0);
    if result == 0 {
        return Err("无法写入 Windows 凭据管理器，登录未保存。".into());
    }
    Ok(())
}
pub fn forget() -> Result<(), String> {
    if crate::smoke_root().is_some() {
        return Ok(());
    }
    if unsafe { CredDeleteW(target().as_ptr(), CRED_TYPE_GENERIC, 0) } == 0
        && std::io::Error::last_os_error().raw_os_error() != Some(1168)
    {
        return Err("无法从 Windows 凭据管理器移除账号。".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_header_injection() {
        for t in [
            "bad",
            "ghp_abcd12345678\nToken: abc",
            "ghp_invalid token value",
            "ghp_密码12345678901234",
        ] {
            assert!(!valid_token(t))
        }
    }
}
