#!/usr/bin/env node
// Core runs this hook from the staged target with built-in dependencies.
// Core preserves and backs up config.json during upgrade.
import { loadConfig } from '../src/lib/config.js';

loadConfig();
console.log('ElevenLabs pre-upgrade checks passed');
