// A small PDF writer: pages of JPEG pictures and thin lines, nothing else.
// Enough for sheets of labels, and it adds no dependency.

interface Picture { name: string; data: Buffer; width: number; height: number }

export interface Placement {
  /** Which picture, from `addPicture`. */
  picture: string;
  /** Position of the top left corner, in points from the top left of the page. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Outline { x: number; y: number; width: number; height: number }

const num = (n: number) => (Math.round(n * 1000) / 1000).toString();

export class Pdf {
  readonly #pictures: Picture[] = [];
  readonly #pages: Array<{ width: number; height: number; places: Placement[]; outlines: Outline[] }> = [];

  /** Adds a JPEG once and returns the name to place it by. */
  addPicture(data: Buffer, width: number, height: number): string {
    const name = `Im${this.#pictures.length + 1}`;
    this.#pictures.push({ name, data, width, height });
    return name;
  }

  addPage(width: number, height: number, places: Placement[], outlines: Outline[] = []): void {
    this.#pages.push({ width, height, places, outlines });
  }

  build(title: string): Buffer {
    const parts: Buffer[] = [];
    const offsets: number[] = [];
    let length = 0;
    const push = (chunk: Buffer | string) => {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'latin1') : chunk;
      parts.push(buffer);
      length += buffer.length;
    };
    const object = (id: number, body: Buffer | string) => {
      offsets[id] = length;
      push(`${id} 0 obj\n`);
      push(body);
      push('\nendobj\n');
    };

    // 1 catalog, 2 page list, 3 info, then each picture, then a page and its content stream.
    const pictureIds = new Map(this.#pictures.map((p, i) => [p.name, 4 + i]));
    const firstPage = 4 + this.#pictures.length;
    const pageIds = this.#pages.map((_, i) => firstPage + i * 2);
    push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    // PrintScaling None asks the viewer to print at actual size, which labels need.
    object(1, '<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /PrintScaling /None >> >>');
    object(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
    // Plain ASCII, with anything else dropped, so the title can never break the file.
    object(3, `<< /Title (${title.replace(/[^\x20-\x7E]/g, '').replace(/[()\\]/g, '')}) /Producer (Shoutfetti) >>`);
    for (const picture of this.#pictures) {
      const head = `<< /Type /XObject /Subtype /Image /Width ${picture.width} /Height ${picture.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${picture.data.length} >>\nstream\n`;
      object(pictureIds.get(picture.name)!, Buffer.concat([Buffer.from(head, 'latin1'), picture.data, Buffer.from('\nendstream', 'latin1')]));
    }
    this.#pages.forEach((page, i) => {
      const id = pageIds[i]!;
      const used = [...new Set(page.places.map((p) => p.picture))];
      let content = '';
      for (const place of page.places) {
        // PDF counts up from the bottom of the page.
        content += `q ${num(place.width)} 0 0 ${num(place.height)} ${num(place.x)} ${num(page.height - place.y - place.height)} cm /${place.picture} Do Q\n`;
      }
      if (page.outlines.length) {
        content += '0.4 w 0.5 G\n';
        for (const o of page.outlines) content += `${num(o.x)} ${num(page.height - o.y - o.height)} ${num(o.width)} ${num(o.height)} re S\n`;
      }
      object(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(page.width)} ${num(page.height)}] /Resources << /XObject << ${used.map((n) => `/${n} ${pictureIds.get(n)} 0 R`).join(' ')} >> >> /Contents ${id + 1} 0 R >>`);
      object(id + 1, `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}endstream`);
    });

    const count = firstPage + this.#pages.length * 2;
    const table = length;
    push(`xref\n0 ${count}\n0000000000 65535 f \n`);
    for (let id = 1; id < count; id++) push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
    push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${table}\n%%EOF\n`);
    return Buffer.concat(parts);
  }
}
