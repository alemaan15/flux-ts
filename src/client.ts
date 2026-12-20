import type {
    CreditsResponse,
    GeneratedImage,
    GenerateParams,
    JobStatus,
    ResultResponse,
    SubmitResponse,
} from "./types.js";

import {
    createErrorFromJobStatus,
    createErrorFromResponse,
    FluxAbortError,
    FluxAuthenticationError,
    FluxConnectionError,
    FluxError,
    FluxRateLimitError,
    FluxServerError,
    FluxTimeoutError,
    FluxValidationError,
} from "./errors.js";

const BASE_URL = "https://api.bfl.ai/v1";

/** Allowed model names: letters, numbers, "." and "-", e.g. "flux-2-flex". */
const MODEL_NAME = /^[a-z0-9][a-z0-9.-]*$/i;

/** Job statuses that mean "still working" (from the API reference). */
const IN_PROGRESS: JobStatus[] = ["Pending", "Reasoning", "Generating"];

/** Options for `new Flux()`. */
export interface FluxOptions {
    apiKey?: string;
    /**
     * How many times to retry a request that failed for a temporary reason
     * (rate limit, server error, network failure). Default: 2. Use 0 to disable.
     */
    maxRetries?: number;
}

/** Waits between retries: 0.5 s, 1 s, 2 s... capped at 8 s, with random jitter. */
const RETRY_BASE_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 8_000;

/** Options for generate(): the image parameters plus the SDK's own options. */
export interface GenerateOptions extends GenerateParams {
    /** The model to use: the last part of its endpoint URL. Default: "flux-2-flex". */
    model?: string;
    /** How often to ask whether the image is ready, in ms. Default: 500. */
    pollIntervalMs?: number;
    /** How long to wait for the image before throwing FluxTimeoutError, in ms. Default: 120000. */
    timeoutMs?: number;
    /** Aborts the wait (e.g. from an AbortController). generate() then throws FluxAbortError. */
    signal?: AbortSignal;
}

export class Flux {
    private readonly apiKey: string;
    private readonly maxRetries: number;

    constructor(options: FluxOptions = {}) {
        const apiKey = options.apiKey ?? process.env.BFL_API_KEY;
        if (!apiKey) {
            throw new FluxAuthenticationError(
                "No API key provided. Pass it in the constructor or set the BFL_API_KEY environment variable.",
            );
        }
        this.apiKey = apiKey;

        const maxRetries = options.maxRetries ?? 2;
        if (!Number.isInteger(maxRetries) || maxRetries < 0) {
            throw new RangeError(`maxRetries must be a whole number >= 0, got ${maxRetries}.`);
        }
        this.maxRetries = maxRetries;
    }

    /** Submits an image job and waits until the image is ready. */
    async generate(options: GenerateOptions): Promise<GeneratedImage> {
        const {
            model = "flux-2-flex",
            pollIntervalMs = 500,
            timeoutMs = 120_000,
            signal,
            ...params
        } = options;

        // The model becomes part of the URL: only allow plain endpoint names like "flux-2-flex",
        // so a value such as "../credits" can never reach another endpoint with your API key.
        if (!MODEL_NAME.test(model)) {
            throw new FluxValidationError(
                `Invalid model name "${model}". Use the model's endpoint name, e.g. "flux-2-flex" (letters, numbers, "." and "-" only).`,
            );
        }

        if (signal?.aborted) {
            throw new FluxAbortError("generate() was aborted before the job was submitted.", {
                cause: signal.reason,
            });
        }

        // 1. Submit the job
        let job: SubmitResponse;
        try {
            job = await this.submit(model, params, signal);
        } catch (err) {
            if (!(err instanceof FluxError) && signal?.aborted) {
                throw new FluxAbortError(
                    "generate() was aborted while submitting the job. The job may or may not have been created.",
                    { cause: signal.reason },
                );
            }
            throw err;
        }

        // 2. Poll until the job finishes, is aborted or times out.
        //    One AbortSignal cuts both the request in flight and the wait between requests.
        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const pollSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
        try {
            while (true) {
                const res = await this.getResult(job.polling_url, pollSignal);

                if (res.status === "Ready" && res.result) {
                    return { ...res.result, id: job.id, cost: res.cost ?? job.cost };
                }

                if (!IN_PROGRESS.includes(res.status)) {
                    throw createErrorFromJobStatus(res, job.id);
                }

                await sleep(pollIntervalMs, pollSignal);
            }
        } catch (err) {
            // A FluxError is a real answer from the API (moderation, 402...): pass it on as is.
            if (err instanceof FluxError) throw err;
            if (signal?.aborted) {
                throw new FluxAbortError(
                    `generate() was aborted. Job ${job.id} is still running on BFL: use pollingUrl to fetch the result later.`,
                    { jobId: job.id, pollingUrl: job.polling_url, cause: signal.reason },
                );
            }
            if (timeoutSignal.aborted) {
                throw new FluxTimeoutError(
                    `Timed out after ${timeoutMs} ms waiting for job ${job.id}. The job is still running: use pollingUrl to fetch the result later.`,
                    { jobId: job.id, pollingUrl: job.polling_url },
                );
            }
            throw err;
        }
    }

