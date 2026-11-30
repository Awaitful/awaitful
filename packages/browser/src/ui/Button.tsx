import type { ComponentProps } from 'react';
import styles from './Button.module.css';

/** Everything a <button> takes, `ref` included (a plain prop since React 19). */
type Props = ComponentProps<'button'> & {
  variant?: 'solid' | 'outline' | 'ghost';
  size?: 'sm' | 'md' | 'lg';
  /** Fill the width of its container. */
  block?: boolean;
};

export function Button({ variant = 'solid', size = 'md', block = false, className, type = 'button', ...props }: Props) {
  return (
    <button
      type={type}
      className={className ? `${styles.button} ${className}` : styles.button}
      data-variant={variant}
      data-size={size}
      data-block={block}
      {...props}
    />
  );
}
