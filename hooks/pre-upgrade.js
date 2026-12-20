#!/usr/bin/env node
// Core runs this hook from the staged target before configuration migration.
import fs from 'node:fs';
import path from 'node:path';
import { directory } from '../src/lib/config.js';

const configPath = path.join(directory(), 'config.json');
if (fs.existsSync(configPath)) {
  const backup = configPath + '.backup';
  const temporary = backup + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, fs.readFileSync(configPath), { mode: 0o600, flag: 'wx' });
  fs.renameSync(temporary, backup);
}
