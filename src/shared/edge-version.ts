/** Bump when the interface between the Worker (worker.ts) and the app changes. */
export const EDGE_VERSION = 2;
/** The oldest Worker this app can still read the queue from. Sending from the Worker needs EDGE_VERSION. */
export const EDGE_OLDEST = 1;
