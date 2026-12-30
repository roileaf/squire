import { loadAssistantConfig } from './config.js';
import path from 'node:path';
import { createTranscriber } from './stt.js';
import { createSttProcess } from './stt-process.js';
import { createLlm, runClaude } from './llm.js';
import { createConversations } from './conversations.js';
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

  const transcriber = createTranscriber(cfg.stt);
  // With ASSISTANT_STT_COMMAND set, the bot runs the transcriber itself (output to logs/whisper.log).
  const sttProcess = cfg.stt.command
    ? createSttProcess({ command: cfg.stt.command, health: () => transcriber.check({ reset: false }), logFile: path.resolve('logs', 'whisper.log') })
    : null;
  const assistant = createAssistant({
    client,
    voice: { joinVoiceChannel, entersState, VoiceConnectionStatus, EndBehaviorType },
    makeDecoder,
    transcriber,
    sttProcess,
    llm: createLlm(cfg.llm),
    // Saved in the bot's data dir so a restart or a failed summary loses nothing (see transcript.js).
    transcript: await openTranscript({ dataDir }),
    optOut: await createOptOutStore(dataDir),
    models: { fast: cfg.llm.fast, deep: cfg.llm.deep, chat: cfg.llm.chat },
    fastLlm: cfg.fast ? { llm: createLlm(cfg.fast.llm), model: cfg.fast.model } : undefined,
    conversations: cfg.claudeFolders.length ? createConversations({ folders: cfg.claudeFolders, claude: (args, options) => runClaude(cfg.llm, args, options) }) : undefined,
    summarizer: cfg.summary ? { llm: createLlm(cfg.summary.llm), model: cfg.summary.model, chunkChars: cfg.summary.chunkChars } : undefined,
  });
  // Not awaited: whisper takes ~25 s to load and the bot shouldn't wait for it.
  sttProcess?.start().catch(() => {});
  return { assistant };
}
