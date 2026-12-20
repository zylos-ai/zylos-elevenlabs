import { loadConfig } from './lib/config.js';
import { createProvider } from './provider.js';

const config = loadConfig();
if (config.enabled === false) {
  console.log('ElevenLabs provider disabled in configuration');
  process.exit(0);
}

const server = createProvider(config);
server.listen(3111, '127.0.0.1', () => console.log('ElevenLabs speech provider listening on loopback'));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.closeStreams();
    server.closeAllConnections();
    server.close();
  });
}
