import { useCallback, useEffect, useState } from 'react';

export async function api<T>(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('Could not reach Shoutfetti. Check that the computer running it is on.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    // Locked (or locked while this page was open): the address now answers with the page that unlocks it.
    if (response.status === 423) location.reload();
    if (response.status === 401 && !path.startsWith('/api/auth/')) dispatchEvent(new Event('signed-out'));
    throw Object.assign(new Error(data?.error ?? `The server answered ${response.status}.`), { status: response.status });
  }
  return data as T;
}

/** Sends a file as the whole request, reporting progress: videos can take a while. */
export function upload<T>(path: string, file: Blob, onProgress: (fraction: number) => void, headers: Record<string, string> = {}): Promise<T> {
  return new Promise((done, fail) => {
    const request = new XMLHttpRequest();
    request.open('POST', path);
    request.setRequestHeader('content-type', 'application/octet-stream');
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
    request.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    request.onerror = () => fail(new Error('Could not reach Shoutfetti. Check that the computer running it is on.'));
    request.onload = () => {
      let data: unknown = null;
      try {
        data = JSON.parse(request.responseText);
      } catch {
        // Not JSON: the status below says what happened.
      }
      if (request.status >= 200 && request.status < 300) done(data as T);
      else {
        if (request.status === 401) dispatchEvent(new Event('signed-out'));
        fail(new Error((data as { error?: string } | null)?.error ?? `The server answered ${request.status}.`));
      }
    };
    request.send(file);
  });
}

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    try {
      setData(await api<T>(path));
      setError('');
    } catch (e) {
      setError(message(e));
    }
  }, [path]);
  useEffect(() => void reload(), [reload]);
  return { data, error, reload };
}
