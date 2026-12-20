import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    Flux,
    FluxAbortError,
    FluxAuthenticationError,
    FluxConnectionError,
    FluxInsufficientCreditsError,
    FluxModerationError,
    FluxRateLimitError,
    FluxServerError,
    FluxTimeoutError,
    FluxValidationError,
} from "../src/index.js";

// The BFL API is always mocked here: these tests never spend credits.

const SUBMIT = { id: "job-1", polling_url: "https://api.bfl.ai/v1/get_result?id=job-1", cost: 3, input_mp: 0, output_mp: 1 };
const PENDING = { id: "job-1", status: "Pending" };
const READY = {
    id: "job-1",
    status: "Ready",
    result: { sample: "https://cdn.example/img.png", prompt: "a cat", seed: 42, start_time: 0 },
};

type FakeResponse = { status?: number; body: unknown } | "network-error";

/**
 * Replaces the global fetch with a fake that answers with `responses` in order
 * (the last one repeats). Like the real fetch, it rejects when the request's signal aborts.
 */
function mockFetch(...responses: FakeResponse[]) {
    let call = 0;
    const fetchMock = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
        const next = responses[Math.min(call++, responses.length - 1)];
        return new Promise<Response>((resolve, reject) => {
            const signal = init?.signal;
            if (signal?.aborted) return reject(signal.reason);
            signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
            if (next === "network-error") return reject(new TypeError("fetch failed"));
            resolve(new Response(JSON.stringify(next.body), { status: next.status ?? 200 }));
        });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
}

