// The public marketing site, served at the service's own address from a folder built ahead of time (`npm run site:build`, copied into
// the image as `site/`). The URL space is read from the folder once at start, so a request can only ever name a file that was listed:
// there is no path joining and so no way out of the folder. It works without script; its policy allows only its own same-address file.
import { closeSync, fstatSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { join, extname } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};

/** Paths a visitor can never get from the site, whatever the folder holds: the app, the control plane and the sign-up and sign-in pages. */
const RESERVED = /^\/(api|cp|join|signin|healthz)(\/|$)/;

export const SITE_CSP = "default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

export interface SiteFile { type: string; body: Buffer; html: boolean }

export class Site {
  readonly #files = new Map<string, SiteFile>();
  readonly #dirs = new Set<string>();
  notFound: SiteFile | null = null;

  constructor(folder: string | null) {
    if (!folder) return;
    let names: string[];
    try {
      names = (readdirSync(folder, { recursive: true }) as string[]).map((n) => n.split('\\').join('/'));
    } catch { return; }
    for (const name of names.sort()) {
      const full = join(folder, name);
      if (name.split('/').some((p) => p.startsWith('.'))) continue;
      const type = TYPES[extname(name).toLowerCase()];
      if (!type) continue;
      // One open file: the kind check and the read are of the same file, so it cannot be swapped in between.
      let body: Buffer;
      try {
        const fd = openSync(full, 'r');
        try {
          if (!fstatSync(fd).isFile()) continue;
          body = readFileSync(fd);
        } finally { closeSync(fd); }
      } catch { continue; }
      const file = { type, body, html: type.startsWith('text/html') };
      if (name === '404.html') { this.notFound = file; continue; }
      if (name === 'index.html') this.#files.set('/', file);
      else if (name.endsWith('/index.html')) {
        const dir = `/${name.slice(0, -'index.html'.length)}`;
        if (!RESERVED.test(dir)) { this.#files.set(dir, file); this.#dirs.add(dir.slice(0, -1)); }
      } else if (!RESERVED.test(`/${name}`)) this.#files.set(`/${name}`, file);
    }
  }

  get available(): boolean { return this.#files.has('/'); }

  /** Whether a page (a directory path with its trailing slash, such as /terms/) exists in the folder. */
  has(path: string): boolean { return this.#files.has(path); }

  /** The file for a path, or a redirect to its trailing-slash form, or nothing. */
  lookup(path: string): { file: SiteFile } | { redirect: string } | null {
    if (path.includes('\0') || path.includes('..')) return null;
    if (this.#dirs.has(path)) return { redirect: `${path}/` };
    const file = this.#files.get(path);
    return file ? { file } : null;
  }
}
