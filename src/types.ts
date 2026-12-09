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