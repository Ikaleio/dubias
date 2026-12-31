# 产品 monorepo

- 使用 Bun 管理依赖并运行 TypeScript。CLI 使用 Bun + TypeScript。
- `web/` 只提供检测和只读参考库页面；采样在 `cli/`，算法在 `shared/`，数据在 `data/`，固定评估集在 `holdout/`。
- 产品构建不得依赖本目录之外的文件。配置、锁文件和部署入口放在本目录。
- 不新增测试文件，除非用户明确要求。变更后运行 `bun run typecheck` 和 `bun run build`。
- 界面改动遵守 `web/design.md`；编写或修改 design.md、按它实现或审查页面时，使用 `.agents/skills/ikadesign3/` 的 `ikadesign3` skill。design.md 只写呈现方式，功能、字段和阈值留在代码与文档页。
- 文档站在 `docs/`（Fumadocs），内容在 `docs/content/docs/`，每页有中文 `页面.mdx` 与英文 `页面.en.mdx`；代理 API 参考页由 `worker/openapi.json` 生成，改了它要同步 `docs/content/openapi.zh.json` 里的中文，再运行 `bun run --cwd docs openapi`。用户可见的功能或数据变更同步更新两种语言的页面；README 只保留概览和文档入口。
- 文档写给来查自己 API 的用户看。每句话都要能影响他下一步怎么做，内部架构、实现背景和界面上一眼可见的事不写；结果能信到什么程度只在 `results.mdx` 讲。不用翻译腔、推销腔，不刻意抖包袱。事实以代码为准。
- 参考库模型标签的数字版本使用小数点（如 `claude-opus-5.5`），不要写成 `claude-opus-5-5`；`claude-haiku-4-5-20251001` 的展示/参考标签固定为 `claude-haiku-4.5`。API 请求型号和原始采样证据保持上游原值。
- 只有用户要求采集或检测上游时才请求模型 API。入库请求包含该模型的固定评估和下述跨推理档位验收。
- `holdout/` 只用于评估，不得进入参考库、模型中心或校准。采样和评估都保留失败与旧尝试，不按识别结果挑选回答。

## 算法与 SDK 同步

- **修改检测算法时，必须在同一次变更里同步全部 SDK**，包括 TypeScript（`sdk/ts`，复用 `shared/`）、Rust（`sdk/rust`）、Go（`sdk/go`）、Python（`sdk/python`）和 C#（`sdk/dotnet`）。只改一个阈值也要逐个核对。合并 SDK 的 PR 前，检查分支创建后 `main` 上的算法改动是否都已同步。
- 修改评分代码后运行 `bun run holdout:evaluate`，查看 `holdout/report/latest.md` 的覆盖率、识别结果和与上次报告的变化。改动重排内核时，先运行 `bun sdk/scripts/build-rerank.ts` 更新共享 Wasm。
- 运行 `bun run sdk:generate` 和 `bun run sdk:check`，提交更新的派生文件。用触发本次改动的样本在各 SDK 离线回放，核对是否给出排名、候选顺序和置信度。现有一致性检查通过仍可能漏掉阈值附近的差异。

## 入库工作流

下文以新模型 `<label>` 为例，`<batch>` 是批次目录名，格式为 `<label>-<渠道>-<推理档位>-<日期>`，如 `minimax-m4-openrouter-minimax-low-20261204`。API Key 只放环境变量。

1. **采样参考批次**。把批次写到 `data/collections/<batch>/`。这个目录已被 Git 忽略，归档包解压后也恢复到这个路径：

   ```sh
   bun run sample --baseurl … --api … --model … --label <label> --family … --family-name … \
     --channel … --response-model … --effort … --output-dir data/collections/<batch>
   ```

   - GPT 用 `--api responses`，Claude 用 `--api message`，其他模型沿用同族已有批次的协议。
   - 未指定推理档位时，参考批次优先用该渠道支持的最低思考档。无法调档时沿用默认设置，记录实际请求参数。
   - Google 模型走 OpenRouter 的 Google Vertex，优先 `--channel openrouter/google-vertex/us`，并关闭回退；该路由不可用时换用其他 Vertex 路由，记录实际路由。用户指定渠道时以指定为准。
   - 36 道固定挑战必须全部成功。失败的题用 `--resume` 续采；逐题改提示词、改推理强度或采用截断回答，见 `docs/content/docs/cli/sampling.mdx`。
2. **入库**。先运行 `bun run enroll data/collections/<batch> --dry-run` 核对数量，再去掉 `--dry-run` 正式写入。入库会更新 `data/unified_reference.jsonl`，并用同一套 TypeScript 建库代码重建 `data/unified_bank.json`，不需要另外建库。
3. **重训**：`bun run retrain --data-dir ./data`。进度输出里的 `METRICS` 行记录嵌套留出的 Top-1、τ、NLL、ECE 和 AUC，写发布说明时要用到。
4. **评估旧评估组**：`bun run holdout:evaluate`。此时评估回答还没变，报告会按相同回答对比入库前后，列出哪些旧组的第一候选变了。这就是旧评估组的前后变化，记下来。
5. **采集新模型的固定评估组**。沿用固定挑战，两组各三条，渠道和推理参数与参考批次一致：
   - OpenRouter 模型：`HOLDOUT_MODEL=<label> OPENROUTER_API_KEY=… bun run holdout:collect`。目标型号、固定路由和推理档位都从参考批次自动推出。
   - 其他渠道：先在 `holdout/manifest.json` 的 `models` 里为它加一个目标，字段有 `label`、`api_model`、`canonical_slug`、`family`、`format`、`source_kind: "original-channel"`、`endpoint`（完整请求地址）、`source_channel`（与参考批次的渠道一致）、`trust_basis`，需要时再加 `reasoning_override: {"effort": …}`。然后运行 `HOLDOUT_MODEL=<label> HOLDOUT_API_KEY=… bun run holdout:collect`。
   - 失败的题加 `--retry-failed` 重采。
