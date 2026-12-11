// Work that goes on after the request that began it has been answered (putting a big move file in). The service that hosts this
// process reads it, so it is not stopped for being idle half way through.
let working = 0;
export const isBusy = (): boolean => working > 0;
export function whileBusy<T>(work: () => Promise<T>): Promise<T> {
  working++;
  return work().finally(() => { working--; });
}
