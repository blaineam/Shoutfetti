// A small Markdown reader for the documentation site. No packages. It handles what the guides use:
// headings with anchors, paragraphs, nested lists (with code and paragraphs inside items), task lists,
// tables, fenced code with a copy button, notes and warnings (a quote that starts in bold), rules,
// images and links. Everything is escaped, and raw HTML in a guide is not passed through.

export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

/** Words with no markup, for titles, search and heading anchors. */
export function plain(text: string): string {
  let out = text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*]/g, '');
  let before: string;
  do {
    before = out;
    out = out.replace(/<[^>]*>/g, '');
  } while (out !== before);
  return out.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
}

/** The anchor GitHub makes for a heading, so links into the other docs can be checked the same way. */
export function slugify(text: string): string {
  return plain(text).toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
}

/** Every anchor a Markdown file has, made the way GitHub makes them (repeats get -1, -2). */
export function anchorsOf(markdown: string): Set<string> {
  const used = new Map<string, number>();
  const found = new Set<string>();
  for (const m of markdown.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '').matchAll(/^#{1,6}\s+(.*?)\s*#*$/gm)) {
    const base = slugify(m[1]!);
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    found.add(n ? `${base}-${n}` : base);
  }
  return found;
}

export interface Heading { level: number; text: string; id: string }

export interface RenderOptions {
  /** The address to put in an `a` for a Markdown link target. */
  link: (target: string) => string;
  /** Finished HTML for a picture. `alt` is already escaped. */
  image: (src: string, alt: string, rawAlt: string) => string;
  /** Receives every heading, in order. */
  headings?: Heading[];
}

const MARKER = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const FENCE = /^(\s*)(`{3,}|~{3,})\s*([\w-]*)\s*$/;
const COMMENT = /^\s*<!--[\s\S]*-->\s*$/;
const indentOf = (line: string): number => line.length - line.trimStart().length;
const cells = (row: string): string[] => row.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
const isTableRule = (line: string | undefined): boolean => line !== undefined && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line) && line.includes('-');

/** Words inside a line: code, bold, italic, links and pictures. */
export function inline(text: string, options: Pick<RenderOptions, 'link' | 'image'>): string {
  const stash: string[] = [];
  const keep = (html: string): string => `\u0000${stash.push(html) - 1}\u0000`;
  let out = text.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_m, _ticks: string, code: string) => keep(`<code>${escapeHtml(code.trim())}</code>`));
  out = escapeHtml(out);
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=$|[\s).,;:!?])/g, '$1<em>$2</em>');
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt: string, src: string) => keep(options.image(src.replace(/&amp;/g, '&'), alt, plain(alt.replace(/&amp;/g, '&')))));
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, href: string) => {
    const target = options.link(href.replace(/&amp;/g, '&'));
    return keep(`<a href="${escapeHtml(target)}"${/^https?:\/\//.test(target) ? ' rel="noopener"' : ''}>${label}</a>`);
  });
  // eslint-disable-next-line no-control-regex
  return out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => stash[Number(i)]!);
}

const KINDS: Array<[RegExp, string]> = [
  [/^(tip)\b/i, 'tip'],
  [/^(careful|warning|important)\b/i, 'warn'],
  [/^(planned|status: design)/i, 'plan'],
];

