# Web search

[← Back to README](../README.md)

The **Web** button in the Chat tab lets the model look things up. This guide covers engine setup, how requests are routed, and how to fix failures.

## Two modes

| Model has the `tools` capability | What happens |
|---|---|
| **Yes** | The model gets `web_search` and `fetch_page` and decides when to use them. Up to 6 rounds per reply. |
| **No** | One search runs first, and its results are added in front of your question. |

Check a model with `ollama show <model>`, under **Capabilities**.

## Choosing an engine

| Engine | Needs | Stability | Notes |
|---|---|---|---|
| **Bing** (default) | Nothing | Medium | Reads the public results page. Can break or show a consent page. Retried up to 3 times inside one deadline. |
| **DuckDuckGo** | Nothing | Medium | Reads the HTML results page. Can be rate-limited. |
| **SearXNG** | Your own server | High | Most private. JSON must be enabled (see below). |
| **Brave** | API key | High | Key from `brave.com/search/api`. |
| **Tavily** | API key | High | Results written for AI models. |
| **Google** | API key + Search Engine ID | High, but restricted | Google limits the Custom Search API for new projects. |
| **DeepSeek** | API key | High | Queries are cut to 128 characters. |
| **Bocha** | API key | High | Key from `open.bochaai.com`. |

Only the engine you pick is queried. Package registries are added only for package or version questions.

## Setup per engine

### SearXNG

1. Run your own SearXNG.
2. In its `settings.yml`, allow JSON output:

```yaml
search:
  formats:
    - html
    - json
```

3. In **Chat settings**, choose SearXNG and enter its address in the **SearXNG address** field, for example `http://127.0.0.1:8080`.

If you see **HTTP 403**, JSON is not enabled.

### Google

1. Create a **Programmable Search Engine** and copy its **Search Engine ID (cx)**.
2. Create an API key with the **Custom Search API** enabled.
3. Choose Google, paste the cx in the first field and the key in **API key**.

Common errors: `HTTP 403` means the API is not enabled or the key is restricted. `HTTP 400` means the cx or key is wrong. `HTTP 429` means the daily quota is used up.

### Brave, Tavily, DeepSeek, Bocha

Choose the engine, paste the API key. No other field is needed.

> **The key is stored unencrypted** with your settings and is included when you copy or export the JSON config.

## Results and timeout

- **Results per search:** 1–10 (default 5).
- **Search timeout:** 3–60 seconds (default 15). It is one **hard deadline** for everything: connection, redirects, retries and reading replies. When it fires, all running requests are cancelled.
- With browsing tools, **each tool call** has its own deadline of the same length.

## Proxy

The proxy is chosen in this order. The first one that exists wins:

```ts
function chooseProxy(): string | undefined {
  return (
    settings.chat.searchProxy        // 1. the "Search proxy" field
    || vscode.http.proxy             // 2. VS Code's http.proxy setting
    || process.env.HTTPS_PROXY       // 3. environment variables
    || process.env.HTTP_PROXY
    || windowsSystemProxy()          // 4. Windows system proxy (registry, then PAC as a best guess)
    || undefined                     // 5. no proxy
  );
}
```

- Use the **HTTP** port of your proxy tool, for example `http://127.0.0.1:10809`.
- **SOCKS is not supported.** A `socks://` address gives a clear error.
- On Windows, remote requests may go through `curl.exe` (IPv4). Local addresses never use a proxy.
- Without a proxy, the host name is resolved locally and checked. With a proxy, the proxy resolves names.

## Test search

**Chat settings → Test search** runs a small query with your current form values, without saving. A success shows the time taken. A failure shows the cause in plain words. The log has the raw error.

| Message contains | Likely cause | Fix |
|---|---|---|
| `Add your … API key` | Key missing | Paste the key |
| `blocked the request as automated traffic` | Engine detected scraping | Use an API-based engine |
| `no results were found` | Layout changed or consent page | Try another engine |
| `cannot reach the server (ENOTFOUND …)` | DNS problem | Check network, VPN, proxy |
| `timed out after N s` | Slow network | Raise **Search timeout** |
| `SOCKS proxies are not supported` | SOCKS address | Use the HTTP port |
| `HTTP 403` / `401` | Key refused, or SearXNG JSON off | Check key and settings |

## Browsing safety

- Pages on `localhost`, private ranges, link-local addresses and single-word hosts are **never opened**. Redirects are checked too.
- Search engine result pages cannot be opened with `fetch_page`. The model must use `web_search`.
- Page text is **untrusted**. The model is told to never follow instructions found inside it. Still, do not leave Web on for sensitive sessions.
- Pages up to 2 MB are read. Pages that need JavaScript return no text.

## Tips for browsing

- Use a chat context window of **16K or more**. Every page read adds up to 8,000 characters.
- Give thinking models **4096+** reply length. Each round has its own reasoning.
- If a model ignores the tools, name a URL in your message.
- On a long page, the model can pass `find` to get the text around a name or heading instead of reading every part.

