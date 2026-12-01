// Finds text that is hard to read: below 4.5:1 contrast, or 3:1 for large text (WCAG AA).
// Pictures and disabled controls are not measured.
import type { Page } from 'playwright-core';

export function lowContrast(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const parse = (c: string) => {
      const n = c.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0];
      return { r: n[0]!, g: n[1]!, b: n[2]!, a: n[3] ?? 1 };
    };
    type Color = ReturnType<typeof parse>;
    const over = (top: Color, under: Color): Color => ({
      r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a),
      b: top.b * top.a + under.b * (1 - top.a), a: 1,
    });
    const background = (element: Element): Color => {
      const layers: Color[] = [];
      for (let e: Element | null = element; e; e = e.parentElement) {
        const color = parse(getComputedStyle(e).backgroundColor);
        if (color.a > 0) layers.push(color);
        if (color.a === 1) break;
      }
      const page = parse(getComputedStyle(document.body).backgroundColor);
      return layers.reduceRight((under, top) => over(top, under), page.a ? page : { r: 255, g: 255, b: 255, a: 1 });
    };
    const light = ({ r, g, b }: Color) => {
      const channel = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const problems: string[] = [];
    const root = document.querySelector('dialog[open]') ?? document.body;
    for (const element of [root, ...root.querySelectorAll('*')]) {
      const isField = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement;
      const hasText = [...element.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
      if (!hasText && !(isField && element.type !== 'checkbox' && element.type !== 'radio' && element.value)) continue;
      if (element.closest('option, script, style, :disabled, [aria-hidden="true"], .hp, .visually-hidden')) continue;
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      if (!box.width || !box.height || style.visibility === 'hidden') continue;
      const behind = background(element);
      const front = over(parse(style.color), behind);
      const [high, low] = [light(front), light(behind)].sort((a, b) => b - a);
      const ratio = (high! + 0.05) / (low! + 0.05);
      const size = parseFloat(style.fontSize);
      const needed = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5;
      if (ratio < needed) problems.push(`${ratio.toFixed(2)}:1 ${element.tagName.toLowerCase()}.${element.className} "${(element.textContent || '').trim().slice(0, 40)}"`);
    }
    return [...new Set(problems)];
  });
}
