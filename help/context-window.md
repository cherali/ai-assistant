# Context window

[← Back to README](../README.md)

The **context window** is how much text (in tokens) the model can hold at once: your prompt plus its answer. The extension turns it into **character budgets** so a prompt never overflows. This guide shows exactly how.

A token is roughly **3.5 characters** of code or English. The extension uses that ratio.

## Entering a value

The field accepts `8192`, `32K`, `256k`, `1M`, and similar. The allowed range is **512 to 4,194,304** tokens. The model's own limit and your server's cap still apply, and a bigger value can make Ollama reload the model.

## Autocomplete budgets

```ts
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)));

function budgetsFor(contextSize: number) {
  return {
    prefix:   clamp(contextSize * 1.8, 800, 24000), // characters before the cursor
    suffix:   clamp(contextSize * 0.4, 200, 5000),  // characters after the cursor
    snippets: clamp(contextSize * 0.3, 0, 6000),    // recent-file snippets
  };
}
```

| Context window | Before cursor | After cursor | Recent files |
|---|---|---|---|
| 2048 | 3,686 | 819 | 614 |
| **4096 (default)** | **7,373** | **1,638** | **1,229** |
| 8192 | 14,746 | 3,277 | 2,458 |
| 16384+ | 24,000 | 5,000 | 4,915 → 6,000 |

The caps (24,000 / 5,000 / 6,000) mean a window above about 16K gives autocomplete **no extra code**. It only costs memory. **Keep autocomplete at 4096** unless you know why not.

## Chat budgets

```ts
function chatBudgets(contextSize: number, maxTokens: number) {
  const available = Math.max(256, contextSize - maxTokens); // room left after the reply
  const chars = available * 3.5;
  return {
    file:    clamp(chars * 0.35, 0, 150000),   // open file + selection
    history: clamp(chars * 0.45, 400, 300000), // earlier messages
  };
}
```

Example with the defaults (window 8192, reply 1024):

| Part | Budget |
|---|---|
| Room after the reply | 7,168 tokens (≈ 25,088 characters) |
| Open file and selection | ≈ 8,781 characters |
| Earlier messages | ≈ 11,290 characters |
| Lines of the open file | ≈ 204 lines above and below the cursor |

The visible lines scale with the window: `window / 40` lines each way, between 150 and 2,000.

## Other chat additions

| Addition | Budget |
|---|---|
| **Project** button | 35% of the window in characters, max 60,000. At 8192: ≈ 11,468 |
| **Web** without tools (search pasted in) | 20% of the window in characters, max 6,000 |
| **Web** with tools: each `fetch_page` call | up to 8,000 characters, and up to 6 rounds per reply |

These **add up**. An 8K window with Project, Web and a long history fills quickly, and the oldest history is dropped first.

## Recommended values

| Use | Window | Reply length |
|---|---|---|
| Autocomplete | 4096 | (suggestion length 64–128) |
| Chat, short questions | 8192 | 1024–2048 |
| Chat with Project or Web | 16K–32K | 2048 |
| Chat with a thinking model | 16K–32K | 4096+ |

## Memory cost

A bigger window needs more memory for the model's cache. Past roughly 32K, VRAM can run out and the cache spills into RAM, which slows everything. After saving a large value, check **Resource usage**.

If chat and autocomplete use the **same model with different windows**, Ollama reloads the model each time you switch between them. Use the same value, or different models, if that is slow.

## Messages remembered

**Messages remembered** (default 20) is separate from the window. It counts **messages** (a question and its answer are two), and it applies **per conversation**. A new chat starts from zero. The character budget above can reduce it further: the oldest messages are dropped until the rest fits.

