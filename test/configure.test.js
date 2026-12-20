// Run under a dedicated test user with temporary HOME, ZYLOS_DIR, a short
// TMPDIR and TZ=Asia/Singapore. All configuration writes stay in the fixture.
// Covers the configure hook's private storage contract. Run when configuration
// collection, validation or persistence changes. Skip for unrelated changes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('configure stores private credentials and preserves config on invalid updates', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'speech-config-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const hook = fileURLToPath(new URL('../hooks/configure.js', import.meta.url));
  const configFile = path.join(root, 'components/elevenlabs/config.json');
  const configure = input => spawnSync(process.execPath, [hook], {
    input: JSON.stringify(input), encoding: 'utf8', timeout: 5000,
    env: { ZYLOS_DIR: root, HOME: root, PATH: process.env.PATH, TZ: 'Asia/Singapore' },
  });
  const initial = configure({ ELEVENLABS_API_KEY: 'fixture-key', ELEVENLABS_VOICE_ID: 'voice-a' });
  assert.equal(initial.status, 0, initial.stderr);
  assert.equal(fs.statSync(configFile).mode & 0o777, 0o600);
  const updated = configure({ ELEVENLABS_TTS_MODEL: 'test-model' });
  assert.equal(updated.status, 0, updated.stderr);
  const saved = fs.readFileSync(configFile, 'utf8');
  assert.equal(JSON.parse(saved).api_key, 'fixture-key');
  assert.equal(JSON.parse(saved).enabled, true);
  assert.equal(JSON.parse(saved).tts_model, 'test-model');
  const rejected = configure({ ELEVENLABS_VOICE_ID: 0 });
  assert.equal(rejected.status, 1);
  assert.equal(fs.readFileSync(configFile, 'utf8'), saved);
});
