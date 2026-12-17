/** Image parameters sent when submitting a job. */
export interface GenerateParams {
    prompt?: string,
    width?: number,
    height?: number
}

/** Response of the submit request (POST /v1/<model>). */
export interface SubmitResponse {
    id: string,
    polling_url: string,
    cost: number,
    input_mp: number,
    output_mp: number
}

export type JobStatus =
    | "Task not found"
    | "Pending"
    | "Reasoning"
    | "Generating"
    | "Request Moderated"
    | "Content Moderated"
    | "No Card Generated"
    | "Ready"
    | "Error";

/** The generated image, as returned in a "Ready" polling response. */
export interface GenerationResult {
    sample: string,
    prompt: string,
    seed: number,
    start_time: number
}

/** What generate() returns: the API's result plus the job id and what it cost. */
export interface GeneratedImage extends GenerationResult {
    /** The job id, useful for logs and support. */
    id: string;
    /**
     * Cost in credits (1 credit = 0.01 USD, per BFL's pricing page).
     * The settled cost from the final poll when the API sends one, otherwise the cost
     * reported when the job was submitted.
     */
    cost: number;
}

/** Response of GET /v1/credits. */
export interface CreditsResponse {
    /** Current credit balance of the account. */
    credits: number;
}

export interface ResultResponse {
    id: string;
    status: JobStatus;

    /** Only set when status is "Ready". */
    result?: GenerationResult | null;

    /** Generation progress, or null when the API doesn't report it. */
    progress?: number | null;

    /** Extra information, e.g. "Moderation Reasons". Free-form. */
    details?: Record<string, unknown> | null;

    /** Preview while generating. Free-form. */
    preview?: Record<string, unknown> | null;

    /** Settled cost in credits, when the API includes it. */
    cost?: number;
}