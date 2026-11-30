/**
 * The Awaitful mark as the extension's own icon draws it (scripts/generate-icons.mjs: the same tile,
 * ground, signal colour and strokes), as a `data:` image the line can show like an advertiser's icon.
 * The house message carries no advertiser's icon or name, so it shows this one: the line says whose
 * message it is, as it says whose every ad is.
 */
const SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">',
  '<rect width="512" height="512" rx="113" fill="#163300"/>',
  '<g transform="translate(256 256) scale(1.25) translate(-257.5 -220)" fill="none" stroke="#9FE870" stroke-width="60" stroke-linecap="round" stroke-linejoin="round">',
  '<line x1="140" y1="335" x2="250" y2="105"/>',
  '<polyline points="255,335 315,210 375,335"/>',
  '</g>',
  '</svg>',
].join('');

export const AWAITFUL_MARK = `data:image/svg+xml,${encodeURIComponent(SVG)}`;

/** The name the mark stands for, read out with the house message. */
export const AWAITFUL_NAME = 'Awaitful';