    /**
     * Current credit balance of the account (GET /v1/credits).
     * Useful to check before a batch of generations, since BFL publishes no way to price a job in advance.
     */
    async getCredits(options: { signal?: AbortSignal } = {}): Promise<number> {
        const { signal } = options;
        try {
            const res = await this.withRetries(
                () => this.request<CreditsResponse>(`${BASE_URL}/credits`, { method: "GET", signal }),
                () => true,
                signal,
            );
            return res.credits;
        } catch (err) {
            if (!(err instanceof FluxError) && signal?.aborted) {
                throw new FluxAbortError("getCredits() was aborted.", { cause: signal.reason });
            }
            throw err;
        }
    }

    private submit(model: string, params: GenerateParams, signal?: AbortSignal): Promise<SubmitResponse> {
        return this.withRetries(
            () => this.request<SubmitResponse>(`${BASE_URL}/${model}`, {
                method: "POST",
                body: JSON.stringify(params),
                signal,
            }),
            // Only a 429 is safe to retry here: the API rejected the request, so no job exists.
            // After a 5xx or a dropped connection the job may already exist, and retrying
            // would create (and bill) a second one. BFL documents no idempotency key to avoid that.
            (err) => err instanceof FluxRateLimitError,
            signal,
        );
    }

    private getResult(pollingUrl: string, signal?: AbortSignal): Promise<ResultResponse> {
        // Reading a result changes nothing on BFL's side, so any temporary error is safe to retry.
        return this.withRetries(
            () => this.request<ResultResponse>(pollingUrl, { method: "GET", signal }),
            () => true,
            signal,
        );
    }

    /** Runs `send` and retries it with exponential backoff while the error is retryable and safe. */
    private async withRetries<T>(
        send: () => Promise<T>,
        isSafeToRetry: (err: FluxError) => boolean,
        signal?: AbortSignal,
    ): Promise<T> {
        for (let attempt = 0; ; attempt++) {
            try {
                return await send();
            } catch (err) {
                const canRetry =
                    err instanceof FluxError &&
                    err.retryable &&
                    isSafeToRetry(err) &&
                    attempt < this.maxRetries;
                if (!canRetry) throw err;
                await sleep(backoffDelay(attempt), signal);
            }
        }
    }

    /** The only place that talks to the API: headers, HTTP errors and JSON parsing. */
    private async request<T>(url: string, init: RequestInit): Promise<T> {
        // The API key goes in a header on every request, so check where the request goes first.
        // This also covers the polling URL, which comes from the API's response.
        if (!isBflApiUrl(url)) {
            throw new FluxError(
                `Refusing to send your API key to ${url}: flux-ts only talks to https://*.bfl.ai.`,
                { code: "server_error" },
            );
        }

        let response: Response;
        try {
            response = await fetch(url, {
                ...init,
                // fetch would follow a redirect and send the x-key header to the new location,
                // even on another domain. Never follow one: the BFL API is not documented to redirect.
                redirect: "manual",
                headers: {
                    accept: "application/json",
                    "Content-Type": "application/json",
                    "x-key": this.apiKey,
                },
            });
        } catch (err) {
            // Cancelled on purpose, not a network problem: let generate() turn it into the right error.
            if (init.signal?.aborted) throw err;
            throw new FluxConnectionError(
                `Could not reach the BFL API at ${url}. Check your internet connection.`,
                { cause: err },
            );
        }

        if (response.status >= 300 && response.status < 400) {
            throw new FluxError(
                `BFL API answered HTTP ${response.status} (a redirect) for ${url}. ` +
                    "flux-ts does not follow redirects, so your API key is never sent anywhere else.",
                { code: "server_error", httpStatus: response.status },
            );
        }

        let text: string;
        try {
            text = await response.text();
        } catch (err) {
            if (init.signal?.aborted) throw err;
            throw new FluxConnectionError(
                `The connection to the BFL API dropped while reading the response from ${url}.`,
                { cause: err },
            );
        }

        if (!response.ok) {
            throw createErrorFromResponse(
                response.status,
                `BFL API returned HTTP ${response.status}: ${text.slice(0, 200)}`,
                tryParseJson(text),
            );
        }

        try {
            return JSON.parse(text) as T;
        } catch {
            // For example, the HTML page of a 502 error from a proxy in front of the API
            throw new FluxServerError(
                `BFL API returned a non-JSON response (HTTP ${response.status}).`,
                { httpStatus: response.status }
            );
        }
    }
}

/** True only for https URLs on bfl.ai or its subdomains (api.bfl.ai, api.eu.bfl.ai...). */
function isBflApiUrl(url: string): boolean {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return false;
    }
    return parsed.protocol === "https:" && (parsed.hostname === "bfl.ai" || parsed.hostname.endsWith(".bfl.ai"));
}

/**
 * Exponential backoff with "full jitter": a random wait between 0 and 0.5 s · 2^attempt (max 8 s).
 * The randomness stops many clients that failed together from all retrying at the same moment.
 */
function backoffDelay(attempt: number): number {
    const ceiling = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** attempt);
    return Math.random() * ceiling;
}

function tryParseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

/** Waits `ms` milliseconds. Stops early, rejecting with the signal's reason, if the signal aborts. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason);
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal!.reason);
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}
