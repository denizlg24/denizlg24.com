# infra/llm

Qwen4-35B-A3B on the Forge GPU (GTX 1060 6 GB), served by llama.cpp. The compose
file is `infra/compose/docker-compose.llm.yml`, the cgroup `infra/systemd/llm.slice`.

| Caller | Base URL |
|---|---|
| Owner's devices (tailnet) | `https://forge.tail498716.ts.net/v1` |
| Forge deployments | `http://llm:8080/v1` |
| Forge host | `http://127.0.0.1:8090/v1` |

Model `qwen4-35b`, 128K context, one request at a time; others queue. It answers
Chat Completions, Responses (Codex) and, without the `/v1` in the base URL,
Anthropic Messages (Claude Code). Nothing is published to the internet or the LAN.

## Keys

`/etc/forge/llm/api-keys`, one per line under a `# name` line. Give each app its
own key. llama-server reads the file at start:
`docker compose -f /opt/llm/infra/compose/docker-compose.llm.yml restart`.

## Install or update

By hand, from a checkout copied to the host; CI does not ship it.

```sh
sudo infra/scripts/install-llm.sh "$PWD"
```

It needs the NVIDIA 580 driver (the last branch with Pascal support),
`nvidia-container-toolkit` for the CDI device, and `/mnt/models` (LV `fast/models`)
mounted. It fetches missing weights (32 GB), checks them against `models.sha256`,
and goes back to the previous release when the new one does not become healthy.
The weights and keys are not backed up: both are recreated by this script.

## Measured, 2026-12-23

| | |
|---|---|
| Generation | about 20 tokens/s; about 3 while builds hold 8 threads |
| Prompt | 300 to 400 tokens/s up to about 25K tokens; a cold 75K one took 8 minutes. Later turns read only what is new |
| GPU memory | 5.9 of 6 GB |
| RAM | 1.5 GB plus evictable page cache, capped at 24 GB |

The GPU is full by design. Anything else that wants it needs a smaller context
or a larger `--fit-target` here first.
