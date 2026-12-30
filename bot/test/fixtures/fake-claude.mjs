// Fake Claude Code CLI for tests. Reads stdin, records argv, behaves by FAKE_MODE.
import { readFileSync, writeFileSync } from 'node:fs';

// `node --test` discovers every script under test/ and runs it as a test file.
// Without FAKE_MODE (set only by assistant-llm.test.js) this is such a bare run: exit at once.
if (!process.env.FAKE_MODE) process.exit(0);
const mode = process.env.FAKE_MODE;
const argv = process.argv.slice(2);

let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { stdin += c; });
process.stdin.on('error', () => {});

// The game text of a resumed conversation is in a file that is gone once the answer is done.
const promptFile = argv[argv.indexOf('--system-prompt-file') + 1];
const fileText = argv.includes('--system-prompt-file') ? readFileSync(promptFile, 'utf8') : undefined;

const delta = (text) => JSON.stringify({
  type: 'stream_event',
  event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
});

if (mode === 'hang') {
  // Emit one delta right away, then stay alive until killed.
  if (process.env.FAKE_ARGV_FILE) writeFileSync(process.env.FAKE_ARGV_FILE, JSON.stringify({ argv, stdin: '' }));
  process.stdout.write(delta('first') + '\n');
  setInterval(() => {}, 1000);
} else {
  process.stdin.on('end', () => {
    if (process.env.FAKE_ARGV_FILE) writeFileSync(process.env.FAKE_ARGV_FILE, JSON.stringify({ argv, stdin, fileText, cwd: process.cwd() }));
    if (mode === 'deltas') {
      process.stdout.write('not json at all\n');
      process.stdout.write(delta('Hel') + '\n');
      // split a line across two writes to exercise buffering
      const second = delta('lo');
      process.stdout.write(second.slice(0, 20));
      process.stdout.write(second.slice(20) + '\n');
      process.stdout.write(JSON.stringify({ type: 'result', result: 'Hello' }) + '\n');
    } else if (mode === 'result-only') {
      process.stdout.write(JSON.stringify({ type: 'result', result: 'Final text' }) + '\n');
    } else if (mode === 'auth-fail') {
      process.stdout.write(JSON.stringify({ type: 'result', is_error: true, result: 'Invalid API key. Please run /login' }) + '\n');
      process.exitCode = 1;
    } else if (mode === 'usage') {
      const usage = { input_tokens: 2, cache_creation_input_tokens: 400, cache_read_input_tokens: 4000 };
      process.stdout.write(JSON.stringify({ type: 'stream_event', event: { type: 'message_start', message: { usage } } }) + '\n');
      process.stdout.write(delta('ok') + '\n');
    } else if (mode === 'lookup') {
      const start = JSON.stringify({ type: 'stream_event', event: { type: 'message_start', message: {} } }) + '\n';
      process.stdout.write(start + delta('One.') + '\n' + start + delta('Two.') + '\n');
    } else if (mode === 'gone') {
      process.stderr.write('No conversation found with session ID: x\n');
      process.exitCode = 1;
    } else if (mode === 'too-long') {
      process.stdout.write(JSON.stringify({ type: 'result', is_error: true, result: 'Prompt is too long: 250000 tokens > 200000 maximum' }) + '\n');
      process.exitCode = 1;
    }
  });
}
