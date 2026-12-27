# GPU and resources

[← Back to README](../README.md)

This guide explains where the model runs, how to pick a GPU, how long it stays loaded, and how to read the usage panel.

> These settings control **Ollama**. OpenAI-compatible servers (LM Studio, llama.cpp server, vLLM) pick their device when you start them, so the settings below have no effect on them.

## Run the model on

| Mode | What it sends to Ollama | When to use |
|---|---|---|
| **Auto** (default) | nothing, the server decides | Almost always. Ollama uses the GPU when the model fits and shares the work with the CPU if not. |
| **GPU** | `num_gpu: 999` (all layers on the GPU) | 7B models and larger when you want the most speed. A model that doesn't fit may fail or slow down. |
| **CPU** | `num_gpu: 0` | Small models (1.5B or less) on a modern CPU, or to leave the GPU free for games. |

Changing the mode makes Ollama reload the model once.

## Choosing a GPU

The GPU list comes from `nvidia-smi`, so it works for **NVIDIA only**. Without it, only "Auto" appears.

On a multi-GPU machine you can pick one. The extension sends `main_gpu`, **but some Ollama versions ignore it**. The reliable way is a second Ollama bound to that GPU:

1. Pick a GPU. The panel shows **Copy launch command**.
2. Run the copied command in a terminal.

```bash
# Linux / macOS
CUDA_VISIBLE_DEVICES=1 OLLAMA_HOST=127.0.0.1:11436 ollama serve
```

```powershell
# Windows (PowerShell)
$env:CUDA_VISIBLE_DEVICES="1"; $env:OLLAMA_HOST="127.0.0.1:11436"; ollama serve
```

3. Set the **port** to the one in the command (`11435 + GPU index`) and press **Save**.

A typical setup: autocomplete on GPU 0 (port 11435), chat on GPU 1 (port 11436), each with its own server settings.

## Other performance settings

| Setting | What it does |
|---|---|
| **CPU threads** | `0` lets the server choose. Lower it only if inference starves other apps. |
| **Keep model loaded** | How long Ollama keeps the model in memory after the last request. `5m`, `30m` (default), `1h`, `24h` or Forever (`-1`). A model that unloads costs seconds on the next suggestion. |
| **Context window** | Bigger windows need more memory. See [Context window](context-window.md). |

Which changes trigger a reconnect and model reload: URL, port, model, resource mode, GPU, context window, CPU threads and keep-alive.

## Resource usage panel

**Setup → Tools → Resource usage** measures every 5 seconds, **only while it is open** and the Setup tab is visible. A closed panel costs nothing.

| Meter | Source | Notes |
|---|---|---|
| CPU | Node's `os` module | System-wide, not per process |
| RAM | Node's `os` module | System-wide |
| GPU load and VRAM | `nvidia-smi` | NVIDIA only |
| Loaded models | Ollama `/api/ps` | Ollama only |

For each loaded model you see its size and where it runs:

- **All on GPU**: the model fits in VRAM.
- **N% on GPU, rest on CPU**: it doesn't fit. Expect slower answers. Use a smaller model, a smaller context window, or a stronger quantization.
- **All on CPU**: no GPU is used.

## Unloading models

| Button | Effect |
|---|---|
| **Unload** (per model) | Frees that model now. The next request loads it again. |
| **Unload plugin's models** | Unloads models this session loaded through the extension. The list starts empty after a VS Code restart. |
| **Unload all** | Unloads everything Ollama has loaded on your configured servers. |

## Quantization

Quantization is fixed **inside the model file**. The extension cannot change it. The **Preferred quantization** field only filters the list that **Fetch** loads. To run another quantization, pull a model tag that has it:

```bash
ollama pull qwen2.5-coder:7b-instruct-q4_K_M
```

`Q4_K_M` is a good balance of size and quality. `Q8_0` is larger and closer to the original. `Q2_K` is small but loses quality.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Slow answers, "% on GPU" below 100 | Model doesn't fit. Smaller model or window. |
| First suggestion is slow every time | Raise **Keep model loaded**. |
| GPU choice has no effect | Use the second-server method above. |
| No GPU meters | Install the NVIDIA driver so `nvidia-smi` works. |
| Chat and completion keep reloading the model | Same model with different windows. Use one value. |
