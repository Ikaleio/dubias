<div align="center">

**English** · [简体中文](./README.zh-CN.md) · [Русский](./README.ru.md) · [日本語](./README.ja.md)

<img src="./web/public/branding/logo.png" alt="Dubias" width="512" height="512" />

# Dubias

**Fingerprint the language model behind an API with a few hundred integers**

[![npm](https://img.shields.io/npm/v/lmfpd?logo=npm&label=lmfpd&color=cb3837)](https://www.npmjs.com/package/lmfpd)
[![npm SDK](https://img.shields.io/npm/v/lmfpd-sdk?logo=npm&label=lmfpd-sdk&color=cb3837)](https://www.npmjs.com/package/lmfpd-sdk)
[![crates.io](https://img.shields.io/crates/v/lmfpd?logo=rust&label=crates.io)](https://crates.io/crates/lmfpd)
[![PyPI](https://img.shields.io/pypi/v/lmfpd?logo=pypi&logoColor=white&label=PyPI)](https://pypi.org/project/lmfpd/)
[![Web](https://img.shields.io/badge/Web-lm.ikale.io-0ea5e9)](https://lm.ikale.io)
[![Docs](https://img.shields.io/badge/Docs-lm.ikale.io%2Fdocs-6366f1)](https://lm.ikale.io/docs/en)
[![Bun](https://img.shields.io/badge/Bun-1.5.0-000?logo=bun)](https://bun.sh)
[![License](https://img.shields.io/badge/license-MIT-22c55e)](./LICENSE)

[Web detector](https://lm.ikale.io) · [Docs](https://lm.ikale.io/docs/en) · [Quick start](#quick-start) · [Command line](https://lm.ikale.io/docs/en/cli) · [SDK](https://lm.ikale.io/docs/en/sdk) · [How it works](https://lm.ikale.io/docs/en/principles)

</div>

---

## Introduction

An API provider may advertise one model and route your requests to another. Dubias asks the model to list about 300 integers from 1 to 355, picking whatever comes to mind. Even when asked to choose at random, each model tends to favor certain numbers, ranges, and final digits. Dubias compares that pattern with the fingerprints in its reference library and ranks the closest matches.

- **Web, CLI, and SDKs** — Paste replies into the [web detector](https://lm.ikale.io) or let it query an API. The `fpd` CLI supports live progress, multiple rounds, and JSON output. The [SDKs](https://lm.ikale.io/docs/en/sdk) let you score replies or query an API from TypeScript, Rust, Go, Python, or C# using the same scoring method as the CLI.
- **API support** — Dubias supports OpenAI Responses, Chat Completions, and Anthropic Messages. It streams responses over SSE by default.
- **Reference library** — Browse and export samples from GPT, Claude, Gemini, Grok, Qwen, DeepSeek, and other model families on the website.
- **Optional tokenizer probe** — Enable “Tokenizer probe” in the web API settings or pass `--tokenizer` to the CLI. Dubias sends about 12 extra short requests and uses the token counts in `usage` to check whether the tokenizer matches the one expected for the model you named. The probe is off by default. The ranking and confidence estimates are independent of the probe and appear without waiting for it. Many models share a tokenizer.
- **Web connections** — Public API requests go through the site's proxy by default. Auto mode tries a direct connection and falls back to the proxy if CORS blocks it. You can also select Direct or [deploy your own Cloudflare Worker](https://lm.ikale.io/docs/en/deployment/worker).
- **Reference data** — Use `fpd sample` to collect replies, `fpd enroll` to add them to the library, and `fpd retrain` to retrain the detector offline. The collection history includes failed and superseded attempts.

> [!IMPORTANT]
> **Dubias ranks only the models in its reference library.** If the actual model is missing, another model can still rank first. Neither the score nor the confidence proves which model answered. Run several rounds with the same request settings and compare the results with other evidence. Read the [disclaimer](https://lm.ikale.io/docs/en/disclaimer) before use.

Try our new project: [Monoize](https://github.com/Ikaleio/monoize), a friendly, self-hosted LLM gateway. Use all your API providers in Claude Code and Codex.

## Quick start

### Website

Open [lm.ikale.io](https://lm.ikale.io) and choose Manual or API mode. Each reply must contain at least 80 valid integers and cover at least 55% of the requested count. For example, a prompt asking for 300 integers requires at least 165. With one or two valid replies you can see the ranking. All three are needed for confidence estimates. API mode shows tokenizer probe results separately when enabled.

### Command line

Run the CLI with Node.js or Bun without installing it globally.

```sh
# Node.js 22 or later
npx lmfpd@latest -b https://api.example.com/v1 -k sk-xxx -m gpt-6-astra

# Bun 1.5.0 or later
bunx --bun lmfpd@latest -b https://api.example.com/v1 -k sk-xxx -m gpt-6-astra

# Local Codex CLI, without an API key
npx lmfpd@latest --codex-cli -m gpt-6.2-sol -e low
```

For Codex CLI mode on Windows, use `--codex-cli-path` to specify the path to the native `codex.exe`. The npm `.cmd` shim is unsupported.

### SDKs

All SDKs let you score existing replies or check an API. For C# on .NET 10, reference the [SDK project](sdk/dotnet/README.md) and load the local data.

```sh
npm install lmfpd-sdk                             # TypeScript (Node.js 22+ or Bun 1.5.0+)
cargo add lmfpd                                   # Rust
go get github.com/Ikaleio/dubias/sdk/go@latest    # Go 1.23+
pip install lmfpd                                 # Python 3.10+
```

```ts
import { loadDetector } from 'lmfpd-sdk'

const detector = await loadDetector()  // The first load downloads about 7.3 MB of reference data and caches it
const result = await detector.detect({
  baseUrl: 'https://api.example.com/v1', apiKey: process.env.API_KEY!, model: 'gpt-6-astra', api: 'chat_completions',
})
console.log(result.error ?? result.analysis!.prediction)
```

See the [SDK docs](https://lm.ikale.io/docs/en/sdk) for examples in each language, parameters, and result fields.

### Local development

```sh
bun install
bun run dev          # Sync data and start the web dev server (includes /api/proxy)
bun run dev:docs     # Start the docs dev server
bun run typecheck    # Type-check the website, CLI, and docs
bun run build        # Build the website and the docs into web/dist
bun run build:cli    # Pack the npm CLI into dist/fpd
bun run fpd --help   # Run the CLI from the repository
bun run sdk:check    # Check all SDKs against the shared fixtures
```

## Documentation

Read the [full documentation](https://lm.ikale.io/docs/en) or browse the [source files](./docs/content/docs/).

| Section | Contents |
| --- | --- |
| [Website](https://lm.ikale.io/docs/en/web) | Sampling modes, API configuration, reading results, tokenizer probe, connection modes |
| [Command line](https://lm.ikale.io/docs/en/cli) | Detection, the optional tokenizer probe, sampling and resuming, enrollment and retraining |
| [SDK](https://lm.ikale.io/docs/en/sdk) | Installing the TypeScript, Rust, Go, Python, and C# SDKs, scoring and live detection, reference data caching, API |
| [How it works](https://lm.ikale.io/docs/en/principles) | Challenges and features, ranking, confidence calibration, the tokenizer probe |
| [Deployment](https://lm.ikale.io/docs/en/deployment) | Cloudflare Pages, GitHub Pages, Vercel, a self-deployed Worker proxy |
| [Reference](https://lm.ikale.io/docs/en/reference/data) | Data files and sample archives, proxy API |
| [Development](https://lm.ikale.io/docs/en/development) | Project structure, checks, and releases |

## Acknowledgements

Thanks to [xqy2006/ModelTrace](https://github.com/xqy2006/ModelTrace) for the algorithmic ideas and part of the original data.

## License

[MIT](./LICENSE)
