import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const directory = () => path.join(process.env.ZYLOS_DIR || path.join(os.homedir(), 'zylos'), 'components/elevenlabs');
export const defaults = {
  stt_model: 'scribe_v2',
  realtime_model: 'scribe_v2_realtime',
  tts_model: 'eleven_flash_v2_5',
};

export function validateConfig(input) {
  const config = { enabled: true, ...defaults, ...input };
  for (const key of ['api_key', ...Object.keys(defaults)]) {
    if (typeof config[key] !== 'string' || !config[key].trim()) throw new Error('Missing or invalid ' + key);
  }
  if (config.voice_id !== undefined && (typeof config.voice_id !== 'string' || !config.voice_id.trim())) {
    throw new Error('Invalid voice_id');
  }
  return config;
}

export function loadConfig() {
  try {
    return validateConfig(JSON.parse(fs.readFileSync(path.join(directory(), 'config.json'), 'utf8')));
  } catch {
    throw new Error('Invalid ElevenLabs configuration');
  }
}
