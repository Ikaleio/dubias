<div align="center">

<img src="./web/public/branding/logo.png" alt="Dubias" width="512" height="512" />

# Dubias

**Определите большую языковую модель за API по нескольким сотням целых чисел, написанных наобум**

[简体中文](./README.md) · [English](./README.en.md) · Русский

[![npm](https://img.shields.io/npm/v/lmfpd?logo=npm&label=lmfpd&color=cb3837)](https://www.npmjs.com/package/lmfpd)
[![npm SDK](https://img.shields.io/npm/v/lmfpd-sdk?logo=npm&label=lmfpd-sdk&color=cb3837)](https://www.npmjs.com/package/lmfpd-sdk)
[![crates.io](https://img.shields.io/crates/v/lmfpd?logo=rust&label=crates.io)](https://crates.io/crates/lmfpd)
[![PyPI](https://img.shields.io/pypi/v/lmfpd?logo=pypi&logoColor=white&label=PyPI)](https://pypi.org/project/lmfpd/)
[![Web](https://img.shields.io/badge/Web-lm.ikale.io-0ea5e9)](https://lm.ikale.io)
[![Docs](https://img.shields.io/badge/Docs-lm.ikale.io%2Fdocs-6366f1)](https://lm.ikale.io/docs/en)
[![Bun](https://img.shields.io/badge/Bun-1.4.4-000?logo=bun)](https://bun.sh)
[![License](https://img.shields.io/badge/license-MIT-22c55e)](./LICENSE)

[Веб-детектор](https://lm.ikale.io) · [Документация](https://lm.ikale.io/docs/en) · [Быстрый старт](#быстрый-старт) · [Командная строка](https://lm.ikale.io/docs/en/cli) · [SDK](https://lm.ikale.io/docs/en/sdk) · [Как это работает](https://lm.ikale.io/docs/en/principles)

</div>

---

## Введение

Посредник или сторонний провайдер может заявлять, что обслуживает одну модель, а на деле отдавать другую. Dubias проверяет это задачей без смыслового содержания: модель пишет около 300 целых чисел от 1 до 355, каждое — по первому побуждению. «Случайные» числа, которые пишет языковая модель, не равномерны. У каждой модели относительно устойчивые предпочтения по значениям, диапазонам и последним цифрам. Детектор сравнивает это распределение со справочной библиотекой и ранжирует ближайших кандидатов.

- **Три входа**: [сайт](https://lm.ikale.io) принимает вставленные ответы или обращается к API напрямую. Консольная утилита `fpd` показывает живой интерфейс в терминале и поддерживает несколько раундов и вывод в JSON. [SDK](https://lm.ikale.io/docs/en/sdk) позволяют программам на TypeScript, Rust, Go и Python оценивать ответы или проверять API-канал напрямую, с теми же результатами, что и CLI.
- **Три протокола**: OpenAI Responses, Chat Completions и Anthropic Messages. По умолчанию используется потоковая передача SSE.
- **Справочная библиотека**: охватывает распространённые семейства моделей — GPT, Claude, Gemini, Grok, Qwen, DeepSeek и другие. Страница библиотеки на сайте показывает её в режиме только для чтения и умеет экспортировать.
- **Проверка токенизатора (необязательно, по умолчанию выключена)**: включите «Проверку токенизатора» в настройках API на сайте или добавьте `--tokenizer` в командной строке. Тогда определение отправит ещё около 12 коротких запросов и по счётчикам токенов из `usage` в ответе API определит токенизатор на стороне API (правило, по которому модель режет текст на токены), а затем сверит его с указанной моделью. Результат справочный: ранжирование и уверенность вычисляются только по числовому отпечатку и не ждут проверки. Многие модели используют один токенизатор, поэтому совпадение токенизатора не доказывает идентичность модели.
- **Выбор подключения**: по умолчанию запросы идут через прокси этого сайта. Можно выбрать «Авто» — браузер обращается к API напрямую, если тот разрешает запросы со страниц, и переключается на прокси сайта, когда этому мешает ограничение CORS, — либо всегда использовать прямое подключение или Cloudflare Worker, который вы [разворачиваете в один клик](https://lm.ikale.io/docs/en/deployment/worker).
- **Прозрачное сопровождение данных**: `fpd sample`, `fpd enroll` и `fpd retrain` собирают образцы, добавляют их в библиотеку и переобучают детектор офлайн. Все сбои и прежние попытки сохраняются в записях.

> [!IMPORTANT]
> Результат — это **ранжирование замкнутого набора внутри справочной библиотеки**. Модель, которой нет в библиотеке, всё равно получит «ближайшего» кандидата. Оценки ранжирования и значения уверенности не доказывают идентичность. Чтобы судить о надёжности канала, зафиксируйте параметры запроса, повторите несколько раундов и используйте другие доказательства. Перед использованием прочитайте [дисклеймер](https://lm.ikale.io/docs/en/disclaimer).

## Быстрый старт

**Сайт**: откройте [lm.ikale.io](https://lm.ikale.io) и выберите ручной режим или режим API. В каждом ответе должно быть не меньше 80 корректных целых чисел; если все три ответа корректны, страница покажет ранжирование и уверенность для каждого кандидата. Если в режиме API включена проверка токенизатора, её результат показывается отдельно.

**Командная строка**: устанавливать ничего не нужно. Запускайте CLI через любой из рантаймов:

```sh
# Node.js 22 или новее
npx lmfpd@latest -b https://api.example.com/v1 -k sk-xxx -m gpt-6-astra

# Bun 1.4.4 или новее
bunx --bun lmfpd@latest -b https://api.example.com/v1 -k sk-xxx -m gpt-6-astra

# Локальный Codex CLI, без API-ключа
npx lmfpd@latest --codex-cli -m gpt-6.2-sol -e low
```

В Windows режим Codex CLI требует явно указать путь к нативному `codex.exe` через `--codex-cli-path`; npm-обёртки `.cmd` не поддерживаются.

**SDK**: оценивайте ответы или запускайте определение из своей программы. Во всех четырёх языках одинаковые возможности:

```sh
npm install lmfpd-sdk                                  # TypeScript (Node.js 22+ или Bun 1.4.4+)
cargo add lmfpd                                        # Rust
go get github.com/Ikaleio/dubias/sdk/go@latest    # Go 1.23+
pip install lmfpd                                      # Python 3.10+
```

```ts
import { loadDetector } from 'lmfpd-sdk'

const detector = await loadDetector()  // При первой загрузке скачивается около 3,6 МБ справочных данных, они кэшируются
const result = await detector.detect({
  baseUrl: 'https://api.example.com/v1', apiKey: process.env.API_KEY!, model: 'gpt-6-astra', api: 'chat_completions',
})
console.log(result.error ?? result.analysis!.prediction)
```

Использование каждого языка, параметры и поля результата — в [документации SDK](https://lm.ikale.io/docs/en/sdk).

**Локальная разработка**:

```sh
bun install
bun run dev          # Синхронизировать данные и запустить dev-сервер сайта (с /api/proxy)
bun run dev:docs     # Запустить dev-сервер документации
bun run typecheck    # Проверка типов сайта, CLI и документации
bun run build        # Собрать сайт и документацию в web/dist
bun run build:cli    # Собрать npm CLI в dist/fpd
bun run fpd --help   # Запустить CLI из репозитория
bun run sdk:check    # Сверить все четыре SDK с общими фикстурами
```

## Документация

Полная документация — на [lm.ikale.io/docs/en](https://lm.ikale.io/docs/en), исходники в [`docs/content/docs/`](./docs/content/docs/):

| Раздел | Содержание |
| --- | --- |
| [Сайт](https://lm.ikale.io/docs/en/web) | Режимы сбора, настройки API, чтение результатов, проверка токенизатора, режимы подключения |
| [Командная строка](https://lm.ikale.io/docs/en/cli) | Определение, необязательная проверка токенизатора, сбор и продолжение сбора, добавление в библиотеку и переобучение |
| [SDK](https://lm.ikale.io/docs/en/sdk) | Установка SDK для TypeScript, Rust, Go и Python, оценка и онлайн-определение, кэширование справочных данных, API |
| [Как это работает](https://lm.ikale.io/docs/en/principles) | Задания и признаки, ранжирование, калибровка уверенности, проверка токенизатора |
| [Развёртывание](https://lm.ikale.io/docs/en/deployment) | Cloudflare Pages, GitHub Pages, Vercel, собственный прокси на Worker |
| [Справочник](https://lm.ikale.io/docs/en/reference/data) | Файлы данных и журнал изменений, API прокси |
| [Разработка](https://lm.ikale.io/docs/en/development) | Структура проекта, спецификация дизайна, сборка и выпуск |

## Благодарности

Спасибо [xqy2006/ModelTrace](https://github.com/xqy2006/ModelTrace) за алгоритмические идеи и часть исходных данных.

## Лицензия

[MIT](./LICENSE)
