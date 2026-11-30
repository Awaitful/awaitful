import { useCallback, useEffect, useState } from 'react';
import { linesPaused } from '../lib/pause';

/** Whether the person paused sponsored lines in this browser, kept current; null until read. */
export function usePaused(): [boolean | null, (paused: boolean) => void] {
  const [paused, setPausedState] = useState<boolean | null>(null);
  useEffect(() => {
    void linesPaused.getValue().then(setPausedState);
    return linesPaused.watch(next => setPausedState(next ?? false));
  }, []);
  const set = useCallback((next: boolean) => {
    setPausedState(next);
    void linesPaused.setValue(next);
  }, []);
  return [paused, set];
}
