<div align="center">

[English](./README.md) · [简体中文](./README.zh-CN.md) · **Русский** · [日本語](./README.ja.md)

<img src="./web/public/branding/logo.png" alt="Dubias" width="512" height="512" />

# Dubias

**Узнайте по нескольким сотням чисел, какая языковая модель отвечает на запросы к API**

[![npm](https://img.shields.io/npm/v/lmfpd?logo=npm&label=lmfpd&color=cb3837)](https://www.npmjs.com/package/lmfpd)
[![npm SDK](https://img.shields.io/npm/v/lmfpd-sdk?logo=npm&label=lmfpd-sdk&color=cb3837)](https://www.npmjs.com/package/lmfpd-sdk)
[![crates.io](https://img.shields.io/crates/v/lmfpd?logo=rust&label=crates.io)](https://crates.io/crates/lmfpd)
[![PyPI](https://img.shields.io/pypi/v/lmfpd?logo=pypi&logoColor=white&label=PyPI)](https://pypi.org/project/lmfpd/)
[![Web](https://img.shields.io/badge/Web-lm.ikale.io-0ea5e9)](https://lm.ikale.io)
[![Docs](https://img.shields.io/badge/Docs-lm.ikale.io%2Fdocs-6366f1)](https://lm.ikale.io/docs/en)
[![Bun](https://img.shields.io/badge/Bun-1.5.0-000?logo=bun)](https://bun.sh)
[![License](https://img.shields.io/badge/license-MIT-22c55e)](./LICENSE)

[Веб-детектор](https://lm.ikale.io) · [Документация](https://lm.ikale.io/docs/en) · [Быстрый старт](#быстрый-старт) · [Командная строка](https://lm.ikale.io/docs/en/cli) · [SDK](https://lm.ikale.io/docs/en/sdk) · [Как это работает](https://lm.ikale.io/docs/en/principles)

</div>

---

## Введение

Провайдер может заявлять, что предоставляет доступ к одной модели, а на деле направлять запросы другой. Dubias просит модель назвать около 300 целых чисел от 1 до 355 — первых, которые придут в голову. Языковые модели выбирают числа неравномерно. У каждой модели есть устойчивые предпочтения — одни числа, диапазоны и последние цифры встречаются в её ответах чаще других. Dubias сравнивает этот числовой отпечаток с образцами из библиотеки и ранжирует модели по сходству.

- **Сайт, командная строка и SDK** — На [сайте](https://lm.ikale.io) можно вставить готовые ответы или отправить запросы к API. Утилита `fpd` показывает ход проверки в терминале, поддерживает несколько раундов и вывод в формате JSON. С помощью [SDK](https://lm.ikale.io/docs/en/sdk) для TypeScript, Rust, Go, Python и C# можно оценить готовые ответы или проверить API. Метод оценки тот же, что и в CLI.
- **Протоколы API** — Поддерживаются OpenAI Responses, Chat Completions и Anthropic Messages. По умолчанию ответы передаются потоком по SSE.
- **Библиотека образцов** — На сайте можно просматривать и экспортировать образцы ответов моделей из семейств GPT, Claude, Gemini, Grok, Qwen, DeepSeek и других.
- **Проверка токенизатора** — По умолчанию отключена. Включите «Проверку токенизатора» в настройках API на сайте или добавьте флаг `--tokenizer` в командной строке. Dubias отправит ещё около 12 коротких запросов и по числу токенов в поле `usage` проверит, соответствует ли токенизатор заявленной модели. Проверка идёт параллельно, не задерживает выдачу результатов и не влияет на рейтинг и оценку уверенности. Многие модели используют один и тот же токенизатор.
- **Подключение на сайте** — По умолчанию запросы к общедоступным API идут через прокси сайта. В режиме «Авто» браузер подключается напрямую, а если этому мешают ограничения CORS, переключается на прокси сайта. Можно также выбрать режим «Напрямую» или [развернуть собственный Cloudflare Worker](https://lm.ikale.io/docs/en/deployment/worker).
- **Обновление данных** — Команда `fpd sample` собирает образцы, `fpd enroll` добавляет их в библиотеку, а `fpd retrain` переобучает детектор локально. В истории сохраняются все попытки, в том числе неудачные.

> [!IMPORTANT]
> **Dubias сравнивает ответы только с моделями из библиотеки.** Если нужной модели в ней нет, первое место всё равно может занять другая. Ни место в рейтинге, ни оценка уверенности не доказывают, какая модель ответила на запрос. Проведите несколько проверок с одинаковыми параметрами и сопоставьте результаты с другими данными. Перед началом работы прочитайте [условия использования](https://lm.ikale.io/docs/en/disclaimer).

Попробуйте наш новый проект: [Monoize](https://github.com/Ikaleio/monoize) — удобный шлюз для LLM на вашем сервере. Все ваши API-провайдеры в Claude Code и Codex.

## Быстрый старт

### Сайт

Откройте [lm.ikale.io](https://lm.ikale.io) и выберите режим «Вручную» или «API». В каждом ответе должно быть не менее 80 корректных целых чисел и не менее 55 % от запрошенного количества. Например, если в задании требуется 300 чисел, нужно хотя бы 165. Одного или двух корректных ответов достаточно для рейтинга. Для оценки уверенности нужны все три. Если в режиме API включена проверка токенизатора, её результат отображается отдельно.

### Командная строка

Запустите утилиту через Node.js или Bun без глобальной установки.

```sh
# Node.js 22 или новее
npx lmfpd@latest -b https://api.example.com/v1 -k sk-xxx -m gpt-6-astra

# Bun 1.5.0 или новее
bunx --bun lmfpd@latest -b https://api.example.com/v1 -k sk-xxx -m gpt-6-astra

# Локальный Codex CLI, без API-ключа
npx lmfpd@latest --codex-cli -m gpt-6.2-sol -e low
```

Чтобы использовать Codex CLI в Windows, укажите путь к исполняемому файлу `codex.exe` с помощью `--codex-cli-path`. Обёртки npm с расширением `.cmd` не поддерживаются.

### SDK

Все SDK позволяют оценивать готовые ответы и проверять модели через API. Для C# (.NET 10) добавьте ссылку на [проект SDK](sdk/dotnet/README.md) и загрузите данные с диска.

```sh
npm install lmfpd-sdk                             # TypeScript (Node.js 22+ или Bun 1.5.0+)
cargo add lmfpd                                   # Rust
go get github.com/Ikaleio/dubias/sdk/go@latest    # Go 1.23+
pip install lmfpd                                 # Python 3.10+
```

```ts
import { loadDetector } from 'lmfpd-sdk'

const detector = await loadDetector()  // При первом запуске SDK скачивает и кэширует около 7,3 МБ данных
const result = await detector.detect({
  baseUrl: 'https://api.example.com/v1', apiKey: process.env.API_KEY!, model: 'gpt-6-astra', api: 'chat_completions',
})
console.log(result.error ?? result.analysis!.prediction)
```

В [документации SDK](https://lm.ikale.io/docs/en/sdk) приведены примеры для каждого языка и описаны параметры и поля результата.

### Локальная разработка

```sh
bun install
bun run dev          # Синхронизировать данные и запустить dev-сервер сайта (с /api/proxy)
bun run dev:docs     # Запустить dev-сервер документации
bun run typecheck    # Проверить типы в коде сайта, CLI и документации
bun run build        # Собрать сайт и документацию в web/dist
bun run build:cli    # Собрать npm CLI в dist/fpd
bun run fpd --help   # Запустить CLI из репозитория
bun run sdk:check    # Проверить все SDK на одних и тех же данных
```

## Документация

Документация доступна [на английском](https://lm.ikale.io/docs/en) и [на китайском](https://lm.ikale.io/docs/). [Исходные файлы](./docs/content/docs/) хранятся в этом репозитории.

| Раздел | Содержание |
| --- | --- |
| [Сайт](https://lm.ikale.io/docs/en/web) | Способы получения ответов, настройки API, интерпретация результатов, проверка токенизатора, режимы подключения |
| [Командная строка](https://lm.ikale.io/docs/en/cli) | Определение модели, проверка токенизатора, сбор образцов и его возобновление, обновление библиотеки и переобучение |
| [SDK](https://lm.ikale.io/docs/en/sdk) | Установка SDK для TypeScript, Rust, Go, Python и C#, оценка ответов и проверка через API, кэширование справочных данных, API |
| [Как это работает](https://lm.ikale.io/docs/en/principles) | Задания и признаки, ранжирование, калибровка уверенности, проверка токенизатора |
| [Развёртывание](https://lm.ikale.io/docs/en/deployment) | Cloudflare Pages, GitHub Pages, Vercel, собственный прокси на Worker |
| [Справочник](https://lm.ikale.io/docs/en/reference/data) | Файлы данных и архивы образцов, API прокси |
| [Разработка](https://lm.ikale.io/docs/en/development) | Структура проекта, проверки перед коммитом, выпуск |

## Благодарности

Спасибо [xqy2006/ModelTrace](https://github.com/xqy2006/ModelTrace) за идеи, которые легли в основу алгоритма, и за часть исходных данных.

## Лицензия

[MIT](./LICENSE)