6. **再评估并做跨推理档位验收**。运行 `bun run holdout:evaluate`，核对 `holdout/report/latest.md` 中新模型两组的结果。每次入库都按下文用同一版检测器做换档对照，再发布证据。
7. **发布原始证据**。在本目录打包：

   ```sh
   tar --zstd -cf <batch>.tar.zst data/collections/<batch>
   tar --zstd -cf holdout-<label>.tar.zst holdout/raw-traces
   shasum -a 256 <batch>.tar.zst holdout-<label>.tar.zst
   ```

   维护者用 `gh release create <batch> <batch>.tar.zst holdout-<label>.tar.zst -R Ikaleio/dubias-collections` 发布。从公开链接下载核对 SHA-256 后，删除本地的 `data/collections/<batch>/` 和 `holdout/raw-traces/`。

   **第三方样本只收可信采样工作流签名的批次，不分模型。** 本地采集、中转站采集或自行打包的样本一律不入库。按 `docs/content/docs/cli/attested-review.mdx` 验签、入库和发布，签名原包就是证据，不另打上面两个包。贡献流程默认只对 GPT 采对照档，其他模型缺对照档时，跨推理档位验收标为未采集。
8. **更新批次列表**。归档包发布后运行 `bun run --cwd docs batches`，它按 GitHub 的发布记录重写 `docs/content/batches.json`，文档「参考数据」页的批次表随之更新。以下内容写进该批次的 GitHub 发布说明和入库 PR：
   - 模型、请求型号、协议、渠道和推理参数；
   - 回答数，失败、截断和采用的情况；
   - 旧评估组的前后变化、新模型的识别结果、跨档对照的档位、覆盖组数与结论（含缺组或无法验收的原因），以及重训指标。

   重训后同步更新中英文页面里引用的数字：`results.mdx` 的「75% 以上有多准」，`principles/ranking.mdx` 的检测器日期、τ 和固定评估成绩。
9. **检查并提交**。运行 `bun run sdk:generate`（数据变了，SDK 一致性测试数据要跟着更新），再运行 `bun run typecheck`、`bun run build`、`bun run sdk:check`。
   - 提交的文件：`data/` 下的参考、建库和检测器文件，`holdout/manifest.json`、`holdout/samples.jsonl`、`holdout/report/`，`sdk/conformance/`，以及文档。
   - 提交信息写成 `feat(data): enroll <Model> from <渠道>`。PR 里写明旧评估组的变化和新模型的识别结果。

已有模型换渠道时，重采它的评估组：先在 `holdout/manifest.json` 里把该目标的 `provider_override` 设为只用一个供应商（`only` 只写一项）、`allow_fallbacks: false`，再运行 `HOLDOUT_MODEL=<label> bun run holdout:collect --resample`。旧尝试保留，评估只取本轮第一条合格回答。只改个别题的推理档位时，在 `reasoning_revisions` 里记录样本 ID 和从第几次尝试开始生效。

## 第三方采样模板

贡献者用公开模板 `Ikaleio/dubias-sampling` 建自己的仓库。它的 `.github/workflows/sample.yml` 锁定本仓库 `main` 上的一个提交，不会跟着 `main` 变。

- 以下改动合进 `main` 后，把模板里 `uses:` 的提交号换成新的：修了影响贡献者的问题，加了平台或厂商，换了参考题或固定评估组。工作流的输入或 Secret 变了，模板里的对应项一起改。只更新数据、网站或检测算法不用动模板。
- 模板用过的提交必须留在 `main` 的历史里，否则验签会拒收，所以不要用 squash 或 rebase 合并采样流程的改动。

## 跨推理档位验收

- **冻结基线**。记录参考库、派生库和检测器的 SHA-256，复用第 5 步的入库档回答。对照档用同一请求型号、协议、供应商和固定评估原题，关闭回退，只改推理档位。对照档的输出上限放到 64000 token，模型自己的上限更低时取更低的，注明差异。核对回包型号、供应商和实际请求参数。
- **预先定好档位和预算**。对照用该渠道支持的最高思考档（Mistral 5 用 `max`），Claude 支持 `xhigh` 时用 `xhigh`。入库档已是目标档时，改与最低思考档比较。只有一档则标为不适用。通常跑两组各三题，每题失败最多补一次。Claude 等高价模型只跑第 1 组，每款额外 3 次请求，不重试，注明仅做单组检查。用户指定的档位和预算优先。
- **隔离证据**。对照档单独保存计划、逐次请求、回包、失败和费用，按固定样本 ID 配对，随评估证据归档。不要用 `--resample` 覆盖基线。每题只取首条合格回答，所有验收回答都排除在建库、重训和校准之外。
- **逐组比较**。用同一份冻结检测器重放两档，报告真值排名、闭集置信度、领先分差和到自身参考的距离。分差用真值排名分减去最高的其他候选分。距离按排名器近邻分支，逐题取到同型号最近 7 条参考的平方距离均值，再对组内三题取平均。分开列出采集失败、缺组、完整组无法排名和误判。只有完整配对才能比较，预算用尽就报告缺口。
- **处理异常**。首选翻转、完整组无法排名，或多组同时出现领先分差缩小且自身距离增大时，先用预算内的另一组独立题复核。稳定复现后再考虑另采该档的参考批次，不能拿验收回答补库。补采重训后重放旧评估组和两档对照，记录改善与回归。
