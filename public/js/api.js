/** Small fetch wrapper that turns API errors into Error objects with .code and .message. */
export async function api(path, { method = 'GET', form = null, body = null, signal } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: form || (body ? JSON.stringify(body) : undefined),
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    const e = new Error('Could not reach the SK Remove server. Check that it is running and try again.');
    e.code = 'NETWORK';
    throw e;
  }
  const type = res.headers.get('content-type') || '';
  let data = null;
  if (type.includes('application/json')) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const message = data?.error?.message || `Request failed (${res.status}). Try again.`;
    const e = new Error(message);
    e.code = data?.error?.code || 'HTTP';
    e.status = res.status;
    throw e;
  }
  return data;
}

export async function fetchBlob(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) {
    const e = new Error('Could not load the processed file.');
    e.code = 'FETCH';
    throw e;
  }
  return res.blob();
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
