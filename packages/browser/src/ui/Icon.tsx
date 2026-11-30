import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { iconProps, type IconSizeToken } from '@awaitful/shared';

/** A HugeIcons glyph at a size token, with the stroke that keeps its ink at the native 1.5px. */
export function Icon({ icon, size = 'sm', className }: { icon: IconSvgElement; size?: IconSizeToken; className?: string | undefined }) {
  return <HugeiconsIcon icon={icon} {...iconProps(size)} primaryColor="currentColor" className={className} aria-hidden />;
}
