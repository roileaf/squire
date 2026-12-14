import { loadAssistantConfig } from './config.js';
import { createTranscriber } from './stt.js';
import { createLlm } from './llm.js';
import { openTranscript } from './transcript.js';
import { createOptOutStore } from './optout.js';
import { createAssistant } from './service.js';

/**
 * Build the live assistant. Only imported when ASSISTANT=on, so the voice
 * libraries are never loaded otherwise.
 */
export async function createAssistantRuntime({ env, client, dataDir }) {
  const cfg = loadAssistantConfig(env);
  if (!cfg.enabled) throw new Error('assistant is not enabled');

  const { joinVoiceChannel, entersState, VoiceConnectionStatus, EndBehaviorType } = await import('@discordjs/voice');
  const { default: OpusScript } = await import('opusscript');

  const makeDecoder = () => {
    const d = new OpusScript(48000, 2, OpusScript.Application.VOIP);
    return { decode: (p) => Buffer.from(d.decode(p)), delete: () => d.delete() };
  };

  const assistant = createAssistant({
    client,
    voice: { joinVoiceChannel, entersState, VoiceConnectionStatus, EndBehaviorType },
    makeDecoder,
    transcriber: createTranscriber(cfg.stt),
    llm: createLlm(cfg.llm),
    // Saved in the bot's data dir so a restart or a failed summary loses nothing (see transcript.js).
    transcript: await openTranscript({ dataDir }),
    optOut: await createOptOutStore(dataDir),
    models: { fast: cfg.llm.fast, deep: cfg.llm.deep },
    fastLlm: cfg.fast ? { llm: createLlm(cfg.fast.llm), model: cfg.fast.model } : undefined,
    summarizer: cfg.summary ? { llm: createLlm(cfg.summary.llm), model: cfg.summary.model, chunkChars: cfg.summary.chunkChars } : undefined,
  });
  return { assistant };
}
