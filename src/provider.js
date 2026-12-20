import http from 'node:http';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { validateConfig } from './lib/config.js';
import { errors, ProviderError, errorPayload, json, object, options, readBody, upstreamError } from './protocol.js';
import { realtime } from './realtime.js';

const formats = new Map([
  ['audio/wav', 'wav'], ['audio/ogg', 'ogg'], ['audio/webm', 'webm'],
  ['audio/mp4', 'mp4'], ['audio/mpeg', 'mp3'],
]);
const outputFormats = { wav: 'wav_24000', mp3: 'mp3_44100_128' };
const UPLOAD_LIMIT = 20 * 1024 * 1024;
const VOICE_CACHE_MS = 60_000;
const pcmFormat = { encoding: 'pcm_s16le', rate: 24000, channels: 1 };

export function createProvider(input, {
  apiBase = 'https://api.elevenlabs.io',
  realtimeUrl = 'wss://api.elevenlabs.io/v1/speech-to-text/realtime',
} = {}) {
  const config = validateConfig(input);

  async function upstream(path, init, signal) {
    const response = await fetch(apiBase + path, {
      ...init, redirect: 'error', signal,
      headers: { ...init.headers, 'xi-api-key': config.api_key },
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => null);
      throw upstreamError(response.status, detail?.detail);
    }
    return response;
  }

  let voiceCache;
  let voiceRefresh;
  async function fetchVoices(signal) {
    const voices = [];
    const seen = new Set();
    let token;
    do {
      const query = new URLSearchParams({ page_size: '100' });
      if (token) query.set('next_page_token', token);
      const response = await upstream('/v2/voices?' + query, {}, signal);
      const page = await response.json();
      if (!Array.isArray(page.voices)) throw new ProviderError('provider_error');
      for (const voice of page.voices) {
        if (typeof voice.voice_id !== 'string') throw new ProviderError('provider_error');
        voices.push({ id: voice.voice_id, languages: [] });
      }
      if (!page.has_more) break;
      token = page.next_page_token;
      if (typeof token !== 'string' || !token || seen.has(token)) throw new ProviderError('provider_error');
      seen.add(token);
    } while (true);
    return voices;
  }

  async function info() {
    const fallback = config.voice_id ? [{ id: config.voice_id, languages: [] }] : [];
    if (!voiceCache || Date.now() >= voiceCache.expires) {
      voiceRefresh ??= fetchVoices(AbortSignal.timeout(2000))
        .then(voices => { voiceCache = { voices, expires: Date.now() + VOICE_CACHE_MS }; })
        .catch(() => { voiceCache = { voices: fallback, expires: Date.now() + VOICE_CACHE_MS }; })
        .finally(() => { voiceRefresh = undefined; });
      await voiceRefresh;
    }
    return {
      protocol: 1,
      stt: { batch: true, stream: true, interim: true, endpointing: 'provider',
        input_formats: [...formats.keys()], languages: [], max_seconds: Math.floor((UPLOAD_LIMIT - 44) / 32000), timestamps: true,
        stream_input: { encoding: 'pcm_s16le', rates: [16000] } },
      tts: { batch: true, stream_output: true, output_formats: Object.keys(outputFormats),
        voices: voiceCache.voices, max_chars: 4096, instructions: false },
    };
  }

  async function transcribe(req, res, url, signal) {
    const mime = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (!formats.has(mime)) throw new ProviderError('unsupported_format');
    const audio = await readBody(req, UPLOAD_LIMIT);
    let extra;
    try { extra = options(url.searchParams.has('provider_options') ? JSON.parse(url.searchParams.get('provider_options')) : undefined); }
    catch { throw new ProviderError('invalid_request'); }
    const timestamps = url.searchParams.get('timestamps');
    if (timestamps !== null && !['true', 'false'].includes(timestamps)) throw new ProviderError('invalid_request');
    const form = new FormData();
    for (const key of ['tag_audio_events', 'diarize', 'num_speakers']) {
      if (['string', 'boolean', 'number'].includes(typeof extra[key])) form.set(key, String(extra[key]));
    }
    form.set('file', new Blob([audio], { type: mime }), 'audio.' + formats.get(mime));
    form.set('model_id', url.searchParams.get('model') || config.stt_model);
    if (url.searchParams.has('language')) form.set('language_code', url.searchParams.get('language'));
    if (timestamps === 'true') form.set('timestamps_granularity', 'word');
    const response = await upstream('/v1/speech-to-text', { method: 'POST', body: form }, signal);
    const data = await response.json();
    if (typeof data.text !== 'string') throw new ProviderError('provider_error');
    const result = { text: data.text, warnings: [] };
    if (typeof data.language_code === 'string') result.language = data.language_code;
    if (timestamps === 'true' && Array.isArray(data.words)) {
      result.segments = data.words.filter(word => word.type === 'word' && typeof word.text === 'string' &&
        Number.isFinite(word.start) && Number.isFinite(word.end)).map(word => ({
        text: word.text, start_ms: Math.round(word.start * 1000), end_ms: Math.round(word.end * 1000),
      }));
    }
    json(res, 200, result);
  }

  async function synthesize(req, res, clientSignal) {
    let body;
    try { body = JSON.parse(await readBody(req, 64 * 1024)); }
    catch (error) { throw error instanceof ProviderError ? error : new ProviderError('invalid_request'); }
    if (!object(body) || typeof body.text !== 'string' || !body.text.trim() ||
        (body.stream !== undefined && typeof body.stream !== 'boolean')) throw new ProviderError('invalid_request');
    if ([...body.text].length > 4096) throw new ProviderError('input_too_long');
    const signal = body.stream ? clientSignal : AbortSignal.any([clientSignal, AbortSignal.timeout(115000)]);
    const voice = body.voice ?? config.voice_id;
    if (typeof voice !== 'string' || !voice.trim()) throw new ProviderError('invalid_request');
    const format = body.format ?? 'wav';
    if (!Object.hasOwn(outputFormats, format)) throw new ProviderError('unsupported_format');
    if (body.speed !== undefined && (!Number.isFinite(body.speed) || body.speed <= 0)) throw new ProviderError('invalid_request');
    for (const key of ['language', 'instructions']) {
      if (body[key] !== undefined && typeof body[key] !== 'string') throw new ProviderError('invalid_request');
    }
    const extra = options(body.provider_options);
    const request = { text: body.text, model_id: config.tts_model };
    if (body.language) request.language_code = body.language;
    if (object(extra.voice_settings)) request.voice_settings = { ...extra.voice_settings };
    if (body.speed !== undefined) request.voice_settings = { ...request.voice_settings, speed: body.speed };
    const warnings = body.instructions === undefined ? [] : [{ code: 'unsupported_option', field: 'instructions' }];
    const route = '/v1/text-to-speech/' + encodeURIComponent(voice) +
      (body.stream ? '/stream?output_format=pcm_24000' : '?output_format=' + outputFormats[format]);
    const response = await upstream(route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
    }, signal);
    if (!body.stream) {
      const audio = Buffer.from(await response.arrayBuffer());
      if (!audio.length || !response.headers.get('content-type')?.startsWith('audio/')) throw new ProviderError('provider_error');
      res.writeHead(200, { 'Content-Type': format === 'wav' ? 'audio/wav' : 'audio/mpeg',
        ...(warnings.length && { 'X-Zylos-Warnings': JSON.stringify(warnings) }) });
      res.end(audio);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    async function send(type, data) {
      if (signal.aborted) throw new ProviderError('provider_error');
      if (!res.write('event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n')) {
        await once(res, 'drain', { signal });
      }
    }
    try {
      await send('start', { format: pcmFormat, warnings });
      let tail = Buffer.alloc(0);
      let received = false;
      for await (const chunk of response.body) {
        const bytes = Buffer.concat([tail, chunk]);
        const length = bytes.length - bytes.length % 2;
        tail = bytes.subarray(length);
        for (let offset = 0; offset < length; offset += 8192) {
          received = true;
          await send('audio', { seg: 0, data: bytes.subarray(offset, Math.min(length, offset + 8192)).toString('base64') });
        }
      }
      if (tail.length || !received) throw new ProviderError('provider_error');
      await send('segment_end', { seg: 0, text: body.text });
      await send('done', {});
    } catch (error) {
      if (!signal.aborted) await send('error', errorPayload(error));
    } finally {
      res.end();
    }
  }

  const server = http.createServer(async (req, res) => {
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    const batchSignal = AbortSignal.any([abort.signal, AbortSignal.timeout(115000)]);
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/v1/info') {
        json(res, 200, await info());
      } else if (req.method === 'POST' && url.pathname === '/v1/stt/transcribe') {
        await transcribe(req, res, url, batchSignal);
      } else if (req.method === 'POST' && url.pathname === '/v1/tts/synthesize') {
        await synthesize(req, res, abort.signal);
      } else {
        json(res, 404, { error: errorPayload(new ProviderError('invalid_request')) });
      }
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) { res.end(); return; }
      const payload = errorPayload(error);
      json(res, errors[payload.code][0], { error: payload });
    }
  });
  const wsServer = new WebSocketServer({ noServer: true, maxPayload: 65536 });
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/v1/stt/stream') { socket.destroy(); return; }
    wsServer.handleUpgrade(req, socket, head, client => realtime(client, config, realtimeUrl));
  });
  server.on('close', () => wsServer.close());
  server.closeStreams = () => {
    for (const client of wsServer.clients) client.terminate();
  };
  return server;
}
