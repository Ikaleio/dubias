<div align="center">

[English](./README.md) · [简体中文](./README.zh-CN.md) · [Русский](./README.ru.md) · **日本語**

<img src="./web/public/branding/logo.png" alt="Dubias" width="512" height="512" />

# Dubias

**数百個の整数の選び方から、API の背後にある言語モデルを推定します**

[![npm](https://img.shields.io/npm/v/lmfpd?logo=npm&label=lmfpd&color=cb3837)](https://www.npmjs.com/package/lmfpd)
[![npm SDK](https://img.shields.io/npm/v/lmfpd-sdk?logo=npm&label=lmfpd-sdk&color=cb3837)](https://www.npmjs.com/package/lmfpd-sdk)
[![crates.io](https://img.shields.io/crates/v/lmfpd?logo=rust&label=crates.io)](https://crates.io/crates/lmfpd)
[![PyPI](https://img.shields.io/pypi/v/lmfpd?logo=pypi&logoColor=white&label=PyPI)](https://pypi.org/project/lmfpd/)
[![Web](https://img.shields.io/badge/Web-lm.ikale.io-0ea5e9)](https://lm.ikale.io)
[![Docs](https://img.shields.io/badge/Docs-lm.ikale.io%2Fdocs-6366f1)](https://lm.ikale.io/docs/en)
[![Bun](https://img.shields.io/badge/Bun-1.5.0-000?logo=bun)](https://bun.sh)
[![License](https://img.shields.io/badge/license-MIT-22c55e)](./LICENSE)

[ウェブで検出](https://lm.ikale.io) · [ドキュメント](https://lm.ikale.io/docs/en) · [クイックスタート](#クイックスタート) · [コマンドライン](https://lm.ikale.io/docs/en/cli) · [SDK](https://lm.ikale.io/docs/en/sdk) · [検出の仕組み](https://lm.ikale.io/docs/en/principles)

</div>

---

## Dubias とは

API の中継サービスやサードパーティのプロバイダーでは、案内されているモデルと実際に応答するモデルが異なることがあります。Dubias はモデルに、1 から 355 までの整数を思いつくままに約 300 個挙げてもらいます。言語モデルが「ランダム」に選ぶ数には偏りがあり、よく選ぶ値や範囲、末尾の数字にはモデルごとに一貫した傾向が見られます。Dubias はこの傾向を「指紋」としてサンプルライブラリと照合し、特徴が近い順に候補を表示します。

- **ウェブ、CLI、SDK** — [ウェブ版](https://lm.ikale.io)では、手元の回答を貼り付けることも、API にリクエストを送ることもできます。コマンドラインツール `fpd` は、進捗のリアルタイム表示、複数回の検出、JSON 出力に対応しています。[SDK](https://lm.ikale.io/docs/en/sdk) を使えば、TypeScript、Rust、Go、Python、C# から、CLI と同じ方法で回答を採点したり、API 経由でモデルを検出したりできます。
- **対応プロトコル** — OpenAI Responses、Chat Completions、Anthropic Messages に対応しています。デフォルトでは SSE で応答をストリーミングします。
- **サンプルライブラリ** — GPT、Claude、Gemini、Grok、Qwen、DeepSeek などのモデルの回答例をウェブ版で閲覧・エクスポートできます。
- **トークナイザー探査** — デフォルトではオフです。ウェブ版の API 設定で「トークナイザー探査」をオンにするか、CLI で `--tokenizer` を指定すると、短いリクエストを約 12 件追加で送信します。API のレスポンスに含まれる `usage` のトークン数から、実際に使われているトークナイザーが指定したモデルのものと一致するかを調べます。探査の完了を待たずに検出結果が表示され、探査結果が順位や信頼度に影響することもありません。複数のモデルが同じトークナイザーを使うこともあります。
- **ウェブ版の接続方式** — 公開 API へのリクエストは、デフォルトで本サイトのプロキシを経由します。「自動」ではブラウザから直接接続を試み、CORS の制約で接続できない場合はプロキシに切り替えます。「直接接続」に固定するほか、[自分でデプロイした Cloudflare Worker](https://lm.ikale.io/docs/en/deployment/worker) も使えます。
- **データの管理** — `fpd sample` で回答を収集し、`fpd enroll` でライブラリに登録して、`fpd retrain` で検出器をオフラインで再学習します。失敗した試行も含め、過去の記録はすべて残ります。

> [!IMPORTANT]
> **順位はライブラリに登録されたモデルの中での相対評価です。** 実際に応答したモデルが未登録でも、別のモデルが 1 位になることがあります。スコアや信頼度だけでは、どのモデルが応答したかを断定できません。同じリクエスト設定で何度か試し、ほかの情報と合わせて判断してください。ご利用の前に[免責事項](https://lm.ikale.io/docs/en/disclaimer)をご確認ください。

新しいプロジェクトもどうぞ：[Monoize](https://github.com/Ikaleio/monoize) は、セルフホストできる使いやすい LLM ゲートウェイです。複数の API をまとめて、Claude Code や Codex から使えます。

## クイックスタート

### ウェブ版

[lm.ikale.io](https://lm.ikale.io) を開き、「手動」または「API」を選びます。各回答には、プロンプトで指定した個数の 55% 以上、かつ最低 80 個の有効な整数が必要です。たとえば、300 個を求めるプロンプトなら 165 個以上です。有効な回答が 1～2 件でも順位は表示できます。信頼度の算出には 3 件すべてが必要です。API モードでトークナイザー探査を有効にすると、探査結果が別に表示されます。

### コマンドライン

Node.js または Bun から、グローバルインストールなしで実行できます。

```sh
# Node.js 22 以降
npx lmfpd@latest -b https://api.example.com/v1 -k sk-xxx -m gpt-6-astra

# Bun 1.5.0 以降
bunx --bun lmfpd@latest -b https://api.example.com/v1 -k sk-xxx -m gpt-6-astra

# ローカルの Codex CLI を使用（API キー不要）
npx lmfpd@latest --codex-cli -m gpt-6.2-sol -e low
```

Windows で Codex CLI を使う場合は、`--codex-cli-path` で `codex.exe` 本体のパスを指定してください。npm が作成する `.cmd` ラッパーは使用できません。

### SDK

どの言語の SDK でも、手元の回答を採点したり、API にリクエストを送ってモデルを検出したりできます。C#（.NET 10）では [SDK プロジェクト](sdk/dotnet/README.md)を参照し、ローカルのデータを読み込みます。

```sh
npm install lmfpd-sdk                             # TypeScript (Node.js 22+ または Bun 1.5.0+)
cargo add lmfpd                                   # Rust
go get github.com/Ikaleio/dubias/sdk/go@latest    # Go 1.23+
pip install lmfpd                                 # Python 3.10+
```

```ts
import { loadDetector } from 'lmfpd-sdk'

const detector = await loadDetector()  // 初回は約 7.3 MB の参照データをダウンロードしてキャッシュします
const result = await detector.detect({
  baseUrl: 'https://api.example.com/v1', apiKey: process.env.API_KEY!, model: 'gpt-6-astra', api: 'chat_completions',
})
console.log(result.error ?? result.analysis!.prediction)
```

言語ごとの使用例、パラメーター、結果の各フィールドは [SDK ドキュメント](https://lm.ikale.io/docs/en/sdk)をご覧ください。

### ローカル開発

```sh
bun install
bun run dev          # データを同期し、ウェブ版の開発サーバーを起動（/api/proxy 対応）
bun run dev:docs     # ドキュメントの開発サーバーを起動
bun run typecheck    # ウェブ版、CLI、ドキュメントの型をチェック
bun run build        # ウェブ版とドキュメントをビルドして web/dist に出力
bun run build:cli    # npm 配布用の CLI を dist/fpd に出力
bun run fpd --help   # リポジトリから直接 CLI を実行
bun run sdk:check    # 共通のテストデータで 各言語の SDK を検証
```

## ドキュメント

ドキュメントは[英語](https://lm.ikale.io/docs/en)と[中国語](https://lm.ikale.io/docs/)で公開しています。[ソースファイル](./docs/content/docs/)もこのリポジトリにあります。

| セクション | 内容 |
| --- | --- |
| [ウェブ版](https://lm.ikale.io/docs/en/web) | 回答の収集方法、API 設定、結果の見方、トークナイザー探査、接続方式 |
| [コマンドライン](https://lm.ikale.io/docs/en/cli) | モデルの検出、トークナイザー探査、サンプリングと再開、ライブラリへの登録、再学習 |
| [SDK](https://lm.ikale.io/docs/en/sdk) | TypeScript、Rust、Go、Python、C# でのインストール、回答の採点と API 経由の検出、参照データのキャッシュ、API |
| [検出の仕組み](https://lm.ikale.io/docs/en/principles) | プロンプトと特徴量、順位付け、信頼度の較正、トークナイザー探査 |
| [デプロイ](https://lm.ikale.io/docs/en/deployment) | Cloudflare Pages、GitHub Pages、Vercel、独自の Worker プロキシ |
| [リファレンス](https://lm.ikale.io/docs/en/reference/data) | データファイル、サンプルのアーカイブ、プロキシ API |
| [開発](https://lm.ikale.io/docs/en/development) | プロジェクト構成、変更前のチェック、リリース |

## 謝辞

アルゴリズムの着想と元データの一部を提供してくださった [xqy2006/ModelTrace](https://github.com/xqy2006/ModelTrace) に感謝します。

## ライセンス

[MIT](./LICENSE)
