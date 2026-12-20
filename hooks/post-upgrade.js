#!/usr/bin/env node
// Migrate preserved configuration after the installed files have switched.
import fs from 'node:fs';
import path from 'node:path';
import { directory } from '../src/lib/config.js';

const configPath = path.join(directory(), 'config.json');
if (fs.existsSync(configPath)) {
  try {
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (config.enabled === undefined) {
      config.enabled = true;
      const temporary = configPath + '.' + process.pid + '.tmp';
      fs.writeFileSync(temporary, JSON.stringify(config, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      fs.renameSync(temporary, configPath);
    }
  } catch {
    console.error('ElevenLabs configuration migration failed');
    process.exitCode = 1;
  }
}
