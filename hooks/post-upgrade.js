#!/usr/bin/env node
// The first release has no configuration migration.
import { loadConfig } from '../src/lib/config.js';

loadConfig();
console.log('ElevenLabs configuration checked');
