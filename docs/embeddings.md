<!--
     __                      __  ___
    / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
   / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
  / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
 /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
                     /____/                                 /____/

 cavira oss (c) 2026  -  nullure (c) 2026
 ==========================================================
 file  : docs/embeddings.md
 usage : documents LongMemory embeddings
-->

# Embedding providers

LongMemory supports real semantic embedding providers without changing recall
admission rules. Embeddings rank candidates only after temporal, contract,
permission, contradiction, confidence, and grounding gates.

## Providers

| Provider          | Environment                      | Default model                      |
| ----------------- | -------------------------------- | ---------------------------------- |
| OpenAI-compatible | `OPENAI_API_KEY`                 | `text-embedding-3-small`           |
| Gemini            | `GEMINI_API_KEY`                 | `gemini-embedding-001`             |
| NVIDIA NIM        | `NVIDIA_API_KEY`                 | `nvidia/nemotron-3-embed-1b`       |
| AWS Bedrock       | standard AWS credential chain    | `amazon.titan-embed-text-v2:0`     |
| Ollama            | `LONGMEMORY_OLLAMA_URL`          | `nomic-embed-text`                 |
| Local HTTP        | `LONGMEMORY_LOCAL_EMBEDDING_URL` | `local-model`                      |
| Siray             | `SIRAY_API_TOKEN`                | `text-embedding-3-small`           |
| AssetFeed         | `ASSETFEED_API_KEY`              | `assetfeed/assetfeed-embed-v1`     |
| AI API            | `AI_API_KEY`                     | `text-embedding-3-small`           |
| Synthetic         | no credentials                   | deterministic multilingual hashing |

All provider vectors are validated and L2 normalized. Existing providers resize
to the configured dimension; NVIDIA instead requires matching dimensions and
rejects malformed vectors rather than silently truncating or padding them.
The same dimension configures world embeddings, Frequent
Directions sketches, and entity drift tracking for new stores.

## Configuration

```env
LONGMEMORY_EMBEDDING_PROVIDER=openai
LONGMEMORY_EMBEDDING_TIER=deep
LONGMEMORY_EMBEDDING_FALLBACK=ollama,synthetic
LONGMEMORY_EMBEDDING_DIMENSION=1536
LONGMEMORY_EMBEDDING_TIMEOUT_MS=30000
LONGMEMORY_EMBEDDING_MAX_RETRIES=2

OPENAI_API_KEY=...
LONGMEMORY_OPENAI_EMBEDDING_MODEL=text-embedding-3-small
```

`LONGMEMORY_EMBEDDING_FALLBACK` lists the providers tried, in order, when the
primary one fails. Leaving it **unset** defaults to `synthetic`, which keeps
ingest and recall working during an outage using hash vectors that do not match
by meaning. Setting it to `none` or an explicit empty/whitespace-only value
(`LONGMEMORY_EMBEDDING_FALLBACK=`) disables fallback so provider outages fail
closed instead of storing synthetic vectors.

> **Behavior change:** earlier releases treated a blank
> `LONGMEMORY_EMBEDDING_FALLBACK=` as `synthetic`. Deployments with an empty
> entry in `.env` or Docker Compose that still want synthetic fallback should
> either remove the variable or set `LONGMEMORY_EMBEDDING_FALLBACK=synthetic`.

The archived `OM_*` names remain accepted. New deployments should prefer the
`LONGMEMORY_*` names documented in `.env.example`.

## AssetFeed

