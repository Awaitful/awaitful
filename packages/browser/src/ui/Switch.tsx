import styles from './Switch.module.css';

/**
 * The website's switch (packages/web/src/components/ui/Switch.tsx): a native button with the switch
 * role, so a screen reader hears its name and whether it is on. A disabled switch stays focusable
 * (aria-disabled rather than the native attribute): turning a site off can make that same switch
 * unavailable, and keyboard focus must not drop out of the popup when it does.
 */
export function Switch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The control's accessible name, such as the site it turns on. */
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-disabled={disabled || undefined}
      data-checked={checked || undefined}
      className={styles.switch}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
    >
      <span className={styles.thumb} />
    </button>
  );
}
