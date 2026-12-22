# Плагін Agent Squad

Запускайте фонових субагентів із будь-якого агента Cline SDK. Кожен субагент працює у власній сесії зі своїм провайдером, моделлю та системним промптом — це зручно для паралельної розвідки, планування, реалізації та рев'ю.

## Швидкий старт

```ts
import { ClineCore } from "@cline/core";

const cline = await ClineCore.create({ backendMode: "auto" });

await cline.start({
  config: {
    providerId: "cline",
    modelId: "anthropic/claude-sonnet-4.6",
    cwd: process.cwd(),
    enableTools: true,
    systemPrompt: "You are a coding assistant with access to subagents.",
    pluginPaths: ["./examples/plugins/agents-squad"],
  },
  prompt: "Use subagents to investigate and refactor this repo.",
  interactive: true,
});
```

Як шлях передавайте **директорію** плагіна. Завантажувач зчитує `package.json` та знаходить точки входу в полі `cline.plugins`.

## Інструменти

| Інструмент | Призначення |
|---|---|
| `start_subagent` | Запускає субагента у фоновому режимі та одразу повертає ідентифікатор сесії (session ID). |
| `message_subagent` | Надсилає додаткове повідомлення активному субагенту. |
| `get_subagent` | Перевіряє статус, результат роботи або помилку сесії субагента. |
| `list_agent_presets` | Виводить список вбудованих, глобальних та проєктних пресетів агентів. |
| `list_skills` / `get_skill` | Знаходить та завантажує інструкції навичок (skills). |
| `save_handoff` / `read_handoff` | Дозволяє обмінюватися текстом між субагентами в межах однієї розмови. |

`start_subagent` приймає параметри `preset` та/або `instructions`. Якщо `preset` не вказано, за замовчуванням використовується `phantom` (налаштовується через `CLINE_SUBAGENT_DEFAULT_PRESET`).

## Вбудовані агенти

| Агент | Модель | Роль |
|---|---|---|
| `phantom` | `google/gemini-3-flash-preview` | Швидка розвідка кодової бази — складає карту структури, виявляє домовленості (conventions), ніколи не вносить змін у код. |
| `oracle` | `anthropic/claude-opus-4.6` | Принципове планування — ставить під сумнів припущення та створює готові до виконання плани. |
| `anvil` | `anthropic/claude-opus-4.6` | Точкова реалізація — читає перед записом, не виходить за межі завдання, звітує про точні зміни (diffs). |
| `inquisitor` | `openai/gpt-5.5` | Критичне рев'ю (adversarial review) — знаходить баги та ранжує виявлені проблеми за рівнем критичності. |

### Типова оркестрація

```
parent → start_subagent(preset: "phantom", task: "Map the auth module")
       → phantom: save_handoff("auth/recon.md", ...)
       → start_subagent(preset: "oracle", task: "Plan refactor from auth/recon.md")
       → oracle: save_handoff("auth/plan.md", ...)
       → start_subagent(preset: "anvil", task: "Execute auth/plan.md")
       → start_subagent(preset: "inquisitor", task: "Review anvil's changes")
```

## Власні агенти та навички

Помістіть файл Markdown із заголовком YAML (YAML frontmatter) в одну з наведених нижче директорій. Проєктні налаштування перевизначають глобальні, а глобальні — вбудовані (за полем `name`).

| Тип | Вбудовані | Глобальні | Проєктні |
|---|---|---|---|
| Агенти | `agents/` поруч з `index.ts` | `~/.cline/data/settings/agents/` | `<cwd>/.cline/agents/` |
| Навички | `skills/` поруч з `index.ts` | `~/.cline/data/settings/skills/` | `<cwd>/.cline/skills/` |

Файл агента:

```markdown
---
name: my-agent
description: Однорядковий опис, що відображається в list_agent_presets
providerId: cline
modelId: anthropic/claude-sonnet-4.6
cwd: ./src
maxIterations: 25
---

Ти спеціалізований агент, який...
```

Файл навички:

```markdown
---
name: my-skill
description: Чого навчає ця навичка
---

Під час виконання цього завдання дотримуйся таких кроків...
```

Навички — це багаторазові інструкції, які будь-який агент може підвантажити під час роботи за допомогою `get_skill`. До вбудованих навичок належать `code-review`, `test-generation`, `refactoring`, `debugging`, `api-design`, `migration` та `documentation`.

## Сховище передачі даних (Handoff store)

Субагенти в межах однієї розмови мають спільне невелике файлове сховище, прив'язане до ID розмови:

- `save_handoff({ path, content })` — записує файл
- `read_handoff({ path })` — зчитує його назад

Файли зберігаються за шляхом `~/.cline/data/plugins/subagents/handoffs/<conversationId>/`. Шляхи проходять валідацію для запобігання виходу за межі директорії (path traversal).

## Конфігурація

Усі параметри є необов'язковими. Змінні середовища перевизначають значення за замовчуванням:

| Змінна | За замовчуванням |
|---|---|
| `CLINE_SUBAGENT_PROVIDER_ID` | `cline` |
| `CLINE_SUBAGENT_MODEL_ID` | `anthropic/claude-sonnet-4.6` |
| `CLINE_SUBAGENT_DEFAULT_PRESET` | `phantom` |
| `CLINE_SUBAGENTS_BACKEND_MODE` | `auto` (`auto` \| `hub` \| `local`) |
| `CLINE_SUBAGENT_CWD` | `process.cwd()` |
| `CLINE_DATA_DIR` | `~/.cline/data` |

## Як це працює

Кожен субагент — це повноцінна сесія Cline SDK, створена через `ClineCore.create(...)`. Інструмент `start_subagent` визначає пресет, об'єднує всі перевизначення, запускає неінтерактивну сесію та негайно повертає її ідентифікатор. Перший крок (turn) виконується у фоновому режимі; після завершення (або помилки) результат зберігається і — якщо не вказано `notifyParent: false` — надсилається назад у батьківську сесію як керівне повідомлення (steer message). Батьківський агент також може опитувати стан сесії через `get_subagent`.

## Спостережуваність (Observability)

Плагін передає дані через обидва канали спостережуваності хоста (визначаються динамічно, тому плагін працює і на хостах без них):

- **`ctx.logger`** — структуровані логи, прив'язані до сесії: налаштування плагіна, запуск кожного субагента та поставлені в чергу додаткові повідомлення, позначені назвою плагіна у приймачі логів хоста.
- **`ctx.telemetry`** — агреговані сигнали: подія `subagents_setup`, лічильник `subagents.started` (за пресетом/провайдером), подія `subagent_turn_completed` (статус, пресет, причина завершення) та гістограма `subagents.turn_duration_ms`. Властивості мають лише низьку кардинальність (low-cardinality) — текст завдання чи вивід субагента ніколи не передаються. Хост додає до всього простір імен `plugin.` та мітку `plugin_name`.

Повний контракт `ctx.telemetry` / `ctx.logger` дивіться у файлі [`telemetry.ts`](../telemetry.ts).
