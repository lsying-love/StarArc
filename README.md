<h1 align="center"><img src="ui/assets/mark.svg" width="38" height="38" alt=""> StarArc 星屿</h1>

<p align="center"><strong>在 Windows 上用中文逛 GitHub，找到下一款好用的开源软件。</strong></p>
<p align="center">看热门项目，找开源平替，下载合适的 Windows 版本，随时检查更新。</p>

<p align="center">
  <a href="https://github.com/lsying-love/StarArc/releases/download/v1.2.0/StarArc-1.2.0-win-x64-setup.exe"><img src="docs/download-setup.svg" width="47%" alt="下载 Windows x64 安装版 · EXE · 6.64 MiB"></a>
  &nbsp;
  <a href="https://github.com/lsying-love/StarArc/releases/download/v1.2.0/StarArc-1.2.0-win-x64-portable.zip"><img src="docs/download-portable.svg" width="47%" alt="下载 Windows x64 便携版 · ZIP · 8.11 MiB"></a>
</p>
<p align="center">
  Windows x64 &nbsp;·&nbsp; <a href="https://github.com/lsying-love/StarArc/releases/tag/v1.2.0">v1.2.0 更新说明</a> &nbsp;·&nbsp;
  <a href="https://github.com/lsying-love/StarArc/releases/download/v1.2.0/SHA256SUMS.txt">SHA-256 校验</a> &nbsp;·&nbsp;
  <a href="https://github.com/lsying-love/StarArc/releases">全部版本</a>
</p>

![StarArc 星屿首页，浏览中文热门排行和 Windows 精选项目](docs/discover.png)

## 看看星屿能做什么

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/store-dark.png"><img src="docs/store-dark.png" width="100%" alt="深色模式下的应用商店"></a>
      <br><strong>应用商店</strong><br>从 26 款精选应用中按用途挑选，查看许可和下载版本。
    </td>
    <td width="50%" valign="top">
      <a href="docs/alternatives.png"><img src="docs/alternatives.png" width="100%" alt="开源平替的场景对照"></a>
      <br><strong>开源平替</strong><br>输入熟悉的软件名，对照 24 组替代方案，了解各自的适用场景和局限。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/rank.png"><img src="docs/rank.png" width="100%" alt="按语言和分类筛选 GitHub 排行榜"></a>
      <br><strong>中文排行榜</strong><br>从日榜、周榜、月榜和总榜里筛选项目，按语言和分类缩小范围。
    </td>
    <td width="50%" valign="top">
      <a href="docs/network.png"><img src="docs/network.png" width="100%" alt="诊断站点连接并单独选择线路"></a>
      <br><strong>分站连接</strong><br>分别检测 GitHub、中文社区与翻译服务，为不同站点选择连接方式。
    </td>
  </tr>
</table>

## 下载安装

