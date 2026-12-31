<div align="center">

[English](./README.md) · **简体中文** · [Русский](./README.ru.md) · [日本語](./README.ja.md)

<img src="./web/public/branding/logo.png" alt="Dubias" width="512" height="512" />

# Dubias

**让模型随手写几百个整数，识别 API 背后的大语言模型**

[![npm](https://img.shields.io/npm/v/lmfpd?logo=npm&label=lmfpd&color=cb3837)](https://www.npmjs.com/package/lmfpd)
[![npm SDK](https://img.shields.io/npm/v/lmfpd-sdk?logo=npm&label=lmfpd-sdk&color=cb3837)](https://www.npmjs.com/package/lmfpd-sdk)
[![crates.io](https://img.shields.io/crates/v/lmfpd?logo=rust&label=crates.io)](https://crates.io/crates/lmfpd)
[![PyPI](https://img.shields.io/pypi/v/lmfpd?logo=pypi&logoColor=white&label=PyPI)](https://pypi.org/project/lmfpd/)
[![Web](https://img.shields.io/badge/Web-lm.ikale.io-0ea5e9)](https://lm.ikale.io)
[![Docs](https://img.shields.io/badge/Docs-lm.ikale.io%2Fdocs-6366f1)](https://lm.ikale.io/docs/)
[![Bun](https://img.shields.io/badge/Bun-1.5.0-000?logo=bun)](https://bun.sh)
[![License](https://img.shields.io/badge/license-MIT-22c55e)](./LICENSE)

[在线检测](https://lm.ikale.io) · [文档](https://lm.ikale.io/docs/) · [快速开始](#快速开始) · [命令行](https://lm.ikale.io/docs/cli) · [SDK](https://lm.ikale.io/docs/sdk) · [原理](https://lm.ikale.io/docs/principles)

</div>

---

## 简介

中转站或第三方 API 声称提供某个模型，实际接入的可能是另一个。Dubias 让模型凭第一反应写出约 300 个 1 到 355 之间的整数。语言模型写“随机数”时有自己的偏好。常选哪些数、集中在哪些区间、喜欢用几结尾，都相对稳定。Dubias 把这些偏好当作数字指纹，和参考库里的模型逐一比对，按相似程度给候选模型排序。

- **网页、命令行和 SDK** — [网页](https://lm.ikale.io)支持手动粘贴回答和调用 API。命令行 `fpd` 支持实时查看进度、多轮检测和 JSON 输出。[SDK](https://lm.ikale.io/docs/sdk) 让 TypeScript、Rust、Go、Python 和 C# 程序直接给回答评分或检测 API 渠道，评分方式与命令行一致。
- **接口协议** — 支持 OpenAI Responses、Chat Completions 和 Anthropic Messages，默认使用 SSE 流式响应。
- **参考库** — 覆盖 GPT、Claude、Gemini、Grok、Qwen、DeepSeek 等模型家族，可以在网页上浏览和导出样本。
- **分词器探测** — 默认关闭。在网页的 API 配置中打开“分词器探测”，或在命令行加上 `--tokenizer`，Dubias 会多发约 12 个短请求，根据 API 返回的 `usage` 中的 token 数量，判断上游的分词器是否与所填模型匹配。探测独立进行，不影响排名和置信度，也不会延迟检测结果。很多模型共用同一种分词器。
- **网页连接方式** — 公网 API 请求默认经本站代理转发。选择“自动”后，浏览器会尝试直连，如果跨域限制（CORS）不允许直连，就改走本站代理。也可以固定直连或使用自己[一键部署](https://lm.ikale.io/docs/deployment/worker)的 Cloudflare Worker。
- **数据维护** — `fpd sample`、`fpd enroll`、`fpd retrain` 依次完成采样、入库和离线重训。失败记录和旧尝试全部保留。

> [!IMPORTANT]
> **Dubias 只在参考库内给候选模型排序。** 即使实际模型不在库里，也可能有另一个模型排在第一。排名分数和置信度都无法证明模型身份。判断渠道是否可信时，请固定请求参数、重复多轮，并结合其他证据。使用前请阅读[免责声明](https://lm.ikale.io/docs/disclaimer)。

试试我们的新项目：[Monoize](https://github.com/Ikaleio/monoize/blob/master/README.zh-CN.md)，用户友好的 API 聚合网关。把几家 API 接到一起，给 Claude Code、Codex 用。

## 快速开始

### 网页

打开 [lm.ikale.io](https://lm.ikale.io)，选择手动或 API 模式。每条回答的有效整数个数至少为 80，还要达到题目要求数量的 55%。例如，题目要求写 300 个整数，至少要有 165 个有效整数。一两条有效回答就能看排名，三条都有效时才能计算置信度。在 API 模式下开启分词器探测后，页面会单独显示探测结果。

### 命令行

用 Node.js 或 Bun 直接运行，无需全局安装。

```sh
# Node.js ≥ 22
npx lmfpd@latest -b https://api.example.com/v1 -k sk-xxx -m gpt-6-astra

# Bun ≥ 1.5.0
bunx --bun lmfpd@latest -b https://api.example.com/v1 -k sk-xxx -m gpt-6-astra

# 本机 Codex CLI（无需 API Key）
npx lmfpd@latest --codex-cli -m gpt-6.2-sol -e low
```

Windows 下 Codex CLI 模式需用 `--codex-cli-path` 显式指定原生 `codex.exe`，不支持 npm 的 `.cmd` shim。

### SDK

各语言的 SDK 都能给已有回答评分，也可以直接检测 API 渠道。C# 使用 .NET 10，引用[本地项目](sdk/dotnet/README.md)后从本地加载参考数据。

```sh
npm install lmfpd-sdk                             # TypeScript（Node.js ≥ 22 / Bun ≥ 1.5.0）
cargo add lmfpd                                   # Rust
go get github.com/Ikaleio/dubias/sdk/go@latest    # Go ≥ 1.23
pip install lmfpd                                 # Python ≥ 3.10
```

```ts
import { loadDetector } from 'lmfpd-sdk'

const detector = await loadDetector()  // 首次下载约 7.3 MB 参考数据并缓存
const result = await detector.detect({
  baseUrl: 'https://api.example.com/v1', apiKey: process.env.API_KEY!, model: 'gpt-6-astra', api: 'chat_completions',
})
console.log(result.error ?? result.analysis!.prediction)
```

各语言的用法、参数和结果字段见 [SDK 文档](https://lm.ikale.io/docs/sdk)。

### 本地开发

```sh
bun install
bun run dev          # 同步数据并启动 Web 开发服务器（已接入 /api/proxy）
bun run dev:docs     # 启动文档开发服务器
bun run typecheck    # 网页、命令行与文档的 TypeScript 类型检查
bun run build        # 构建网站和文档到 web/dist
bun run build:cli    # 打包 npm CLI 到 dist/fpd
bun run fpd --help   # 在仓库内直接运行 CLI
bun run sdk:check    # 用共享测试数据依次检查各语言的 SDK
```

## 文档

完整文档位于 [lm.ikale.io/docs](https://lm.ikale.io/docs/)，源文件在 [`docs/content/docs/`](./docs/content/docs/)。

| 章节 | 内容 |
| --- | --- |
| [网页检测](https://lm.ikale.io/docs/web) | 取样方式、API 配置、结果解读、分词器探测、连接方式 |
| [命令行](https://lm.ikale.io/docs/cli) | 检测、可选的分词器探测、采样与续采、入库与重训 |
| [SDK](https://lm.ikale.io/docs/sdk) | TypeScript、Rust、Go、Python、C# 的安装、评分与在线检测、参考数据缓存、API |
| [原理](https://lm.ikale.io/docs/principles) | 挑战与特征、排名、置信度校准、分词器探测 |
| [部署](https://lm.ikale.io/docs/deployment) | Cloudflare Pages、GitHub Pages、Vercel、自建 Worker 代理 |
| [参考](https://lm.ikale.io/docs/reference/data) | 数据文件与样本归档、代理 API |
| [开发](https://lm.ikale.io/docs/development) | 项目结构、提交前检查、发布 |

## 致谢

感谢 [xqy2006/ModelTrace](https://github.com/xqy2006/ModelTrace) 提供了算法思路参考和部分原始数据。

## 许可证

[MIT](./LICENSE)
