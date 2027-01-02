// The card Claude's apps show for Squire (MCP Apps): an answer with a Copy scene button under the scene for the
// players, the list of conversations to tap one, or a picture. Claude is told not to repeat it (see connector.js).
// It runs in a closed frame in the chat, reads the answer Claude hands it, and contacts nothing else;
// a tap on a conversation goes to Squire through Claude.

/** Claude may keep the card of an address, so a changed card needs a new one. */
export const CARD_URI = 'ui://squire/scene-4.html';
export const CARD_MIME = 'text/html;profile=mcp-app';

/**
 * An answer in parts, in order: [{ scene, text }]. Scenes are the passages for the players: runs of "> " lines, or,
 * when the model forgot those marks, what stands before the notes for the GM. Same rules as sceneTexts in the
 * module's assistant-ui.js.
 * It is also pasted into the card, so it can use nothing from outside itself.
 */
export function partsOf(text) {
  const notesHeading = /^\s*(?:#+\s*|\*\*)(?:רק\s+)?(?:בשבילך|בשביל המנחה|לעיניך|for you|for the gm|gm only|gm notes)(?![\p{L}\d])[^.,]{0,20}$/iu;
  const rule = /^\s*-{3,}\s*$/;
  const links = /\[\[([^[\]|\n]{1,80})(?:\|[^[\]\n]{1,120})?\]\]/g;
  let lines = String(text ?? '').replace(links, (_, shown) => shown.trim()).split(/\r?\n/);
  const notes = lines.findIndex((l) => notesHeading.test(l));
  if (notes >= 0 && !lines.some((l) => /^\s*>/.test(l))) {
    const isText = (l) => l.trim() && !rule.test(l);
    const scene = lines.slice(0, notes).filter(isText);
    if (scene.length > 1 && !scene.some((l) => /^\s*[-•*]\s+/.test(l))) lines = lines.map((l, i) => (i < notes && isText(l) ? `> ${l}` : l));
  }
  const parts = [];
  let open = null;
  for (const line of lines) {
    const scene = /^\s*>/.test(line);
    const said = scene ? line.replace(/^\s*>\s?/, '').trimEnd() : line.trimEnd();
    if (!said.trim() || rule.test(said)) open?.lines.push('');
    else {
      if (open?.scene !== scene) parts.push(open = { scene, lines: [] });
      open.lines.push(said);
    }
  }
  return parts.map((p) => ({ scene: p.scene, text: p.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() }));
}

/** Comes before the conversation's name, at the end of the note for Claude under an answer. */
export const TITLE_MARK = '\nConversation: ';

/** The list of conversations as text, for Claude and the card: [{ title, current }]. */
export const listText = (list) => ['Squire conversations (→ marks the one in use):', ...list.map((c) => `${c.current ? '→' : '-'} ${c.title.replace(/\s+/g, ' ')}`)].join('\n');

/** That text back as [{ title, current }]; null when it is something else. Also pasted into the card. */
export function listOf(text) {
  const [head, ...rows] = String(text ?? '').split('\n');
  if (!head.startsWith('Squire conversations (')) return null;
  return rows.map((row) => ({ title: row.slice(2), current: row.startsWith('→') }));
}

/** The conversation an answer came from, or ''. Also pasted into the card. */
export function titleOf(content) {
  for (const c of (content ?? []).slice(1)) {
    const title = /^Status: shown in a card\.[\s\S]*\nConversation: (.+)$/.exec(c.text ?? '')?.[1];
    if (title) return title;
  }
  return '';
}

/** What the card does; runs in the frame, never here. */
function runCard() {
  const root = document.getElementById('card');
  const send = (message) => window.parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
  let started = false;
  const resized = () => started && send({
    method: 'ui/notifications/size-changed',
    params: { width: document.documentElement.scrollWidth, height: Math.ceil(root.getBoundingClientRect().height) },
  });

  const make = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
  };

  function select(el) {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  /** The old way first: it has to happen during the tap, and frames often may not use the clipboard directly. */
  async function copy(text, shown) {
    let done = false;
    const give = (e) => {
      e.clipboardData.setData('text/plain', text);
      e.preventDefault();
      done = true;
    };
    document.addEventListener('copy', give);
    select(shown);
    try { document.execCommand('copy'); } catch { /* the other way may work */ }
    document.removeEventListener('copy', give);
    if (!done) {
      try {
        await navigator.clipboard.writeText(text);
        done = true;
      } catch { /* left selected, for the person to copy */ }
    }
    if (done) window.getSelection().removeAllRanges();
    return done;
  }

  /** One part of the answer: a paragraph for each line, with bold, headings and lists. */
  function written(text, className) {
    const el = make('div', className);
    for (const line of text.split('\n').filter((l) => l.trim())) {
      const item = /^(\s*)[-•*]\s+(.*)$/.exec(line);
      const heading = /^\s*#+\s+(.*)$/.exec(line);
      const p = make('p', item ? 'item' : '');
      if (item) p.style.marginInlineStart = `${1.2 + Math.min(3, Math.floor(item[1].length / 2)) * 1.2}em`;
      const said = item?.[2] ?? heading?.[1] ?? line;
      said.split('**').forEach((part, i) => part && p.append(heading || i % 2 ? make('strong', '', part) : part));
      el.append(p);
    }
    return el;
  }

  function copyButton(text, shown, label) {
    const button = make('button', '', label);
    button.type = 'button';
    button.addEventListener('click', async () => {
      const done = await copy(text, shown);
      button.textContent = done ? 'Copied' : 'Selected: now copy it yourself';
      setTimeout(() => { button.textContent = label; }, done ? 2000 : 8000);
    });
    return button;
  }

  /** Requests to Claude's app, by id. 1 is the start. */
  const waiting = new Map();
  let lastId = 1;
  const ask = (method, params) => new Promise((resolve, reject) => {
    const id = ++lastId;
    waiting.set(id, { resolve, reject });
    send({ id, method, params });
  });
  let canCall = false;

  /** Tells Squire itself; an app that can't do that gets it as a message in the chat. True when Squire knows. */
  async function choose(title) {
    if (canCall) {
      try {
        const result = await ask('tools/call', { name: 'squire_choose', arguments: { conversation: title } });
        if (!result?.isError) return true;
      } catch { /* the other way may work */ }
    }
    const result = await ask('ui/message', { role: 'user', content: [{ type: 'text', text: `Squire: "${title}"` }] });
    if (result?.isError) throw new Error('refused');
    return false;
  }

  function showList(list, unsent) {
    root.dir = 'ltr';
    const status = make('p', 'status', unsent ? 'Which conversation is this for?' : 'Messages go to the marked conversation. Tap to change it.');
    status.setAttribute('role', 'status');
    const box = make('div', 'list');
    for (const { title, current } of list) {
      const button = make('button', 'pick', title);
      button.type = 'button';
      button.dir = 'auto';
      button.setAttribute('aria-pressed', String(current));
      button.addEventListener('click', async () => {
        for (const b of box.children) b.disabled = true;
        status.textContent = 'One moment…';
        try {
          if (await choose(title)) {
            for (const b of box.children) b.setAttribute('aria-pressed', String(b === button));
            status.textContent = unsent ? 'Chosen. Now write "send it" in the chat.' : 'Chosen. Your next messages go there.';
          } else status.textContent = 'Claude passes it on.';
        } catch {
          status.textContent = `Write in the chat: use "${title}" on Squire.`;
        }
        for (const b of box.children) b.disabled = false;
        resized();
      });
      box.append(button);
    }
    root.append(status, box);
  }

  function show(result) {
    started = true;
    const content = result?.content ?? [];
    const text = content[0]?.text ?? '';
    const list = listOf(text);
    const picture = content.find((c) => c.type === 'image' && /^image\/(jpeg|png|webp)$/.test(c.mimeType));
    root.replaceChildren();
    if (result?.isError) { /* Claude tells it */ }
    else if (picture) {
      const img = make('img');
      img.alt = 'The picture from ComfyUI';
      img.addEventListener('load', resized);
      img.src = `data:${picture.mimeType};base64,${picture.data}`;
      root.append(img);
    } else if (list) showList(list, /Nothing was sent/.test(content[1]?.text ?? ''));
    else if (text.trim() && !/^(Squire|ComfyUI) is still /.test(text)) {
      const title = titleOf(content);
      // One direction for it all, so a line that starts with an English word stays in place in a Hebrew answer.
      root.dir = (text.match(/[\u0590-\u07ff]/g)?.length ?? 0) * 3 > text.length ? 'rtl' : 'ltr';
      if (title) root.append(make('p', 'title', title));
      const parts = partsOf(text);
      for (const { scene, text: said } of parts) {
        const shown = written(said, scene ? 'scene' : 'notes');
        root.append(shown);
        if (scene) root.append(copyButton(said, shown, 'Copy scene'));
      }
      if (!parts.some((p) => p.scene)) root.append(copyButton(text.trim(), root.querySelector('.notes') ?? root, 'Copy answer'));
    }
    resized();
  }

  function dress(context) {
    if (context?.theme) document.documentElement.style.colorScheme = context.theme;
    for (const [name, value] of Object.entries(context?.styles?.variables ?? {})) {
      if (name.startsWith('--') && value) document.documentElement.style.setProperty(name, value);
    }
  }

  window.addEventListener('message', ({ source, data }) => {
    if (source !== window.parent || data?.jsonrpc !== '2.0') return;
    if (data.id === 1 && !data.method) {
      dress(data.result?.hostContext);
      canCall = !!data.result?.hostCapabilities?.serverTools;
      started = true;
      send({ method: 'ui/notifications/initialized', params: {} });
      resized();
    } else if (waiting.has(data.id) && !data.method) {
      const { resolve, reject } = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.error) reject(new Error('refused'));
      else resolve(data.result);
    } else if (data.method === 'ui/notifications/tool-result') show(data.params);
    else if (data.method === 'ui/notifications/host-context-changed') dress(data.params);
    else if (data.method && data.id !== undefined) send({ id: data.id, result: {} });
  });
  new ResizeObserver(resized).observe(root);
  send({
    id: 1,
    method: 'ui/initialize',
    params: { protocolVersion: '2026-01-26', appInfo: { name: 'Squire', version: '1.0.0' }, appCapabilities: { availableDisplayModes: ['inline'] } },
  });
}