/** Markdown to HTML. */
export function render(source: string, options: RenderOptions): string {
  const headings = options.headings ?? [];
  const used = new Map<string, number>();
  const uniqueId = (text: string): string => {
    const base = slugify(text) || 'section';
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
  const inl = (text: string): string => inline(text, options);

  function blocks(lines: string[], top: boolean): string {
    const out: string[] = [];
    for (let i = 0; i < lines.length;) {
      const line = lines[i]!;
      if (!line.trim() || COMMENT.test(line)) { i += 1; continue; }

      const fence = FENCE.exec(line);
      if (fence) {
        const body: string[] = [];
        const cut = fence[1]!.length;
        i += 1;
        while (i < lines.length && !lines[i]!.trim().startsWith(fence[2]!)) body.push(lines[i++]!.slice(Math.min(cut, indentOf(lines[i - 1]!))));
        i += 1;
        const lang = fence[3]!;
        out.push(`<figure class="code"${lang ? ` data-lang="${escapeHtml(lang)}"` : ''}><pre tabindex="0"><code>${escapeHtml(body.join('\n'))}</code></pre><button type="button" class="copy" data-copy aria-label="Copy this code">Copy</button></figure>`);
        continue;
      }

      const heading = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
      if (heading) {
        const level = heading[1]!.length;
        const id = uniqueId(heading[2]!);
        if (top) headings.push({ level, text: plain(heading[2]!), id });
        out.push(`<h${level} id="${id}">${inl(heading[2]!)}${level > 1 ? `<a class="anchor" href="#${id}" aria-label="Link to this section">#</a>` : ''}</h${level}>`);
        i += 1;
        continue;
      }

      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push('<hr>'); i += 1; continue; }

      if (/^\s*>/.test(line)) {
        const body: string[] = [];
        while (i < lines.length && /^\s*>/.test(lines[i]!)) body.push(lines[i++]!.replace(/^\s*>\s?/, ''));
        const label = /^\*\*([^*]+)\*\*/.exec(body[0]!);
        const inner = blocks(body, false);
        if (label) {
          const kind = KINDS.find(([re]) => re.test(label[1]!))?.[1] ?? 'note';
          out.push(`<aside class="callout callout--${kind}">${inner}</aside>`);
        } else out.push(`<blockquote>${inner}</blockquote>`);
        continue;
      }

      const marker = MARKER.exec(line);
      if (marker) {
        const base = marker[1]!.length;
        const ordered = /\d/.test(marker[2]!);
        const items: string[] = [];
        while (i < lines.length) {
          const m = MARKER.exec(lines[i]!);
          if (!m || m[1]!.length !== base || /\d/.test(m[2]!) !== ordered) break;
          const contentIndent = base + m[2]!.length + (lines[i]!.slice(base + m[2]!.length).length - lines[i]!.slice(base + m[2]!.length).trimStart().length);
          const body: string[] = [m[3]!];
          i += 1;
          while (i < lines.length) {
            const next = lines[i]!;
            if (!next.trim()) {
              let k = i;
              while (k < lines.length && !lines[k]!.trim()) k += 1;
              if (k < lines.length && indentOf(lines[k]!) >= contentIndent) { body.push(...lines.slice(i, k)); i = k; continue; }
              break;
            }
            if (indentOf(next) >= contentIndent) { body.push(next.slice(contentIndent)); i += 1; continue; }
            if (MARKER.test(next) || FENCE.test(next) || /^#{1,6}\s/.test(next) || /^\s*>/.test(next)) break;
            // A wrapped line of the same sentence.
            body.push(next.trim());
            i += 1;
          }
          const task = /^\[( |x)\]\s+(.*)$/i.exec(body[0]!);
          if (task) body[0] = task[2]!;
          let html = blocks(body, false);
          if ((html.match(/<p>/g) ?? []).length === 1 && html.startsWith('<p>')) html = html.replace(/^<p>([\s\S]*?)<\/p>/, '$1');
          items.push(task
            ? `<li class="task"><label><input type="checkbox" disabled${task[1] !== ' ' ? ' checked' : ''}> ${html}</label></li>`
            : `<li>${html}</li>`);
        }
        const tag = ordered ? 'ol' : 'ul';
        out.push(`<${tag}${items.some((x) => x.startsWith('<li class="task"')) ? ' class="tasks"' : ''}>${items.join('')}</${tag}>`);
        continue;
      }

      if (line.includes('|') && isTableRule(lines[i + 1])) {
        const head = cells(line);
        const align = cells(lines[i + 1]!).map((c) => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : ''));
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length && lines[i]!.includes('|') && lines[i]!.trim()) rows.push(cells(lines[i++]!));
        const cell = (tag: string, text: string | undefined, n: number): string => `<${tag}${tag === 'th' ? ' scope="col"' : ''}${align[n] ? ` style="text-align:${align[n]}"` : ''}>${inl(text ?? '')}</${tag}>`;
        out.push(`<div class="table" role="region" aria-label="Table" tabindex="0"><table><thead><tr>${head.map((c, n) => cell('th', c, n)).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${head.map((_c, n) => cell('td', r[n], n)).join('')}</tr>`).join('')}</tbody></table></div>`);
        continue;
      }

      const body: string[] = [];
      while (i < lines.length && lines[i]!.trim() && !COMMENT.test(lines[i]!) && !/^(#{1,6}\s|\s*>)/.test(lines[i]!) && !FENCE.test(lines[i]!) && !MARKER.test(lines[i]!)) body.push(lines[i++]!.trim());
      if (!body.length) { i += 1; continue; }
      out.push(`<p>${inl(body.join(' '))}</p>`);
    }
    return out.join('\n');
  }

  return blocks(String(source).replace(/\r\n?/g, '\n').split('\n'), true);
}