StarArc v1.2.0 使用 Rust、Tauri 2 和 WebView2。在 [Releases](https://github.com/lsying-love/StarArc/releases) 中按版本选择 Windows x64 文件。

- **安装版** `StarArc-1.2.0-win-x64-setup.exe` 按当前用户安装。如果系统缺少 WebView2，安装程序需要联网获取运行时。
- **便携版** `StarArc-1.2.0-win-x64-portable.zip` 完整解压后运行 `StarArc.exe`，保留同目录的 `WebView2Loader.dll`。系统需要已安装 [WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。
- 两种版本共用本机用户数据。建议退出旧版后再启动新版。首次启动会读取旧版数据副本，保留原目录。无需安装 Node.js 或 Rust。
- 本地构建未签名。可用 `Get-FileHash 文件名 -Algorithm SHA256` 与同版本的 `SHA256SUMS.txt` 核对。应用不会自动运行下载的文件。

## 使用

### 应用商店和更新中心

- **[应用商店](docs/store.png)**收录 26 款 Windows 应用。可按五种分类筛选，或在顶部搜索框输入应用名、功能和想替换的软件名。点击应用查看简介、许可证和仓库，点「获取」直接选择发布包。
- **[开源平替](docs/alternatives.png)**提供 24 组按场景整理的对照。选择常用软件或输入关键词，例如输入 `TeamViewer` 可以查看 RustDesk 的适用范围与差异。商店与平替页只在本地搜索，清空搜索框恢复当前分类。
- **[智能下载](docs/smart-download.png)**优先推荐匹配本机架构的 Windows 桌面版本，区分安装包、便携版和普通压缩包。遇到多个同等匹配项或未知架构时，请核对文件名手动选择。没有合适文件时可前往原项目发布页。
- **下载管理**显示进度，支持取消、重试和定位文件。下载保存在系统「下载」目录下的 StarArc 文件夹，文件同名时加序号。保存前检查大小，GitHub 提供 SHA-256 时还会核对摘要。校验不代表软件已通过安全审查，运行前请自行核对来源与签名。关闭应用会中止下载，可在重新打开后重试。
- **更新中心**打开时只在本机匹配商店中支持的 Windows 安装记录。未识别的软件和便携版可通过「添加应用」选择，或填写 `owner/repo` 和本机版本。点「检查更新」查询这些仓库及 StarArc 的最新稳定版，亦可只查一款。只有可比较的版本才会提示更新。点「更新」选择下载包，完成安装后重新检查或手动修改记录。手动记录优先，移除记录会恢复自动检测，不会卸载软件。

### 浏览 GitHub

- 点击首页「项目精选」横幅或「查看源码」，在默认浏览器中打开 [StarArc 仓库](https://github.com/lsying-love/StarArc)。个人主页入口在「设置 → 我的 GitHub」，支持用户名、@用户名和完整主页链接。留空时打开当前账号的 GitHub 工作台。
- 按 `Ctrl+K` 或 `Ctrl+F` 搜索已收录项目，支持作者、项目名、技术标签和中英文简介。按回车或点「搜索 GitHub」查询公开仓库。输入阶段不会把搜索词发给 GitHub。
- 在「排行榜」切换今日、本周、本月和总榜。按分类、编程语言筛选，或按名称、星标数排序。筛选后序号沿用原榜名次。
- 「分类浏览」覆盖人工智能、开发工具、效率办公、影音图像、网站开发、学习资源、数据与运维和其他项目。根据标签和简介自动匹配，一个项目可以属于多个分类。
- 点右上角「中文」切换简介显示偏好。项目详情支持「查看原文」「查看中文」和「翻译为中文」。社区简介及本地译文优先。机器翻译对双关语和专有名词可能不准确，可以随时对照原文。
- 点击项目查看简介、技术标签和正式发布。商店应用显示 Windows 平台、分类和许可证，其余条目显示星标、Fork 和语言。点「GitHub 发布页」核对发布说明和其余平台文件。
- 点书签保存在这台电脑上。最近浏览保留 100 项。「设置」可以切换浅色、深色、跟随系统和自动同步。按 `Alt+←` 和 `Alt+→` 前后导航，`Esc` 关闭详情，`Ctrl+R` 刷新当前榜单。

## 网络与账号

打开[设置 → 网络与账号](docs/network.png)，选择连接方式，点击「检测连接」查看结果，再点「保存设置」。线路仅影响 StarArc 的数据请求与下载，不会修改浏览器或 Windows 设置。

| 连接方式 | 使用场景 |
| --- | --- |
| 跟随系统代理（默认） | 使用 Windows 手动代理或环境变量。更换节点后请重新保存。不支持 PAC 脚本。 |
| 分站连接 | GitHub 网页与发布文件使用系统代理，GitHub API、中文社区和翻译服务直接连接。适合网页直连慢、其他服务通过代理经常限流的情况。 |
| 直接连接 | 所有数据请求和下载均直连。 |
| 自定义代理 | 填写带端口的 HTTP、HTTPS、SOCKS5 或 SOCKS5H 代理地址，不接受内嵌账户及密码。 |

系统和自定义模式可单独选择直连的服务。未选中的站点在代理失败时不会自动改走直连。检测只表示当时的连接状态，实际的下载速度、可用额度及文件权限会有变化。

- 连接中断、超时或临时服务器错误最多自动重试两次。榜单刷新失败时仍可查看上次缓存。下载任务有 SHA-256 时可在同一任务内断点续传，服务器不支持续传时重新下载。取消或退出会清理临时文件。
- 公开项目支持匿名访问。遇到 GitHub API 限流，可以等配额恢复，或使用只读的 GitHub 个人访问令牌登录。令牌只发送给 `api.github.com`，存放在 Windows 凭据管理器中，退出登录会清除本机凭据。账号授权和「我的 GitHub」的主页跳转是独立设置。
- 机器翻译有独立的使用额度。配额用完时可继续使用内置中文简介和已缓存的译文。
- 浏览器也打不开 GitHub 时，检查当前网络和系统代理，并查看 [GitHub 服务状态](https://www.githubstatus.com/)。

## 数据来源与网络

| 榜单 | 取数规则 |
| --- | --- |
| 今日 | 从 [GitHub 中文社区](https://gitcn.org/) 读取项目顺序及中文简介，按仓库名结合 [GitHub 中文趋势](https://github.com/trending?spoken_language_code=zh&since=daily) 的新增星标。社区不可用时改用 GitHub 中文趋势。 |
| 周榜、月榜 | 读取 GitHub Trending 的中文项目[本周](https://github.com/trending?spoken_language_code=zh&since=weekly)和[本月](https://github.com/trending?spoken_language_code=zh&since=monthly)榜。 |
| 总榜 | 按 GitHub 仓库搜索 API 的全球星标降序取 200 条，结合 [中文社区总榜](https://gitcn.org/top) 首屏的中文资料。 |
| Windows 精选 | 首页展示内置精选项目，点击「应用商店」进入完整目录。 |
| 应用商店和开源平替 | [应用目录](data/store.json)记录图标、许可、版本样例及对应来源。实际下载使用 GitHub 当前稳定版，API 不可用时尝试读取同一仓库的公开发布页面。 |

榜单详情和设置会显示实际来源、抓取时间与状态。随包快照提供首次离线浏览。自动更新开启时，启动后刷新今日榜，打开其他榜单时按需更新。每次会话按榜单至多自动请求一次，30 分钟内的本地缓存会跳过自动更新。手动刷新不受此限制。上游页面结构变化、超时或限流时保留已有数据。绿色数字表示当前周期的新增星标量。

Windows 新版数据目录为 `%APPDATA%\com.stararc.desktop`，旧版目录为 `%APPDATA%\StarArc`。首次启动会从旧版复制有效的榜单、下载和更新记录，并从旧版 Chromium 数据库副本导入收藏、历史、偏好和译文，不覆盖已有记录。榜单保存在 boards 子目录，downloads.json 和 updates.json 分别保存最近 200 条下载记录及本机版本记录、上次检查结果。收藏、最近浏览、偏好、最近 500 条机器译文保存在本机 Web Storage 中。服务端的公开内容按文本展示，应用不会执行远程脚本。

- 榜单、搜索、项目发布和头像分别访问 gitcn.org、github.com、api.github.com 和 avatars.githubusercontent.com。匿名 API 有频率限制，联网搜索仅支持前 1,000 条。
- 仅在主动点「翻译为中文」时将所选项目公开简介的待翻译部分发送到 [MyMemory](https://mymemory.translated.net/doc/spec.php)。长文本按 UTF-8 字节分段。服务有[匿名用量限制](https://mymemory.translated.net/doc/usagelimits.php)。
- 首页和分类场景参考 [Komi Store](https://github.com/komi-store/komi-store) 的项目发现与版本获取流程。StarArc 是独立客户端，与 GitHub、Apple 和 Komi Store 无隶属关系。

## 开发与验证

在 Windows x64 上安装 Rust stable、Node.js 24 和 [Tauri 2 Windows 开发工具](https://v2.tauri.app/start/prerequisites/)。建议使用 MSVC 工具链及 Windows SDK。应用入口在 `src-tauri/src/main.rs`，界面在 `ui/`。原有 Node 模块用于快照维护和回归测试，旧版 Electron 脚本不参与新版打包。

```powershell
npm ci
npm test
npm run test:rust
npm start
```

可用 `npm run assets` 更新图标。快照维护使用 `npm run boards`，或指定 `npm run boards -- daily`。本地译文仅在仓库全名和原文都匹配时生效。

```powershell
npm run build
npm run smoke
npm run smoke -- --live --split
```

构建输出位于 `dist/release-v1.2.0/`，包含安装版、便携 ZIP、解压目录和 `SHA256SUMS.txt`。首次构建需要获取 Tauri 的 NSIS 工具及插件。界面回归测试使用 `.tmp` 下独立的 WebView2 用户目录和下载目录，覆盖窗口关闭、重启、收藏、搜索、商店、更新记录和离线回退。加 `--live` 检查公开站点，`--split` 使用分站连接。可选的 `--live-download` 会下载一个有公开摘要的 7-Zip 样本，校验文件和 Windows 来源标记，不执行样本。

## 素材

- [主视觉](ui/assets/hello.png) 用内置 imagegen 生成，见[生成记录](docs/hero-prompt.md)。应用图标源文件为 [mark.svg](ui/assets/mark.svg)。
- [仓库图标来源](data/app-icons.json)记录品牌图标的原始链接。部分排名靠前的 GitHub 作者头像随包缓存于 ui/assets/avatars，文件名为 GitHub 账号。素材和标识归相应权利人所有。
- 图标组件由 [Lucide](https://lucide.dev/) 生成，详见[许可](ui/assets/lucide-LICENSE.txt)。
