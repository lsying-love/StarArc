# StarArc 星屿

面向 Windows x64 的 GitHub 中文项目浏览器。可以从中文社区趋势榜找项目，也可以在同一窗口搜索 GitHub、阅读中文简介、收藏项目和查看 Windows 发布包。

**[下载 Windows x64 便携版](https://github.com/lsying-love/StarArc/releases/latest)** · [深色模式](docs/dark.png) · [项目详情](docs/details.png)

![StarArc 星屿首页](docs/discover.png)

## 下载安装

从 [Releases](https://github.com/lsying-love/StarArc/releases) 选择最新版，下载文件名以 `win-x64.zip` 结尾的压缩包，完整解压后双击 `StarArc.exe`。应用依赖同一目录中的 DLL、locales 和 resources，无需安装 Node.js。GitHub 自动生成的 Source code 压缩包供开发者使用。

本地构建没有代码签名。软件不要求 GitHub 令牌，不会自动执行下载文件。

## 使用

- 点击首页「项目精选」横幅或「查看源码」，在默认浏览器中打开 [StarArc 仓库](https://github.com/lsying-love/StarArc)。个人主页入口在「设置 → 我的 GitHub」，支持用户名、@用户名和完整主页链接。留空时打开当前账号的 GitHub 工作台。
- 按 `Ctrl+K` 或 `Ctrl+F` 搜索已收录项目，支持作者、项目名、技术标签和中英文简介。按回车或点「搜索 GitHub」查询公开仓库。输入阶段不会把搜索词发给 GitHub。
- 在「排行榜」切换今日、本周、本月和总榜。按分类、编程语言筛选，或按名称、星标数排序。筛选后序号沿用原榜名次。
- 「分类浏览」覆盖人工智能、开发工具、效率办公、影音图像、网站开发、学习资源、数据与运维和其他项目。根据标签和简介自动匹配，一个项目可以属于多个分类。
- 点右上角「中文」切换简介显示偏好。项目详情支持「查看原文」「查看中文」和「翻译为中文」。社区简介及本地译文优先。机器翻译对双关语和专有名词可能不准确，可以随时对照原文。
- 点项目查看星标、Fork、技术标签和正式发布。优先列出最多 5 个 Windows 文件。点「全部文件」到 GitHub 核对版本和其余平台。下载由系统默认浏览器处理，运行前请核实发布者和架构。
- 点书签保存在这台电脑上。最近浏览保留 100 项。「设置」可以切换浅色、深色、跟随系统和自动同步。按 `Alt+←` 和 `Alt+→` 前后导航，`Esc` 关闭详情，`Ctrl+R` 刷新当前榜单。

## 数据来源与网络

| 榜单 | 取数规则 |
| --- | --- |
| 今日 | 从 [GitHub 中文社区](https://gitcn.org/) 读取项目顺序及中文简介，按仓库名结合 [GitHub 中文趋势](https://github.com/trending?spoken_language_code=zh&since=daily) 的新增星标。社区不可用时改用 GitHub 中文趋势。 |
| 周榜、月榜 | 读取 GitHub Trending 的中文项目[本周](https://github.com/trending?spoken_language_code=zh&since=weekly)和[本月](https://github.com/trending?spoken_language_code=zh&since=monthly)榜。 |
| 总榜 | 按 GitHub 仓库搜索 API 的全球星标降序取 200 条，结合 [中文社区总榜](https://gitcn.org/top) 首屏的中文资料。 |
| Windows 精选 | 本地人工选取 12 个仓库，数据文件记录了各自的采集时间。发布版本在打开详情时向 GitHub 读取。 |

榜单详情和设置会显示实际来源、抓取时间与状态。随包快照提供首次离线浏览。自动更新开启时，启动后刷新今日榜，打开其他榜单时按需更新。每次会话按榜单至多自动请求一次，30 分钟内的本地缓存会跳过自动更新。手动刷新不受此限制。上游页面结构变化、超时或限流时保留已有数据。绿色数字表示当前周期的新增星标量。

缓存保存在 Electron 的用户数据目录中，Windows 默认位置为 `%APPDATA%\StarArc`。榜单保存在 boards 子目录。收藏、最近浏览、偏好、最近 500 条机器译文保存在本机 Web Storage 中。服务端的公开内容按文本展示，应用不会执行远程脚本。

- 榜单、搜索、项目发布和头像分别访问 gitcn.org、github.com、api.github.com 和 avatars.githubusercontent.com。匿名 API 有频率限制，联网搜索仅支持前 1,000 条。
- 仅在主动点「翻译为中文」时将所选项目公开简介的待翻译部分发送到 [MyMemory](https://mymemory.translated.net/doc/spec.php)。长文本按 UTF-8 字节分段。服务有[匿名用量限制](https://mymemory.translated.net/doc/usagelimits.php)。
- 首页和分类场景参考 [Komi Store](https://github.com/komi-store/komi-store) 的项目发现与版本获取流程。StarArc 是独立客户端，与 GitHub、Apple 和 Komi Store 无隶属关系。

## 开发与验证

在 Windows x64 和 Node.js 24 环境下使用下列命令。

```powershell
npm ci
node node_modules/electron/install.js
npm run assets
npm test
npm start
```

更新快照时可运行 `npm run boards`，或指定 `npm run boards -- daily`。检查差异并按需补充 `data/zh.json`。本地译文只有在仓库全名和原文都匹配时才生效。

```powershell
npm run build
npm run smoke -- --live
```

构建输出位于 dist。仅需要解压目录时可运行 `npm run build -- --no-zip`。每次验证都使用 .tmp 中独立的测试配置。联网验证覆盖实际榜单刷新、GitHub 搜索、翻译、发布文件列表、主题、收藏重启恢复和断网回退，测试不会下载或运行第三方发布包。

## 素材

- [主视觉](ui/assets/hello.png) 用内置 imagegen 生成，见[生成记录](docs/hero-prompt.md)。应用图标源文件为 [mark.svg](ui/assets/mark.svg)。
- [仓库图标来源](data/app-icons.json)记录品牌图标的原始链接。部分排名靠前的 GitHub 作者头像随包缓存于 ui/assets/avatars，文件名为 GitHub 账号。素材和标识归相应权利人所有。
- 图标组件由 [Lucide](https://lucide.dev/) 生成，详见[许可](ui/assets/lucide-LICENSE.txt)。Electron 和 Chromium 的许可随 Windows 压缩包提供。