const STYLE = `
:root { color-scheme: light dark; }
body { margin: 0; background: transparent; color: var(--color-text-primary, light-dark(#1f1e1d, #f5f4ef)); font: 15px/1.55 var(--font-sans, system-ui, sans-serif); }
#card { display: flow-root; }
#card:not(:empty) { padding: 14px 16px; }
.scene, .notes { margin-bottom: 12px; }
.scene { border-inline-start: 3px solid var(--color-border-primary, light-dark(#0003, #fff4)); padding-inline-start: 12px; }
button + .notes { margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--color-border-primary, light-dark(#0002, #fff3)); }
p { margin: 0 0 .6em; overflow-wrap: anywhere; }
.item { display: list-item; list-style: disc outside; }
button { display: block; min-height: 40px; padding: 0 16px; border: 0; border-radius: 10px; background: var(--color-background-inverse, light-dark(#1f1e1d, #f5f4ef)); color: var(--color-text-inverse, light-dark(#fff, #1f1e1d)); font: inherit; cursor: pointer; }
button + .scene { margin-top: 16px; }
.title, .status { margin-bottom: 10px; color: var(--color-text-secondary, light-dark(#5c5a55, #b8b5ac)); font-size: 13px; }
.list { display: grid; gap: 6px; max-height: 420px; overflow-y: auto; }
.pick { width: 100%; padding: 8px 14px; background: transparent; color: inherit; border: 1px solid var(--color-border-primary, light-dark(#0003, #fff4)); text-align: start; overflow-wrap: anywhere; }
.pick[aria-pressed="true"] { border: 2px solid currentColor; font-weight: 600; }
.pick[aria-pressed="true"]::before { content: "✓ "; }
.pick:disabled { opacity: .6; cursor: default; }
img { display: block; max-width: 100%; height: auto; border-radius: 8px; }
`;

export const CARD = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Squire</title><style>${STYLE}</style></head>
<body><main id="card"></main><script>
${partsOf}
${listOf}
${titleOf}
(${runCard})();
</script></body>
</html>
`;
