import { describe, expect, it } from "vitest";
import {
    createErrorFromJobStatus,
    createErrorFromResponse,
    FluxAuthenticationError,
    FluxError,
    FluxGenerationError,
    FluxInsufficientCreditsError,
    FluxModerationError,
    FluxRateLimitError,
    FluxServerError,
    FluxValidationError,
} from "../src/errors.js";

describe("FluxError", () => {
    it("names each error after its own class", () => {
        const error = new FluxRateLimitError("slow down", { httpStatus: 429 });

        expect(error.name).toBe("FluxRateLimitError");
        expect(error.message).toBe("slow down");
    });

    it("lets callers catch a subclass as FluxError and as Error", () => {
        const error = new FluxAuthenticationError("bad key");

        expect(error).toBeInstanceOf(FluxAuthenticationError);
        expect(error).toBeInstanceOf(FluxError);
        expect(error).toBeInstanceOf(Error);
    });

    it("keeps the original error as cause", () => {
        const original = new TypeError("fetch failed");
        const error = new FluxError("wrapped", { code: "connection_error", cause: original });

        expect(error.cause).toBe(original);
    });

    it("is not retryable unless told otherwise", () => {
        const error = new FluxError("x", { code: "server_error" });

        expect(error.retryable).toBe(false);
    });
});

describe("createErrorFromResponse", () => {
    // One row per HTTP status: [status, expected class, expected code, retryable]
    it.each([
        [401, FluxAuthenticationError, "authentication_error", false],
        [403, FluxAuthenticationError, "authentication_error", false],
        [402, FluxInsufficientCreditsError, "insufficient_credits", false],
        [429, FluxRateLimitError, "rate_limit_error", true],
        [500, FluxServerError, "server_error", true],
        [503, FluxServerError, "server_error", true],
        [400, FluxValidationError, "validation_error", false],
        [422, FluxValidationError, "validation_error", false],
    ])("maps HTTP %i to the matching error", (status, ErrorClass, code, retryable) => {
        const error = createErrorFromResponse(status, "message");

        expect(error).toBeInstanceOf(ErrorClass);
        expect(error.code).toBe(code);
        expect(error.retryable).toBe(retryable);
        expect(error.httpStatus).toBe(status);
    });

    it("keeps the validation issues of a 422 and lists them in the message", () => {
        const body = {
            detail: [{ loc: ["body", "width"], msg: "Input should be a multiple of 16", type: "multiple_of" }],
        };

        const error = createErrorFromResponse(422, "fallback message", body);

        expect(error).toBeInstanceOf(FluxValidationError);
        expect((error as FluxValidationError).issues).toEqual(body.detail);
        expect(error.message).toContain("body.width: Input should be a multiple of 16");
    });

    it("uses the given message when a 4xx body has no detail list", () => {
        const error = createErrorFromResponse(400, "BFL API returned HTTP 400: bad request", "bad request");

        expect((error as FluxValidationError).issues).toEqual([]);
        expect(error.message).toBe("BFL API returned HTTP 400: bad request");
    });
});

describe("createErrorFromJobStatus", () => {
    it("turns Content Moderated into FluxModerationError with stage and reasons", () => {
        const error = createErrorFromJobStatus(
            { id: "job-1", status: "Content Moderated", details: { "Moderation Reasons": ["Violence"] } },
            "job-1",
        );

        expect(error).toBeInstanceOf(FluxModerationError);
        const moderation = error as FluxModerationError;
        expect(moderation.stage).toBe("content");
        expect(moderation.reasons).toEqual(["Violence"]);
        expect(moderation.jobId).toBe("job-1");
        expect(moderation.retryable).toBe(false);
        expect(moderation.message).toContain("Violence");
    });

    it("marks Request Moderated as stage request, with no reasons if the API sends none", () => {
        const error = createErrorFromJobStatus({ id: "job-1", status: "Request Moderated", details: null }, "job-1");

        expect((error as FluxModerationError).stage).toBe("request");
        expect((error as FluxModerationError).reasons).toEqual([]);
    });

    it.each(["Error", "Task not found", "No Card Generated"] as const)(
        "turns %s into FluxGenerationError",
        (status) => {
            const error = createErrorFromJobStatus({ id: "job-1", status }, "job-1");

            expect(error).toBeInstanceOf(FluxGenerationError);
            expect(error.jobStatus).toBe(status);
            expect(error.retryable).toBe(false);
        },
    );

    it("treats Ready without a result as a generation error", () => {
        const error = createErrorFromJobStatus({ id: "job-1", status: "Ready", result: null }, "job-1");

        expect(error).toBeInstanceOf(FluxGenerationError);
        expect(error.jobStatus).toBe("Ready");
    });
});
