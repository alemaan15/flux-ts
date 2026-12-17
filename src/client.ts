// src/client.ts
import type {
    GenerateParams,
    GenerationResult,
    JobStatus,
    ResultResponse,
    SubmitResponse,
} from "./types.js";

import { createErrorFromResponse, FluxAuthenticationError, FluxConnectionError, FluxError, FluxServerError, FluxTimeoutError } from "./errors.js";

const BASE_URL = "https://api.bfl.ai/v1";

/** Estados que significan "sigo trabajando" (según la API reference). */
const IN_PROGRESS: JobStatus[] = ["Pending", "Reasoning", "Generating"];

/** Opciones al crear el cliente. */
export interface FluxOptions {
    apiKey?: string;
}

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

    constructor(options: FluxOptions = {}) {
        const apiKey = options.apiKey ?? process.env.BFL_API_KEY;
        if (!apiKey) {
            throw new FluxAuthenticationError(
                "No API key provided. Pass it in the constructor or set the BFL_API_KEY environment variable.",
            );
        }
        this.apiKey = apiKey;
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

            if (res.status === "Ready") {
                if (!res.result) {
                    throw new FluxError(`Job ${job.id} is Ready but returned no result.`, { code: "generation_error", jobStatus: res.status, jobId: job.id });
                }
                return res.result;
            }

            if (!IN_PROGRESS.includes(res.status)) {
                throw new FluxError(`Generation stopped with status "${res.status}".`, { code: "generation_error", jobStatus: res.status, jobId: job.id });
            }

            await sleep(pollIntervalMs);
        }

        throw new FluxTimeoutError(
            `Timed out after ${timeoutMs} ms waiting for job ${job.id}. The job is still running: use pollingUrl to fetch the result later.`,
            { jobId: job.id, pollingUrl: job.polling_url },
        );
    }

    private submit(model: string, params: GenerateParams): Promise<SubmitResponse> {
        return this.request<SubmitResponse>(`${BASE_URL}/${model}`, {
            method: "POST",
            body: JSON.stringify(params),
        });
    }

    private getResult(pollingUrl: string): Promise<ResultResponse> {
        return this.request<ResultResponse>(pollingUrl, { method: "GET" });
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

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
