import type { JobStatus } from "./types.js";


/**
 * Base class for every error thrown by the SDK.
 * Catch it to handle any flux-ts error, or catch a subclass for a specific case.
 */
export class FluxError extends Error {
    constructor(
        message: string,
        public readonly status?: JobStatus | number,
    ) {
        super(message);
        this.name = "FluxError";
    }
}