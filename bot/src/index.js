import fs from 'node:fs/promises';
import os from 'node:os';
import { Client, Events, GatewayIntentBits, REST, Routes } from 'discord.js';
import { loadConfig, loadDotEnv, insideFoundryModule } from './config.js';
import { createStore } from './store.js';
import { createSearchStore } from './search-store.js';
import { createMapStore } from './map-store.js';
import { buildServer } from './http.js';
import { createHandlers } from './handlers.js';
import { canReadMessages } from './typed-rolls.js';
import { readAssistantConfig, startAssistant } from './assistant/startup.js';
import { connectorConfig, createConnector } from './connector.js';
import { openChoice } from './connector-choice.js';
import { foundryContext } from './connector-foundry.js';
import { comfyConfig, createPainter } from './comfy.js';

if (insideFoundryModule(process.cwd()) && process.env.ALLOW_INSIDE_FOUNDRY !== '1') {
  console.error(
    '[squire] Refusing to start: this folder is inside a Foundry module, and Foundry serves module files publicly ' +
      '(your .env token and data/ would be downloadable). Copy the bot/ folder somewhere outside Foundry\'s Data folder and run it there. ' +
      '(Set ALLOW_INSIDE_FOUNDRY=1 to override, e.g. for local testing with no secrets.)',
  );
  process.exit(1);
}

// Discord allows 3 s to answer. A Windows scheduled task runs below normal priority, so on a busy PC the bot
// got no CPU for seconds at a time and commands failed with "The application did not respond". It uses very little CPU.
try {
  os.setPriority(os.constants.priority.PRIORITY_ABOVE_NORMAL);
} catch {
  // Linux hosts only let root raise it; the default is fine there.
}

loadDotEnv();
const config = loadConfig();
const store = await createStore(config.dataDir);
const search = await createSearchStore(config.dataDir);
const maps = await createMapStore(config.dataDir);

// A broken assistant config only disables the assistant (and its voice intent); the bot still starts.
const acfg = readAssistantConfig(process.env);
const intents = [GatewayIntentBits.Guilds];
if (acfg.enabled) intents.push(GatewayIntentBits.GuildVoiceStates);
let typedRolls = false;
if (config.typedRolls) {
  try {
    const app = await new REST({ timeout: 10_000 }).setToken(config.discordToken).get(Routes.currentApplication());
    typedRolls = canReadMessages(app.flags);
    if (!typedRolls) console.warn('[squire] TYPED_ROLLS is on, but Message Content Intent is off (Discord developer portal > Bot). Pasted /r messages are ignored.');
  } catch (err) {
    console.warn('[squire] Could not check Message Content Intent, so pasted /r messages are ignored:', err?.message ?? 'error');
  }
  if (typedRolls) intents.push(GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent);
}
const client = new Client({ intents });
const handlers = createHandlers({ store, search, maps, gmIds: config.gmIds, allowedChannels: config.allowedChannels, client });

const assistant = await startAssistant({ acfg, env: process.env, client, dataDir: config.dataDir });

const app = buildServer({
  store,
  search,
  maps,
  assistant,
  token: config.foundryToken,
  origin: config.foundryOrigin,
  logger: { level: 'warn' },
  onActionsDone: (actions) => handlers.onActionsDone(actions),
});
await app.listen({ port: config.port, host: '0.0.0.0' });
console.log(`[squire] HTTP API listening on :${config.port}`);

// Claude's apps reach this through a web server on this computer; a problem here never stops the bot.
let connector = null;
try {
  const ccfg = connectorConfig(process.env);
  if (ccfg && !assistant) console.warn('[squire] CONNECTOR_KEY is set, but the assistant is off: no connector.');
  if (ccfg && assistant) {
    // With several campaigns it can't tell whose table talk to send along.
    const world = () => (store.listSnapshots().length === 1 ? store.listSnapshots()[0].worldId : '');
    const foundry = (question) => {
      const id = world();
      return foundryContext({ snapshot: store.getSnapshot(id), scene: maps.get(id), entries: search.entries(id), question });
    };
    let painter = null;
    try {
      const comfy = comfyConfig(process.env);
      if (comfy) painter = createPainter({ url: comfy.url, workflow: await fs.readFile(comfy.file, 'utf8') });
    } catch (err) {
      console.warn(`[squire] Pictures are off: ${err?.message ?? err}`);
    }
    connector = createConnector({ assistant, key: ccfg.key, world, foundry, painter, choice: await openChoice(config.dataDir) });
    await connector.listen({ port: ccfg.port, host: '127.0.0.1' });
    console.log(`[squire] Claude connector on 127.0.0.1:${ccfg.port}/mcp`);
  }
} catch (err) {
  console.warn(`[squire] Claude connector disabled: ${err?.message ?? err}`);
}

const guarded = (fn) => async (...args) => {
  try {
    await fn(...args);
  } catch (err) {
    console.warn('[squire] assistant:', err?.message ?? 'error');
  }
};

if (assistant) {
  client.on(Events.VoiceStateUpdate, guarded((a, b) => assistant.onVoiceStateUpdate(a, b)));
}

client.on(Events.InteractionCreate, (i) => {
  if (assistant && i.isChatInputCommand() && i.commandName === 'assistant') return guarded((x) => assistant.onCommand(x))(i);
  if (i.isChatInputCommand()) return handlers.onCommand(i);
  if (i.isAutocomplete()) return handlers.onAutocomplete(i);
  if (i.isButton()) return handlers.onButton(i);
  if (i.isStringSelectMenu()) return handlers.onSelect(i);
  if (i.isModalSubmit()) return handlers.onModal(i);
});
if (typedRolls) client.on(Events.MessageCreate, (m) => handlers.onMessage(m));
client.once(Events.ClientReady, (c) => console.log(`[squire] Logged in to Discord as ${c.user.tag}${typedRolls ? ' (pasted /r messages are rolled too)' : ''}`));
// Commands used while the connection is down arrive too late to answer, so the log says when that was.
const connection = (text) => console.log(`[squire] ${new Date().toISOString()} Discord connection ${text}`);
client.on(Events.ShardReconnecting, () => connection('lost, reconnecting'));
client.on(Events.ShardResume, (_, replayed) => connection(`back (${replayed} missed events)`));
client.on(Events.ShardError, (err) => connection(`error: ${err?.message ?? err}`));
// Read after the answer, so a slow answer only makes the check more lenient.
try {
  const res = await fetch('https://discord.com/api/v10/gateway', { signal: AbortSignal.timeout(5000) });
  const discordTime = Date.parse(res.headers.get('date'));
  if (discordTime) handlers.clockAhead(Date.now() - discordTime);
} catch {
  // Not reachable right now: the first commands set the baseline instead.
}
await client.login(config.discordToken);

const shutdown = async () => {
  // The last few seconds of transcript are still waiting to be written.
  await assistant?.flush?.().catch(() => {});
  // A transcriber the bot runs goes down with it (the whole process tree).
  await assistant?.close?.().catch(() => {});
  await client.destroy();
  await connector?.close().catch(() => {});
  await app.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
