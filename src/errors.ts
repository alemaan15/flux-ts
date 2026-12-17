import type { JobStatus, ResultResponse } from "./types.js";

export type FluxErrorCode =
    | "authentication_error"
    | "insufficient_credits"
    | "validation_error"
    | "rate_limit_error"
    | "server_error"
    | "connection_error"
    | "moderation_error"
    | "generation_error"
    | "timeout_error"
    | "aborted";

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

/** The request never reached BFL (no internet, DNS failure...). Retryable. */
export class FluxConnectionError extends FluxError {
    constructor(message: string, options: { cause?: unknown } = {}) {
        super(message, {
            code: "connection_error",
            retryable: true,
            cause: options.cause,
        });
    }
}

/**
 * generate() stopped waiting, but the job is still running on BFL (and is billed).
 * Not retryable: calling generate() again would start and pay for a new job.
 * Use `pollingUrl` to fetch the result later instead.
 */
export class FluxTimeoutError extends FluxError {
    readonly pollingUrl: string;

    constructor(message: string, options: { jobId: string; pollingUrl: string }) {
        super(message, {
            code: "timeout_error",
            retryable: false,
            jobId: options.jobId,
        });
        this.pollingUrl = options.pollingUrl;
    }
}

/**
 * BFL's content filter blocked the job. Not retryable: the same prompt will be blocked again.
 * `stage` says what was blocked: "request" (your prompt or input image) or "content" (the generated image).
 */
export class FluxModerationError extends FluxError {
    readonly stage: "request" | "content";
    readonly reasons: string[];

    constructor(
        message: string,
        options: {
            jobId: string;
            jobStatus: "Request Moderated" | "Content Moderated";
            reasons: string[];
        },
    ) {
        super(message, {
            code: "moderation_error",
            retryable: false,
            jobId: options.jobId,
            jobStatus: options.jobStatus,
        });
        this.stage = options.jobStatus === "Request Moderated" ? "request" : "content";
        this.reasons = options.reasons;
    }
}

/**
 * The caller cancelled generate() through its AbortSignal.
 * If the job was already submitted it keeps running on BFL (and is billed): BFL documents no
 * endpoint to cancel a job. `pollingUrl` is set in that case, to fetch the result later if needed.
 */
export class FluxAbortError extends FluxError {
    readonly pollingUrl?: string;

    constructor(message: string, options: { jobId?: string; pollingUrl?: string; cause?: unknown } = {}) {
        super(message, {
            code: "aborted",
            retryable: false,
            jobId: options.jobId,
            cause: options.cause,
        });
        this.pollingUrl = options.pollingUrl;
    }
}

/** The job failed on BFL's side (status "Error", "Task not found", etc.). Check `jobStatus` for details. */
export class FluxGenerationError extends FluxError {
    constructor(message: string, options: { jobId: string; jobStatus: JobStatus }) {
        super(message, {
            code: "generation_error",
            // Retrying means running (and paying for) a new job: the user decides, not the SDK.
            retryable: false,
            jobId: options.jobId,
            jobStatus: options.jobStatus,
        });
    }
}

/**
 * Turns a finished-but-failed polling response into the matching error class.
 * Internal helper: not exported from index.ts.
 */
export function createErrorFromJobStatus(res: ResultResponse, jobId: string): FluxError {
    if (res.status === "Request Moderated" || res.status === "Content Moderated") {
        const reasons = readModerationReasons(res.details);
        const what = res.status === "Request Moderated" ? "your prompt or input image" : "the generated image";
        const why = reasons.length > 0 ? ` Reasons: ${reasons.join(", ")}.` : "";
        return new FluxModerationError(
            `BFL's content filter blocked ${what} (job ${jobId}).${why} Change the prompt and try again.`,
            { jobId, jobStatus: res.status, reasons },
        );
    }
    if (res.status === "Ready") {
        return new FluxGenerationError(
            `Job ${jobId} is Ready but the API returned no result.`,
            { jobId, jobStatus: res.status },
        );
    }
    return new FluxGenerationError(
        `Generation stopped with status "${res.status}" (job ${jobId}).`,
        { jobId, jobStatus: res.status },
    );
}

/** Reads `details["Moderation Reasons"]`, which the API documents as an array of strings. */
function readModerationReasons(details: ResultResponse["details"]): string[] {
    const reasons = details?.["Moderation Reasons"];
    return Array.isArray(reasons) ? reasons.filter((r): r is string => typeof r === "string") : [];
}

/** One problem with the request, as the API reports it in a 422 response. */
export interface FluxValidationIssue {
    /** Where the problem is, e.g. ["body", "width"]. */
    loc: (string | number)[];
    /** Human-readable explanation from the API. */
    msg: string;
    /** Machine-readable kind of problem from the API. */
    type: string;
}

/** HTTP 400/422: the request parameters are invalid. Not retryable: fix the parameters listed in `issues`. */
export class FluxValidationError extends FluxError {
    readonly issues: FluxValidationIssue[];

    constructor(message: string, options: { httpStatus?: number; issues?: FluxValidationIssue[] } = {}) {
        super(message, {
            code: "validation_error",
            retryable: false,
            httpStatus: options.httpStatus,
        });
        this.issues = options.issues ?? [];
    }
}

/**
 * Turns an HTTP error response from the BFL API into the matching error class.
 * `body` is the parsed JSON body, if there was one.
 * Internal helper: not exported from index.ts.
 */
export function createErrorFromResponse(httpStatus: number, message: string, body?: unknown): FluxError {
    if (httpStatus === 401 || httpStatus === 403) {
        return new FluxAuthenticationError(message, { httpStatus });
    }
    if (httpStatus === 402) {
        return new FluxInsufficientCreditsError(message, { httpStatus });
    }
    if (httpStatus === 429) {
        return new FluxRateLimitError(message, { httpStatus });
    }
    if (httpStatus >= 500) {
        return new FluxServerError(message, { httpStatus });
    }
    // Any other 4xx (400, 422...): the request itself is wrong.
    const issues = readValidationIssues(body);
    const details = issues.map((i) => `${i.loc.join(".")}: ${i.msg}`).join("; ");
    return new FluxValidationError(
        details ? `Invalid request (HTTP ${httpStatus}): ${details}` : message,
        { httpStatus, issues },
    );
}

/** Reads `detail` from a 422 body: the API documents it as an array of { loc, msg, type }. */
function readValidationIssues(body: unknown): FluxValidationIssue[] {
    if (typeof body !== "object" || body === null || !("detail" in body) || !Array.isArray(body.detail)) {
        return [];
    }
    return body.detail.filter(
        (d): d is FluxValidationIssue =>
            typeof d === "object" && d !== null && Array.isArray(d.loc) && typeof d.msg === "string",
    );
}
