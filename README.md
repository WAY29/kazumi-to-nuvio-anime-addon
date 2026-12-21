# Kazumi 动漫 · Nuvio 插件

把 [KazumiRules](https://github.com/Predidit/KazumiRules) 中能解析出直链的规则转换成 Nuvio JavaScript 抓取插件。支持动画剧集和电影，无需自建服务或填写 API Key。

## 安装

在支持 JavaScript 插件的 Nuvio 中，打开 **设置 → 插件 → 添加仓库**，粘贴下面的地址（不是 Stremio Addons）：

```text
https://raw.githubusercontent.com/WAY29/kazumi-to-nuvio-anime-addon/main/manifest.json
```

可以分别开关 `lzizy`、`cyfz`、`giriGiriLove` 和 `Fantuan`。安装后可打开《葬送的芙莉莲》第一集或电影《你的名字。》验证。部分手机端版本的内置测试固定请求 TMDB 603《黑客帝国》，不在动画索引内，返回空结果是正常的。

## 如何找源

- Nuvio 调用 `getStreams(tmdbId, mediaType, season, episode)`。插件用内置的 [BangumiExtLinker](https://github.com/Rhilip/BangumiExtLinker) 索引在本地查中文片名及分季起始集。例如 TMDB `209867` 的 S1E29 对应《葬送的芙莉莲 第二季》第 1 集。
- **播放时不查询 Ani.zip、Bangumi、TMDB 或 GitHub 来获取片名**。启用的源会收到搜索词和选集请求，播放时还会连接对应媒体服务器。未收录的作品、季或特别篇（S0）返回空结果。
- 前三个源使用 Kazumi 的 JSON API 和分隔符规则。`Fantuan` 将支持的 XPath 转成 Nuvio 内置 Cheerio 的选择器，只读静态播放页里的 `videoUrl`，最多检查 3 条线路。只返回直接的 M3U8 / MP4 链接，不执行网页脚本。
- 这不是完整的 Kazumi WebView。验证码、动态播放器、站点更名、同名作品和不一致的集数都可能导致缺源或匹配错误。仅在有权访问相应内容时使用。

## 自动更新

[同步工作流](https://github.com/WAY29/kazumi-to-nuvio-anime-addon/actions/workflows/sync.yml) 计划每 6 小时（UTC 00:17、06:17、12:17、18:17）检查两个上游的 `main` 分支，也可在 Actions 中点 **Run workflow**。

1. 比较两个提交 SHA 和 [`upstreams.json`](upstreams.json)。任一变化就同步快照、递增补丁版本、重新生成仓库清单和提供方脚本。无变化时不发版，手动触发仍会重建并测试。
2. 只同步已适配的规则，不自动启用新站点。源被移出索引、改用未审核的域名、格式不兼容或测试失败时，不推送这次更新。旧版保持可用，需维护者检查 Actions 日志。
3. 测试通过后，机器人将版本、快照和两个发布文件一次提交到 `main`。**不是即时推送到设备**：Nuvio 在初始化或刷新插件仓库时重新下载，想尽快更新请手动刷新，安装地址不变。GitHub Raw 可能有短时缓存。

## 本地构建

使用 Node.js 24，在仓库根目录运行：

```sh
npm ci --ignore-scripts
npm run build  # 联网下载 upstreams.json 锁定的两个快照
npm test       # 离线测试发布脚本，不请求实际站点
```

修改 [`src/kazumi.js`](src/kazumi.js) 和 [`build.mjs`](build.mjs)，不要手改 [`manifest.json`](manifest.json) 和 [`providers/kazumi.js`](providers/kazumi.js)。四个提供方共用同一脚本，通过 Nuvio 注入的 `SCRAPER_ID` 选择规则。手动发布代码变更时先运行 `npm version patch --no-git-tag-version`，再构建、测试并提交版本文件及发布文件。

协议参考：[NuvioMobile](https://github.com/tapframe/NuvioMobile/tree/cmp-rewrite/composeApp/src/fullCommonMain/kotlin/com/nuvio/app/features/plugins) · [NuvioTV](https://github.com/tapframe/NuvioTV/tree/dev/app/src/full/java/com/nuvio/tv/core/plugin) · [开发指南](https://github.com/tapframe/nuvio-providers/blob/main/DOCUMENTATION.md)。规则与映射来源及授权见 [NOTICE](NOTICE)。
