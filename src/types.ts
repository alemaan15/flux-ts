// 1. Lo que envías al pedir una imagen
export interface GenerateParams {
    prompt?: string,
    width?: number,
    height?: number
}

// 2. Lo que responde el POST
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

// 3. Lo que responde cada GET del polling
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

    /** Solo tiene contenido cuando status es "Ready". */
    result?: GenerationResult | null;

    /** Progreso de la generación (número), o null si no se informa. */
    progress?: number | null;

    /** Información extra, por ejemplo sobre errores. Forma libre. */
    details?: Record<string, unknown> | null;

    /** Vista previa mientras se genera. Forma libre. */
    preview?: Record<string, unknown> | null;

    /** Coste final en créditos, cuando la API lo incluye. */
    cost?: number;
}