import path from 'node:path';

const PROVIDERS = ['claude-code', 'anthropic', 'openai'];

// Claude Code takes short aliases; the Anthropic Messages API needs full model ids.
// openai is any OpenAI-compatible server (Ollama, LM Studio, llama.cpp); defaults suit Ollama.
const DEFAULT_MODELS = {
  'claude-code': { fast: 'haiku', deep: 'sonnet' },
  anthropic: { fast: 'claude-haiku-5-5', deep: 'claude-sonnet-5-5' },
  openai: { fast: 'gemma3:12b', deep: 'gemma3:12b' },
};
const API_ALIASES = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5' };
const OPENAI_URL = 'http://127.0.0.1:11434/v1';
// Local models get the transcript in parts this size (characters), so it fits a modest context window.
const LOCAL_CHUNK_CHARS = 12000;

function model(provider, value, kind) {
  const m = String(value || '').trim() || DEFAULT_MODELS[provider][kind];
  return provider === 'anthropic' ? API_ALIASES[m.toLowerCase()] ?? m : m;
}

function url(value, fallback, name) {
  const u = String(value || fallback).trim().replace(/\/+$/, '');
  try {
    new URL(u);
  } catch {
    throw new Error(`${name} is not a valid URL`);
  }
  return u;
}

function provider(value, fallback, name) {
  const p = String(value || fallback).trim();
  if (!PROVIDERS.includes(p)) throw new Error(`${name} must be ${PROVIDERS.join('|')}, got "${p}"`);
  return p;
}

/** ASSISTANT_CLAUDE_FOLDERS: full paths separated by ";" (quotes allowed). */
function claudeFolders(value) {
  const list = String(value || '').split(';').map((f) => f.trim().replace(/^"(.*)"$/, '$1').trim()).filter(Boolean);
  for (const f of list) if (!path.isAbsolute(f)) throw new Error(`ASSISTANT_CLAUDE_FOLDERS: "${f}" is not a full path`);
  return list;
}

/** Connection settings for one provider (no model choice). */
function connection(p, env, { urlValue, urlName, key }) {
  const apiKey = p === 'anthropic' ? (env.ANTHROPIC_API_KEY || '').trim() : p === 'openai' ? String(key || '').trim() : '';
  if (p === 'anthropic' && !apiKey) throw new Error('ASSISTANT_LLM=anthropic needs ANTHROPIC_API_KEY');
  const out = { provider: p, apiKey, claudePath: env.CLAUDE_PATH || 'claude' };
  if (p === 'openai') {
    out.url = url(urlValue, OPENAI_URL, urlName);
    // Low temperature keeps small models closer to the journals.
    const t = Number.parseFloat(env.ASSISTANT_LLM_TEMPERATURE);
    out.temperature = Number.isFinite(t) ? t : 0.2;
    out.think = env.ASSISTANT_LLM_THINK === 'on';
  }
  return out;
}

/**
 * Read the live GM assistant config from env. Everything is off unless ASSISTANT=on.
 * Throws on an unknown provider, anthropic without a key, or a malformed URL.
 * ASSISTANT_SUMMARY_LLM optionally sends session summaries to another provider (e.g. a local model).
 */
export function loadAssistantConfig(env = process.env) {
  if (env.ASSISTANT !== 'on') return { enabled: false };
  const p = provider(env.ASSISTANT_LLM, 'claude-code', 'ASSISTANT_LLM');
  const llm = {
    ...connection(p, env, { urlValue: env.ASSISTANT_LLM_URL, urlName: 'ASSISTANT_LLM_URL', key: env.ASSISTANT_LLM_KEY }),
    fast: model(p, env.ASSISTANT_MODEL_FAST, 'fast'),
    deep: model(p, env.ASSISTANT_MODEL_DEEP, 'deep'),
    // Deep questions in a Claude conversation (claude-code only).
    ...(p === 'claude-code' ? { chat: String(env.ASSISTANT_MODEL_CHAT || '').trim() || 'opus' } : {}),
  };

  /** An optional second provider for one job (ASSISTANT_<NAME>_LLM / _MODEL / _URL / _KEY), or null. */
  const override = (name) => {
    const raw = String(env[`ASSISTANT_${name}_LLM`] || '').trim();
    if (!raw) return null;
    const op = provider(raw, '', `ASSISTANT_${name}_LLM`);
    const sameServer = op === 'openai' && p === 'openai';
    return {
      llm: connection(op, env, {
        urlValue: env[`ASSISTANT_${name}_URL`] || (sameServer ? env.ASSISTANT_LLM_URL : ''),
        urlName: `ASSISTANT_${name}_URL`,
        key: env[`ASSISTANT_${name}_KEY`] || (sameServer ? env.ASSISTANT_LLM_KEY : ''),
      }),
      model: model(op, env[`ASSISTANT_${name}_MODEL`], 'deep'),
    };
  };

  // Fast answers (quick buttons, Fast questions) on another provider; NPC lines and Deep stay on ASSISTANT_LLM.
  const fast = override('FAST');
  const summary = override('SUMMARY');
  if (summary) {
    const chunk = Number.parseInt(env.ASSISTANT_SUMMARY_CHUNK_CHARS, 10);
    summary.chunkChars = chunk > 0 ? chunk : summary.llm.provider === 'openai' ? LOCAL_CHUNK_CHARS : 0;
  }

  return {
    enabled: true,
    stt: {
      url: url(env.ASSISTANT_STT_URL, 'http://127.0.0.1:8790', 'ASSISTANT_STT_URL'),
      key: env.ASSISTANT_STT_KEY || '',
      model: env.ASSISTANT_STT_MODEL || '',
      language: env.ASSISTANT_STT_LANGUAGE || '',
      // Optional: the full command that starts the local transcriber; set, the bot runs it (see stt-process.js).
      command: String(env.ASSISTANT_STT_COMMAND || '').trim(),
    },
    llm,
    fast,
    summary,
    // Folders whose Claude Code conversations the GM can continue in Foundry (none: the feature is off).
    claudeFolders: p === 'claude-code' ? claudeFolders(env.ASSISTANT_CLAUDE_FOLDERS) : [],
  };
}
