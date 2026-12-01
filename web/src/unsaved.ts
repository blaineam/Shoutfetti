// Lets an editor ask before its unsaved work is left behind.
import { useEffect } from 'react';

let unsaved = false;

export const mayLeave = () => !unsaved || confirm('Leave without saving your changes?');

export function useUnsaved(dirty: boolean) {
  useEffect(() => {
    unsaved = dirty;
    const warn = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); };
    addEventListener('beforeunload', warn);
    return () => {
      unsaved = false;
      removeEventListener('beforeunload', warn);
    };
  }, [dirty]);
}