/** Method and URL of each call the fake fetch received, e.g. "POST https://...". */
function calls(fetchMock: ReturnType<typeof mockFetch>) {
    return fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${url}`);
}

beforeEach(() => {
    // Backoff waits a random time between retries: make it 0 so tests run instantly.
    vi.spyOn(Math, "random").mockReturnValue(0);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

describe("new Flux()", () => {
    it("reads the API key from BFL_API_KEY", async () => {
        vi.stubEnv("BFL_API_KEY", "env-key");
        const fetchMock = mockFetch({ body: { credits: 1 } });

        await new Flux().getCredits();

        const headers = fetchMock.mock.calls[0]![1]!.headers as Record<string, string>;
        expect(headers["x-key"]).toBe("env-key");
    });

    it("throws FluxAuthenticationError when there is no API key", () => {
        vi.stubEnv("BFL_API_KEY", "");

        expect(() => new Flux()).toThrow(FluxAuthenticationError);
    });

    it("rejects an invalid maxRetries", () => {
        expect(() => new Flux({ apiKey: "k", maxRetries: -1 })).toThrow(RangeError);
        expect(() => new Flux({ apiKey: "k", maxRetries: 1.5 })).toThrow(RangeError);
    });
});

describe("generate()", () => {
    it("submits the job, polls until Ready and returns the image with its id and cost", async () => {
        const fetchMock = mockFetch({ body: SUBMIT }, { body: PENDING }, { body: READY });
        const flux = new Flux({ apiKey: "test-key" });

        const image = await flux.generate({ prompt: "a cat", width: 1024, height: 768, pollIntervalMs: 0 });

        expect(image).toEqual({ ...READY.result, id: "job-1", cost: 3 });
        expect(calls(fetchMock)).toEqual([
            "POST https://api.bfl.ai/v1/flux-2-flex",
            `GET ${SUBMIT.polling_url}`,
            `GET ${SUBMIT.polling_url}`,
        ]);
        const [, init] = fetchMock.mock.calls[0]!;
        expect(JSON.parse(init!.body as string)).toEqual({ prompt: "a cat", width: 1024, height: 768 });
        expect((init!.headers as Record<string, string>)["x-key"]).toBe("test-key");
    });

    it("uses the model option as the endpoint", async () => {
        const fetchMock = mockFetch({ body: SUBMIT }, { body: READY });

        await new Flux({ apiKey: "k" }).generate({ prompt: "x", model: "flux-2-pro" });

        expect(calls(fetchMock)[0]).toBe("POST https://api.bfl.ai/v1/flux-2-pro");
    });

    it("prefers the settled cost from the final poll over the submit cost", async () => {
        mockFetch({ body: SUBMIT }, { body: { ...READY, cost: 2.5 } });

        const image = await new Flux({ apiKey: "k" }).generate({ prompt: "x" });

        expect(image.cost).toBe(2.5);
    });

    it("throws FluxModerationError when the image is blocked", async () => {
        mockFetch(
            { body: SUBMIT },
            { body: { id: "job-1", status: "Content Moderated", details: { "Moderation Reasons": ["Violence"] } } },
        );

        const error = await new Flux({ apiKey: "k" }).generate({ prompt: "x" }).catch((e) => e);

        expect(error).toBeInstanceOf(FluxModerationError);
        expect(error.reasons).toEqual(["Violence"]);
        expect(error.jobId).toBe("job-1");
    });

    it("throws FluxInsufficientCreditsError on a 402 without retrying", async () => {
        const fetchMock = mockFetch({ status: 402, body: { detail: "no credits" } });

        await expect(new Flux({ apiKey: "k" }).generate({ prompt: "x" })).rejects.toThrow(
            FluxInsufficientCreditsError,
        );
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});

describe("retries", () => {
    it("retries a 429 on submit, because no job was created", async () => {
        const fetchMock = mockFetch({ status: 429, body: {} }, { body: SUBMIT }, { body: READY });

        const image = await new Flux({ apiKey: "k" }).generate({ prompt: "x" });

        expect(image.id).toBe("job-1");
        expect(calls(fetchMock)).toEqual([
            "POST https://api.bfl.ai/v1/flux-2-flex",
            "POST https://api.bfl.ai/v1/flux-2-flex",
            `GET ${SUBMIT.polling_url}`,
        ]);
    });

    it("does not retry a 5xx on submit, because the job may already exist", async () => {
        const fetchMock = mockFetch({ status: 500, body: {} }, { body: SUBMIT });

        await expect(new Flux({ apiKey: "k" }).generate({ prompt: "x" })).rejects.toThrow(FluxServerError);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("does not retry a network error on submit, for the same reason", async () => {
        const fetchMock = mockFetch("network-error", { body: SUBMIT });

        await expect(new Flux({ apiKey: "k" }).generate({ prompt: "x" })).rejects.toThrow(FluxConnectionError);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("retries 5xx and network errors while polling", async () => {
        const fetchMock = mockFetch({ body: SUBMIT }, { status: 503, body: {} }, "network-error", { body: READY });

        const image = await new Flux({ apiKey: "k" }).generate({ prompt: "x" });

        expect(image.id).toBe("job-1");
        expect(fetchMock).toHaveBeenCalledTimes(4);
    });

    it("gives up after maxRetries", async () => {
        const fetchMock = mockFetch({ body: SUBMIT }, { status: 503, body: {} });

        await expect(new Flux({ apiKey: "k", maxRetries: 1 }).generate({ prompt: "x" })).rejects.toThrow(
            FluxServerError,
        );
        // 1 submit + 1 poll + 1 retry
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("never retries with maxRetries: 0", async () => {
        const fetchMock = mockFetch({ status: 429, body: {} });

        await expect(new Flux({ apiKey: "k", maxRetries: 0 }).generate({ prompt: "x" })).rejects.toThrow(
            FluxRateLimitError,
        );
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});

describe("timeout and cancellation", () => {
    it("throws FluxTimeoutError with the job id and polling URL when time runs out", async () => {
        mockFetch({ body: SUBMIT }, { body: PENDING });

        const error = await new Flux({ apiKey: "k" })
            .generate({ prompt: "x", timeoutMs: 50, pollIntervalMs: 10 })
            .catch((e) => e);

        expect(error).toBeInstanceOf(FluxTimeoutError);
        expect(error.jobId).toBe("job-1");
        expect(error.pollingUrl).toBe(SUBMIT.polling_url);
    });

    it("throws FluxAbortError without contacting the API if the signal is already aborted", async () => {
        const fetchMock = mockFetch({ body: SUBMIT });

        await expect(
            new Flux({ apiKey: "k" }).generate({ prompt: "x", signal: AbortSignal.abort() }),
        ).rejects.toThrow(FluxAbortError);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("throws FluxAbortError with the polling URL when aborted while polling", async () => {
        mockFetch({ body: SUBMIT }, { body: PENDING });
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 30);

        const error = await new Flux({ apiKey: "k" })
            .generate({ prompt: "x", pollIntervalMs: 10, signal: controller.signal })
            .catch((e) => e);

        expect(error).toBeInstanceOf(FluxAbortError);
        expect(error.jobId).toBe("job-1");
        expect(error.pollingUrl).toBe(SUBMIT.polling_url);
    });
});

describe("getCredits()", () => {
    it("returns the balance from GET /v1/credits", async () => {
        const fetchMock = mockFetch({ body: { credits: 1234.5 } });

        const credits = await new Flux({ apiKey: "k" }).getCredits();

        expect(credits).toBe(1234.5);
        expect(calls(fetchMock)).toEqual(["GET https://api.bfl.ai/v1/credits"]);
    });
});

describe("API key safety", () => {
    it.each(["../credits", "flux-2-flex/../../credits", "//evil.example", "flux 2", ""])(
        "rejects the model name %j before sending anything",
        async (model) => {
            const fetchMock = mockFetch({ body: SUBMIT });

            await expect(new Flux({ apiKey: "k" }).generate({ prompt: "x", model })).rejects.toThrow(
                FluxValidationError,
            );
            expect(fetchMock).not.toHaveBeenCalled();
        },
    );

    it.each(["flux-2-flex", "flux-kontext-pro", "flux-pro-1.1"])("accepts the model name %j", async (model) => {
        mockFetch({ body: SUBMIT }, { body: READY });

        await expect(new Flux({ apiKey: "k" }).generate({ prompt: "x", model })).resolves.toBeDefined();
    });

    it.each([
        "https://evil.example/get_result?id=job-1",
        "http://api.bfl.ai/v1/get_result?id=job-1",
        "https://api.bfl.ai.evil.example/v1/get_result?id=job-1",
        "https://evilbfl.ai/v1/get_result?id=job-1",
        "https://api.bfl.ai@evil.example/v1/get_result?id=job-1",
    ])("never sends the API key to the polling URL %s", async (pollingUrl) => {
        const fetchMock = mockFetch({ body: { ...SUBMIT, polling_url: pollingUrl } }, { body: READY });

        const error = await new Flux({ apiKey: "k" }).generate({ prompt: "x" }).catch((e) => e);

        expect(error.message).toContain("Refusing to send your API key");
        expect(error.retryable).toBe(false);
        // Only the submit request to api.bfl.ai was made.
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("accepts regional polling URLs on bfl.ai", async () => {
        const pollingUrl = "https://api.eu.bfl.ai/v1/get_result?id=job-1";
        const fetchMock = mockFetch({ body: { ...SUBMIT, polling_url: pollingUrl } }, { body: READY });

        await new Flux({ apiKey: "k" }).generate({ prompt: "x" });

        expect(calls(fetchMock)[1]).toBe(`GET ${pollingUrl}`);
    });

    it("tells fetch not to follow redirects", async () => {
        const fetchMock = mockFetch({ body: { credits: 1 } });

        await new Flux({ apiKey: "k" }).getCredits();

        expect(fetchMock.mock.calls[0]![1]!.redirect).toBe("manual");
    });

    it("throws instead of following a redirect, and does not retry it", async () => {
        const fetchMock = mockFetch({ status: 302, body: {} });

        const error = await new Flux({ apiKey: "k" }).getCredits().catch((e) => e);

        expect(error.httpStatus).toBe(302);
        expect(error.message).toContain("does not follow redirects");
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});
