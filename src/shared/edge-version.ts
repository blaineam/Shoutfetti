/** Bump when the interface between the Worker (worker.ts) and the app changes. */
export const EDGE_VERSION = 5;
/** The oldest Worker this app can still read the queue from. */
export const EDGE_OLDEST = 1;
/** The first Worker that can send texts and email itself. */
export const EDGE_SENDS = 2;
/** The first Worker that passes Telnyx's webhooks to this computer. */
export const EDGE_TELNYX = 3;
/** The first Worker that serves short links. */
export const EDGE_LINKS = 4;
/** The first Worker that serves the chat widget and keeps messages left while this computer is off. */
export const EDGE_CHAT = 5;
