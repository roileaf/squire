import { loadAssistantConfig } from './config.js';

// Startup wiring for the live assistant. Nothing here may stop the bot: a broken
// assistant config or runtime only disables the assistant.

const disabled = (warn, err) => warn(`[squire] Live assistant disabled: ${err?.message ?? 'error'}`);

/** The assistant config, or { enabled: false } (with a warning) when it is invalid. */
export function readAssistantConfig(env = process.env, warn = console.warn) {
  try {
    return loadAssistantConfig(env);
  } catch (err) {
    disabled(warn, err);
    return { enabled: false };
  }
}

/** Builds the assistant runtime; returns null when off or when it cannot start. */
export async function startAssistant({
  acfg,
  env = process.env,
  client,
  dataDir,
  // Imported only when on, so the voice libraries never load otherwise.
  load = () => import('./index.js'),
  log = console.log,
  warn = console.warn,
}) {
  if (!acfg?.enabled) return null;
  try {
    const host = new URL(acfg.stt.url).host;
    const { createAssistantRuntime } = await load();
    const { assistant } = await createAssistantRuntime({ env, client, dataDir });
    const fast = acfg.fast ? `, fast: ${acfg.fast.llm.provider} ${acfg.fast.model}` : '';
    const summary = acfg.summary ? `, summary: ${acfg.summary.llm.provider} ${acfg.summary.model}` : '';
    log(`[squire] Live assistant on (stt: ${host}, llm: ${acfg.llm.provider}${fast}${summary})`);
    return assistant;
  } catch (err) {
    disabled(warn, err);
    return null;
  }
}
