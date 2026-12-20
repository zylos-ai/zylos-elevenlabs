import { loadConfig } from './lib/config.js';
import { createProvider } from './provider.js';

const server = createProvider(loadConfig());
server.listen(3111, '127.0.0.1', () => console.log('ElevenLabs speech provider listening on loopback'));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.closeStreams();
    server.closeAllConnections();
    server.close();
  });
}
