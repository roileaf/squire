import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';

/**
 * A small fetch for model servers, with no limit on how long the reply takes to start.
 * Node's built-in fetch gives up when the response headers take more than 5 minutes, and a
 * local model reading a long transcript on a busy PC (the game running beside it) takes longer
 * than that before its first word. Returns what askOpenAi reads: { status, ok, body }, where
 * body is a web ReadableStream. The signal still cancels it.
 */
export function localFetch(url, { method = 'GET', headers = {}, body, signal } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.request(target, { method, headers, signal }, (res) => {
      resolve({
        status: res.statusCode,
        ok: res.statusCode >= 200 && res.statusCode < 300,
        body: Readable.toWeb(res),
      });
    });
    req.on('error', reject);
    if (body != null) req.write(body);
    req.end();
  });
}
