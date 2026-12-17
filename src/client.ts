// src/client.ts
import type {
    GenerateParams,
    GenerationResult,
    JobStatus,
    ResultResponse,
    SubmitResponse,
} from "./types.js";

import {
    createErrorFromJobStatus,
    createErrorFromResponse,
    FluxAuthenticationError,
    FluxConnectionError,
    FluxError,
    FluxRateLimitError,
    FluxServerError,
    FluxTimeoutError,
} from "./errors.js";

const BASE_URL = "https://api.bfl.ai/v1";

/** Estados que significan "sigo trabajando" (según la API reference). */
const IN_PROGRESS: JobStatus[] = ["Pending", "Reasoning", "Generating"];

/** Opciones al crear el cliente. */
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

/** Opciones de generate(): los parámetros de la imagen + opciones del SDK. */
export interface GenerateOptions extends GenerateParams {
    /** Modelo a usar. Es la última parte de la URL del endpoint. */
    model?: string;
    /** Cada cuánto preguntar si está lista. */
    pollIntervalMs?: number;
    /** Tiempo máximo de espera antes de rendirse. */
    timeoutMs?: number;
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

    /** Pide una imagen y espera a que esté lista. */
    async generate(options: GenerateOptions): Promise<GenerationResult> {
        const {
            model = "flux-2-flex",
            pollIntervalMs = 500,
            timeoutMs = 120_000,
            ...params
        } = options;

        // 1. Pedir la imagen (el POST del script)
        const job = await this.submit(model, params);

        // 2. Preguntar en bucle (el while del script), pero con tiempo máximo
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            const res = await this.getResult(job.polling_url);

            if (res.status === "Ready" && res.result) {
                return res.result;
            }

            if (!IN_PROGRESS.includes(res.status)) {
                throw createErrorFromJobStatus(res, job.id);
            }

            await sleep(pollIntervalMs);
        }

        throw new FluxTimeoutError(
            `Timed out after ${timeoutMs} ms waiting for job ${job.id}. The job is still running: use pollingUrl to fetch the result later.`,
            { jobId: job.id, pollingUrl: job.polling_url },
        );
    }

    private submit(model: string, params: GenerateParams): Promise<SubmitResponse> {
        return this.withRetries(
            () => this.request<SubmitResponse>(`${BASE_URL}/${model}`, {
                method: "POST",
                body: JSON.stringify(params),
            }),
            // Only a 429 is safe to retry here: the API rejected the request, so no job exists.
            // After a 5xx or a dropped connection the job may already exist, and retrying
            // would create (and bill) a second one. BFL documents no idempotency key to avoid that.
            (err) => err instanceof FluxRateLimitError,
        );
    }

    private getResult(pollingUrl: string): Promise<ResultResponse> {
        // Reading a result changes nothing on BFL's side, so any temporary error is safe to retry.
        return this.withRetries(
            () => this.request<ResultResponse>(pollingUrl, { method: "GET" }),
            () => true,
        );
    }

    /** Runs `send` and retries it with exponential backoff while the error is retryable and safe. */
    private async withRetries<T>(
        send: () => Promise<T>,
        isSafeToRetry: (err: FluxError) => boolean,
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
                await sleep(backoffDelay(attempt));
            }
        }
    }

    /** Única función que habla con la API: cabeceras, errores HTTP y JSON. */
    private async request<T>(url: string, init: RequestInit): Promise<T> {
        let response: Response;
        try {
            response = await fetch(url, {
                ...init,
                headers: {
                    accept: "application/json",
                    "Content-Type": "application/json",
                    "x-key": this.apiKey,
                },
            });
        } catch (err) {
            throw new FluxConnectionError(
                `Could not reach the BFL API at ${url}. Check your internet connection.`,
                { cause: err },
            );
        }

        const text = await response.text();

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
            // Por ejemplo, la página HTML de un error 502 de la que avisaba el script
            throw new FluxServerError(
                `BFL API returned a non-JSON response (HTTP ${response.status}).`,
                { httpStatus: response.status }
            );
        }
    }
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

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
