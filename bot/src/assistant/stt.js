import { wav16k } from './audio.js';

/** How long one clip may take. A busy GPU (a local model working) can make whisper slow for a while. */
export const STT_TIMEOUT_MS = 60_000;

// OpenAI-compatible transcription client. Never throws; failures are counted.
// lastError carries only a short reason (status code or error name), never audio or text.
// ok turns false only after `failAfter` failed clips in a row, so one slow moment doesn't raise the warning.
export function createTranscriber({
  url,
  key,
  model,
  language,
  fetch = globalThis.fetch,
  timeoutMs = STT_TIMEOUT_MS,
  failAfter = 3,
  healthTimeoutMs = 5000,
}) {
  const base = String(url).replace(/\/+$/, '');
  const endpoint = `${base}/v1/audio/transcriptions`;
  const state = { ok: true, dropped: 0, lastError: null, lastMs: 0, failures: 0 };

  function fail(reason) {
    state.failures += 1;
    if (state.failures >= failAfter) state.ok = false;
    state.dropped += 1;
    state.lastError = reason;
  }

  function reset() {
    state.ok = true;
    state.failures = 0;
    state.lastError = null;
  }

  const errorName = (err) => (err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout' : (err?.name || 'Error'));

  async function transcribe(pcm16k, { prompt } = {}) {
    const started = Date.now();
    try {
      const form = new FormData();
      form.append('file', new Blob([wav16k(pcm16k)], { type: 'audio/wav' }), 'clip.wav');
      form.append('model', model || 'whisper-1');
      form.append('response_format', 'json');
      if (language) form.append('language', language);
      // Names the transcriber should know (OpenAI-compatible `prompt`; the local server uses them as hotwords).
      if (prompt) form.append('prompt', prompt);
      const headers = {};
      if (key) headers.authorization = `Bearer ${key}`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        fail(`transcriber HTTP ${res.status}`);
        return null;
      }
      const data = await res.json();
      reset();
      const text = typeof data?.text === 'string' ? data.text.trim() : '';
      return text || null;
    } catch (err) {
      fail(`transcriber request failed (${errorName(err)})`);
      return null;
    } finally {
      state.lastMs = Date.now() - started;
    }
  }

  /**
   * Asks the server's /health right now; a healthy answer clears the warning (unless `reset: false`, for
   * background checks: a server can answer /health while its clips still fail). Never throws.
   */
  async function check({ reset: clear = true } = {}) {
    try {
      const headers = key ? { authorization: `Bearer ${key}` } : {};
      const res = await fetch(`${base}/health`, { headers, signal: AbortSignal.timeout(healthTimeoutMs) });
      await res.body?.cancel?.().catch(() => {});
      if (!res.ok) return { up: false, reason: `HTTP ${res.status}` };
      if (clear) reset();
      return { up: true };
    } catch (err) {
      return { up: false, reason: errorName(err) === 'timeout' ? 'timeout' : 'not reachable' };
    }
  }

  return {
    transcribe,
    check,
    reset,
    status: () => ({ ok: state.ok, dropped: state.dropped, lastError: state.lastError, lastMs: state.lastMs }),
  };
}
