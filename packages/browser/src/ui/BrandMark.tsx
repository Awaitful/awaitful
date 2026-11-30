import type { SVGProps } from 'react';

/**
 * The Awaitful mark, inline: the slash is the A's left leg, and the chevron's right slant completes
 * the imagined A. The same drawing as the website's BrandMark and public/brand/awaitful-mark.svg, so
 * the toolbar icon, the popup and the website are one mark. It paints with currentColor.
 */
export function BrandMark({ size = 20, ...props }: { size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" fill="none" aria-hidden="true" {...props}>
      <g
        transform="translate(256 256) scale(1.32) translate(-257.5 -220)"
        stroke="currentColor"
        strokeWidth={60}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <line x1={140} y1={335} x2={250} y2={105} />
        <polyline points="255,335 315,210 375,335" />
      </g>
    </svg>
  );
}