[AssetFeed embeddings](https://assetfeed.com/models/embeddings) use an
OpenAI-format endpoint at `https://api.assetfeed.com/api/v1/models/embeddings`.
Create a key at [assetfeed.com/api-keys](https://assetfeed.com/api-keys).
Requests paid for with free-plan credits may be stored for up to 24 months and used to train AssetFeed models ([inference data policy](https://assetfeed.com/inference-data-policy)).

```env
LONGMEMORY_EMBEDDING_PROVIDER=assetfeed
LONGMEMORY_EMBEDDING_DIMENSION=1024
ASSETFEED_API_KEY=...
LONGMEMORY_ASSETFEED_EMBEDDING_MODEL=assetfeed/assetfeed-embed-v1
LONGMEMORY_ASSETFEED_BASE_URL=https://api.assetfeed.com/api/v1/models
```

The API returns 256, 512, or 1024 dimensions. The provider requests the
smallest of those that fits `LONGMEMORY_EMBEDDING_DIMENSION` (1024 above that)
and resizes the vector to the configured dimension. Documents are sent with
`input_type=document` and queries with `input_type=query`. Batches are capped at
64 inputs per request, and response indexes restore input order. The API
truncates queries at 512 tokens and documents at 1024 tokens.

## AI API

[AI API (aiapi.network)](https://docs.aiapi.network/quickstart) serves embedding
models through an OpenAI-format endpoint at
`https://api.aiapi.network/v1/embeddings`. Create a key at
[aiapi.network/keys](https://aiapi.network/keys).

```env
LONGMEMORY_EMBEDDING_PROVIDER=aiapi-network
LONGMEMORY_EMBEDDING_DIMENSION=1536
AI_API_KEY=...
LONGMEMORY_AIAPI_NETWORK_EMBEDDING_MODEL=text-embedding-3-small
LONGMEMORY_AIAPI_NETWORK_BASE_URL=https://api.aiapi.network/v1
```

`LONGMEMORY_EMBEDDING_DIMENSION` is sent as `dimensions`, so choose a model that
can shorten its vectors to that length. Up to 2048 texts go in one request, and
response indexes restore input order. `AI_API_KEY` is read only when
`aiapi-network` is the selected provider or a fallback; if that name already
holds a key for another service, set it for the LongMemory process only.

## NVIDIA Nemotron

The [NVIDIA API](https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3-embed-1b-infer)
supports single inputs and batches at `https://integrate.api.nvidia.com/v1/embeddings`.
Select it with these non-secret settings and load `NVIDIA_API_KEY` from your
environment file using the application's normal environment-loading mechanism:

```env
LONGMEMORY_EMBEDDING_PROVIDER=nvidia
LONGMEMORY_EMBEDDING_TIER=deep
LONGMEMORY_EMBEDDING_DIMENSION=2048
LONGMEMORY_NVIDIA_EMBEDDING_MODEL=nvidia/nemotron-3-embed-1b
LONGMEMORY_NVIDIA_BASE_URL=https://integrate.api.nvidia.com/v1
```

The provider sends document embeddings as `input_type=passage`, queries as
`input_type=query`, and requests float output. Batches are capped at 16 inputs
per request; response indexes are checked and used to restore input order.
`truncate=NONE` makes oversized inputs fail rather than silently discard text.
The model card and hosted API schema list different context limits, so the
adapter leaves token-limit enforcement to the server instead of guessing a
character cutoff.

The default dimension for `nvidia` is 2048. Explicitly set it when switching from
a profile that already specifies 768 or 1536. Re-embed stored documents into a
new compatible index; do not mix vectors from NVIDIA and Gemini or other models.
The shared runtime fallback policy below is unchanged; instantiate the exported
`nvidia_embedding_provider` directly when a failure must not use fallback.
Semantic benchmark providers already use this direct, fail-fast path.

## Tiers

- `hybrid`: deterministic multilingual vectors plus Hydrograph lexical/BM25
  relevance. No external call.
- `fast`: deterministic multilingual vectors. No external call.
- `smart`: blends deterministic and semantic vectors at the same dimension.
- `deep`: uses the semantic provider directly.

Provider failure proceeds through the configured fallback chain. When
`LONGMEMORY_EMBEDDING_FALLBACK` is unset, `synthetic` is used as the default
local fallback; setting it to `none` or an empty value disables fallback so
outages fail instead of writing synthetic vectors.

## Programmatic use

```ts
import { createMemory, openai_embedding_provider, load_embedding_environment } from 'longmemory';

const providerConfig = load_embedding_environment(process.env)!;
const provider = new openai_embedding_provider(providerConfig, {});

const memory = createMemory({
    embedding_provider: provider,
    embedding_dimension: provider.dimension,
});
```

The server, CLI, and MCP runtime automatically load embedding configuration
from their environment.

When using a configured embedding stack with a SQLite memory store, normalized
inputs are cached in that store by provider, model, endpoint, dimension, language,
and query/document purpose. Cache rows contain hashes and vectors, not raw text.
Different fallback providers have separate entries, and read-only stores can read
existing entries but do not write new ones. Set `embedding_cache_size: 0` in the
memory configuration to disable both in-memory and persistent caching. The same
setting bounds SQLite entries per space; on a write, the oldest inserted entries
are evicted first. Read-only instances can use cached entries without changing
their order. Custom
provider functions and directly constructed provider instances do not currently
use the persistent cache.
