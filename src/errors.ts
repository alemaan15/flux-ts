import type { JobStatus } from "./types.js";

export type FluxErrorCode =
    | "authentication_error"
    | "insufficient_credits"
    | "validation_error"
    | "rate_limit_error"
    | "server_error"
    | "connection_error"
    | "moderation_error"
    | "generation_error"
    | "timeout_error";

export interface FluxErrorOptions {
    code: FluxErrorCode;
    retryable?: boolean;
    httpStatus?: number;
    jobStatus?: JobStatus;
    jobId?: string;
    cause?: unknown;
}

/**
 * Base class for every error thrown by the SDK.
 * Catch it to handle any flux-ts error, or catch a subclass for a specific case.
 */
export class FluxError extends Error {
    readonly code: FluxErrorCode;
    readonly retryable: boolean;
    readonly httpStatus?: number;
    readonly jobStatus?: JobStatus;
    readonly jobId?: string;

    constructor(
        message: string,
        options: FluxErrorOptions
    ) {
        super(message, { cause: options.cause });
        this.name = new.target.name;
        this.code = options.code;
        this.retryable = options.retryable ?? false;
        this.httpStatus = options.httpStatus;
        this.jobStatus = options.jobStatus;
        this.jobId = options.jobId;
    }
}

/** The API key is missing, invalid, or lacks permission. Not retryable: fix the key. */
export class FluxAuthenticationError extends FluxError {
    constructor(message: string, options: { httpStatus?: number } = {}) {
        super(message, {
            code: "authentication_error",
            retryable: false,
            httpStatus: options.httpStatus,
        });
    }
}

/** HTTP 402: the account has run out of credits. Not retryable: add credits first. */
export class FluxInsufficientCreditsError extends FluxError {
    constructor(message: string, options: { httpStatus?: number } = {}) {
        super(message, {
            code: "insufficient_credits",
            retryable: false,
            httpStatus: options.httpStatus,
        });
    }
}

/** HTTP 429: too many requests at once. Retryable: wait a moment and try again. */
export class FluxRateLimitError extends FluxError {
    constructor(message: string, options: { httpStatus?: number } = {}) {
        super(message, {
            code: "rate_limit_error",
            retryable: true,
            httpStatus: options.httpStatus,
        });
    }
}

/** HTTP 5xx: BFL failed or is overloaded. Retryable: usually temporary. */
export class FluxServerError extends FluxError {
    constructor(message: string, options: { httpStatus?: number } = {}) {
        super(message, {
            code: "server_error",
            retryable: true,
            httpStatus: options.httpStatus,
        });
    }
}
