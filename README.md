# flux-ts

[![CI](https://github.com/alemaan15/flux-ts/actions/workflows/ci.yml/badge.svg)](https://github.com/alemaan15/flux-ts/actions/workflows/ci.yml)

A small, typed TypeScript SDK for the [FLUX image generation API](https://docs.bfl.ai) by Black Forest Labs.
One call submits the job, waits for it and gives you the image, with typed errors, safe retries and cancellation built in.

> **Unofficial.** This project is not made, endorsed or supported by Black Forest Labs.
> For the official API reference, see [docs.bfl.ai](https://docs.bfl.ai).

![flux-ts generating an image: a few lines of code, one command, the image URL and its cost](docs/demo.gif)

<sub>Recorded with [VHS](https://github.com/charmbracelet/vhs) from [`docs/demo.tape`](docs/demo.tape), using a real API call.</sub>

## Install

```bash
npm install flux-ts
```

Requires Node.js 20.3 or later. The package is ESM only.

## Quick start

Get an API key from your BFL dashboard and put it in the `BFL_API_KEY` environment variable. Then:

```ts
import { Flux } from "flux-ts";

const flux = new Flux(); // reads BFL_API_KEY

const image = await flux.generate({ prompt: "A red fox in the snow, golden hour" });

console.log(image.sample); // URL of the generated image
console.log(image.cost);   // what it cost, in credits
```

`generate()` submits the job, polls until it's done and returns the result. No polling loop to write.

> The image URL expires about 10 minutes after the image is generated: download it straight away if you need to keep it.

You can also pass the key directly: `new Flux({ apiKey: "..." })`. Never commit it to your code.

## Options

```ts
const flux = new Flux({
    apiKey: "...",   // default: process.env.BFL_API_KEY
    maxRetries: 2,   // retries for temporary failures, 0 to disable (default: 2)
});

const image = await flux.generate({
    prompt: "A red fox in the snow",
    width: 1024,
    height: 768,
    model: "flux-2-flex",  // the model's endpoint name (default: "flux-2-flex")
    timeoutMs: 120_000,    // how long to wait for the image (default: 2 minutes)
    pollIntervalMs: 500,   // how often to ask whether it's ready (default: 0.5 s)
    signal,                // an AbortSignal, to cancel the wait
});
```

## Errors

Every error the SDK throws extends `FluxError`, so you can catch all of them at once or a single case:

```ts
import { FluxError, FluxModerationError, FluxInsufficientCreditsError } from "flux-ts";

try {
    await flux.generate({ prompt });
} catch (err) {
    if (err instanceof FluxModerationError) {
        console.log("Blocked by the content filter:", err.reasons); // e.g. ["Violence"]
    } else if (err instanceof FluxInsufficientCreditsError) {
        console.log("Out of credits");
    } else if (err instanceof FluxError) {
        console.log(err.code, err.message);
    }
}
```

Each error also has a `code` string, so it can be handled after being serialised to JSON (in logs, or when an LLM agent reads it), where `instanceof` no longer works.

| Error | `code` | When | `retryable` | What to do |
|---|---|---|---|---|
| `FluxAuthenticationError` | `authentication_error` | No API key, or HTTP 401/403 | no | Check the key |
| `FluxInsufficientCreditsError` | `insufficient_credits` | HTTP 402 | no | Add credits |
| `FluxValidationError` | `validation_error` | HTTP 400/422, or an invalid `model` name | no | Fix the parameters listed in `err.issues` |
| `FluxRateLimitError` | `rate_limit_error` | HTTP 429 | yes | Retried for you; send fewer requests at once |
| `FluxServerError` | `server_error` | HTTP 5xx, or a response that isn't JSON | yes | Usually temporary |
| `FluxConnectionError` | `connection_error` | The request never got an answer (no internet, DNS...) | yes | Check the connection |
| `FluxModerationError` | `moderation_error` | The content filter blocked the prompt or the image | no | Change the prompt. `err.stage` says which one was blocked |
| `FluxGenerationError` | `generation_error` | The job failed on BFL's side | no | Check `err.jobStatus` |
| `FluxTimeoutError` | `timeout_error` | `timeoutMs` ran out | no | The job is still running: use `err.pollingUrl` |
| `FluxAbortError` | `aborted` | You aborted the `signal` | no | — |

Error messages say what happened and what to do next. Errors also carry `httpStatus`, `jobStatus` and `jobId` when they apply.

## Retries

Temporary failures are retried automatically, with exponential backoff and jitter (up to `maxRetries` times):

- **Polling** retries rate limits, server errors and network errors. Asking for a result changes nothing, so it's always safe.
- **Submitting a job** retries **only on HTTP 429**. After a server error or a dropped connection the job may already have been created, and retrying would create, and bill, a second one. The API has no idempotency key to prevent that, so the SDK leaves that decision to you.

## Timeout and cancellation

`generate()` gives up after `timeoutMs` and throws `FluxTimeoutError`. To stop waiting earlier, pass an `AbortSignal`:

```ts
const controller = new AbortController();
setTimeout(() => controller.abort(), 10_000);

await flux.generate({ prompt, signal: controller.signal }); // throws FluxAbortError when aborted
```

Both only stop **your wait**: BFL has no endpoint to cancel a job, so a submitted job keeps running and is billed.
That's why `FluxTimeoutError` and `FluxAbortError` include the `pollingUrl` of the job, to fetch the result later if you still want it.

## Cost

```ts
const image = await flux.generate({ prompt });
console.log(image.cost); // credits charged for this image (1 credit = 0.01 USD)

const balance = await flux.getCredits(); // your current credit balance
```

BFL doesn't publish a pricing formula or an endpoint to price a job in advance, so the SDK reports what a job **actually** cost instead of guessing.
`getCredits()` is the way to check you have enough before a batch of generations.

## Why this SDK exists

I built this while studying the FLUX API from a developer's point of view. These are the problems I found, and what the SDK does about them:

| What I found | What flux-ts does |
|---|---|
| There is no official TypeScript SDK, and the official TypeScript example is 55 lines long | One `generate()` call |
| The polling examples have no time limit: a stuck job means an infinite loop | `timeoutMs`, 2 minutes by default |
| The examples only handle `Pending` and `Ready`, while the API has nine statuses, including two kinds of moderation | Each failed status becomes a typed error |
| The official polling example checks for a `"Failed"` status that isn't in the API's list of statuses | Statuses are typed, so a misspelled status is a compile error |
| The polling URL is regional and must be taken from the submit response, not built by hand | The SDK always uses the URL the API returns |
| Retrying a failed submission can bill a job twice | Submissions are only retried when that's safe |
| The image URL expires after about 10 minutes | Documented here |

Full notes: [`research/notas.md`](research/notas.md) (in Spanish).

## Development

```bash
npm install
npm test            # run the tests once (the BFL API is always mocked)
npm run test:watch  # re-run the tests on every save
npm run typecheck   # type-check the code and the tests
npm run build       # compile to dist/
```

## License

[MIT](LICENSE)
