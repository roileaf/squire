import { createCanvas, loadImage } from '@napi-rs/canvas';
import { AssistantError } from './assistant/llm.js';

// Pictures from the GM's own ComfyUI, with the GM's own workflow: any model works. Squire only fills in the
// description and a new seed.

/** What fits in one tool result of Claude's apps, as base64 characters. */
const MAX_CHARS = 125_000;
const GIVE_UP_MS = 15 * 60_000;
const MAX_MISSED_LOOKS = 5;

/** Settings from the bot's .env, or null when pictures are off. */
export function comfyConfig(env) {
  const url = String(env.COMFY_URL ?? '').trim().replace(/\/+$/, '');
  if (!url) return null;
  const file = String(env.COMFY_WORKFLOW ?? '').trim();
  if (!file) throw new Error('COMFY_URL needs COMFY_WORKFLOW: the workflow file saved with Export (API)');
  return { url, file };
}

const notRunning = () => new AssistantError("ComfyUI isn't running on the bot's computer. Start it and ask again.", 503);
const failed = () => new AssistantError('ComfyUI could not make this picture. Its own window or log says why.', 502);

/** The workflow with %prompt% and %seed% filled in. */
function fill(value, prompt, seed) {
  if (value === '%seed%') return seed;
  if (typeof value === 'string') return value.replaceAll('%prompt%', () => prompt);
  if (Array.isArray(value)) return value.map((v) => fill(v, prompt, seed));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, prompt, seed)]));
  return value;
}

/** The picture as a JPEG small enough for the chat; the full one stays in ComfyUI's output folder. */
async function shrink(buffer) {
  const image = await loadImage(buffer);
  for (let side = 1024; ; side = Math.round(side * 0.75)) {
    const k = Math.min(1, side / Math.max(image.width, image.height));
    const canvas = createCanvas(Math.max(1, Math.round(image.width * k)), Math.max(1, Math.round(image.height * k)));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [85, 70, 55]) {
      const data = canvas.toBuffer('image/jpeg', quality).toString('base64');
      if (data.length <= MAX_CHARS || side < 100) return { data, mimeType: 'image/jpeg' };
    }
  }
}

/** workflow: the text of a file saved with Export (API). Throws when it can't be used. */
export function createPainter({ url, workflow, pollMs = 1500 }) {
  let nodes;
  try {
    nodes = JSON.parse(workflow);
  } catch {
    throw new Error('the ComfyUI workflow file is not valid JSON');
  }
  if (!workflow.includes('%prompt%')) throw new Error('the ComfyUI workflow needs %prompt% where the description goes');

  const request = (path, options) => fetch(`${url}${path}`, { ...options, signal: AbortSignal.timeout(30_000) });

  /** The picture that came out of a job. */
  async function wait(id) {
    const until = Date.now() + GIVE_UP_MS;
    let missed = 0;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, pollMs));
      let job;
      try {
        const res = await request(`/history/${encodeURIComponent(id)}`);
        job = (await res.json())[id];
        missed = 0;
      } catch {
        // It can be too busy to answer for a moment.
        if (++missed >= MAX_MISSED_LOOKS) throw notRunning();
        continue;
      }
      if (!job) continue;
      const image = Object.values(job.outputs ?? {}).flatMap((o) => o.images ?? []).sort((a, b) => (b.type === 'output') - (a.type === 'output'))[0];
      if (job.status?.status_str === 'error' || !image) throw failed();
      return image;
    }
    throw new AssistantError('ComfyUI needed too long for this picture.', 504);
  }

  return {
    /** A picture of the description: { data, mimeType }, data in base64. */
    async paint(description) {
      const prompt = fill(nodes, description, Math.floor(Math.random() * 2 ** 48));
      let res;
      try {
        res = await request('/prompt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt }) });
      } catch {
        throw notRunning();
      }
      if (!res.ok) throw failed();
      const { filename, subfolder = '', type = 'output' } = await wait((await res.json()).prompt_id);
      const picture = await request(`/view?${new URLSearchParams({ filename, subfolder, type })}`);
      if (!picture.ok) throw failed();
      return shrink(Buffer.from(await picture.arrayBuffer()));
    },
  };
}
