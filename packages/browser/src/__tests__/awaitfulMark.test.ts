import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AWAITFUL_MARK } from '../background/awaitfulMark';
import { LINE_SHOW, lineShowOf } from '../line/messages';

/** The Awaitful mark the house message shows (src/background/awaitfulMark.ts). */
describe('AWAITFUL_MARK', () => {
  const PREFIX = 'data:image/svg+xml,';
  const svg = decodeURIComponent(AWAITFUL_MARK.slice(PREFIX.length));
  const script = readFileSync(join(import.meta.dirname, '..', '..', 'scripts', 'generate-icons.mjs'), 'utf8');

  it('is an image the line takes as an icon, and refers to nothing it would load', () => {
    expect(AWAITFUL_MARK.startsWith(PREFIX)).toBe(true);
    const show = {
      type: LINE_SHOW,
      impression: 'imp-1',
      line: 'Nothing is bidding',
      kind: 'house',
      icon: AWAITFUL_MARK,
      link: false,
      css: '',
      layoutKey: '00000000',
      layouts: [],
      dark: [],
      followsSystem: [],
    };
    expect(lineShowOf(show)?.icon).toBe(AWAITFUL_MARK);
    expect(svg).not.toMatch(/href|url\(|<image|<script|@import/i);
  });

  it("draws the extension's own icon: its ground, its signal colour and its two strokes", () => {
    const constant = (name: string) => new RegExp(`const ${name} = '([^']+)'`).exec(script)?.[1];
    expect(constant('GROUND')).toBeDefined();
    expect(svg).toContain(`fill="${constant('GROUND')}"`);
    expect(svg).toContain(`stroke="${constant('SIGNAL')}"`);
    const strokes = script.match(/<(?:line|polyline) [^>]+\/>/g) ?? [];
    expect(strokes).toHaveLength(2);
    for (const stroke of strokes) expect(svg).toContain(stroke);
  });
});
