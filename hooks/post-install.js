import fs from 'node:fs';
import path from 'node:path';
import { directory, loadConfig } from '../src/config.js';

loadConfig();
fs.mkdirSync(path.join(directory(), 'logs'), { recursive: true });
