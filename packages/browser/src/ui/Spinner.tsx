import styles from './Spinner.module.css';

/**
 * Always drawn beside words that say what is happening ("Waiting for your approval"), so it is hidden
 * from screen readers rather than announced a second time.
 */
export function Spinner({ size = 18 }: { size?: number }) {
  return <span className={styles.spinner} style={{ width: size, height: size }} aria-hidden />;
}
