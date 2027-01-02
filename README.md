# Kazumi 动漫 · Nuvio 插件

基于 [KazumiRules](https://github.com/Predidit/KazumiRules) 的 Nuvio 动画剧集和电影插件。

## 安装

Nuvio → **设置 → 插件 → 添加仓库**：

```text
https://raw.githubusercontent.com/WAY29/kazumi-to-nuvio-anime-addon/main/manifest.json
```

## 支持的源

`lzizy` · `cyfz` · `giriGiriLove` · `Fantuan` · `7sefun` · `AGE` · `DM84`

`moonci`（仅剧集 MP4） · `mifun` · `zakoway`（cycani 线路）

构建时会跳过上游已停用或启用反爬的源，恢复后自动纳入。当前发布的源以 [manifest.json](manifest.json) 为准。

## 自动更新

[GitHub Actions](https://github.com/WAY29/kazumi-to-nuvio-anime-addon/actions/workflows/sync.yml) 每 6 小时检查 KazumiRules 和 [BangumiExtLinker](https://github.com/Rhilip/BangumiExtLinker)。有变更且测试通过后自动发布。在 Nuvio 中刷新插件仓库即可更新。

## 本地构建

Node.js 24：

```sh
npm ci --ignore-scripts
npm run build
npm test
```

[源码](src) · [构建脚本](build.mjs) · [上游版本](upstreams.json) · [来源与授权](NOTICE)
