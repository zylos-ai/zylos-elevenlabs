import fs from 'node:fs';
import path from 'node:path';
import { directory, validateConfig } from '../src/lib/config.js';

const configPath = path.join(directory(), 'config.json');
try {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const input = JSON.parse(raw);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error();
  let existing = {};
  try { existing = JSON.parse(fs.readFileSync(configPath, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const key of ['api_key', 'voice_id', 'stt_model', 'realtime_model', 'tts_model']) {
    const name = 'ELEVENLABS_' + key.toUpperCase();
    if (Object.hasOwn(input, name) && input[name] !== '') existing[key] = input[name];
  }
  const config = validateConfig(existing);
  if (!config.voice_id) throw new Error();
  fs.mkdirSync(directory(), { recursive: true, mode: 0o700 });
  const temporary = configPath + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(config, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  fs.renameSync(temporary, configPath);
} catch {
  console.error('Invalid ElevenLabs configuration');
  process.exitCode = 1;
}
