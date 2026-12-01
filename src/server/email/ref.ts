import { randomBytes } from 'node:crypto';

/** A tracking id for one email. */
export const newRef = () => randomBytes(12).toString('hex');
