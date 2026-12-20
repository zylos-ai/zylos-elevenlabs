import WebSocket from 'ws';
import { ProviderError, errorPayload, options, readBody, upstreamError } from './protocol.js';

const END_TIMEOUT_MS = 5000;

const eventErrors = {
  error: 'provider_error',
  transcriber_error: 'provider_error',
  insufficient_audio_activity: 'provider_error',
  commit_throttled: 'rate_limited',
  resource_exhausted: 'rate_limited',
  unaccepted_terms: 'provider_auth_failed',
  auth_error: 'provider_auth_failed',
  quota_exceeded: 'quota_exceeded',
  rate_limited: 'rate_limited',
  queue_overflow: 'rate_limited',
  input_error: 'invalid_request',
  invalid_request: 'invalid_request',
  session_time_limit_exceeded: 'input_too_long',
  chunk_size_exceeded: 'input_too_long',
};

export function realtime(client, config, endpoint) {
  let upstream;
  let phase = 'start';
  let interim = true;
  let endpointing = 'client';
  let seg = 0;
  let transcript = '';
  let dirty = false;
  let commits = 0;
  let finished = false;
  let endTimer;
  const send = event => {
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(event));
  };
  function close() {
    if (finished) return;
    finished = true;
    clearTimeout(endTimer);
    upstream?.terminate();
    client.close();
  }
  function fail(error) {
    if (finished) return;
    const payload = errorPayload(error);
    // Upstream errors close the upstream session.
    send({ type: 'error', ...payload, recoverable: false });
    close();
  }
  function done() {
    send({ type: 'done', text: transcript });
    close();
  }
  function chunk(audio, commit = false) {
    if (upstream.bufferedAmount > 1024 * 1024) throw new ProviderError('input_too_long');
    upstream.send(JSON.stringify({ message_type: 'input_audio_chunk',
      audio_base_64: audio.toString('base64'), sample_rate: 16000, commit }));
  }
  function begin(event) {
    if (event.format?.encoding !== 'pcm_s16le' || event.format.rate !== 16000 ||
        event.format.channels !== 1 || (event.language !== undefined && typeof event.language !== 'string') ||
        (event.interim !== undefined && typeof event.interim !== 'boolean') ||
        (event.endpointing !== undefined && !['client', 'auto'].includes(event.endpointing))) {
      throw new ProviderError('invalid_request');
    }
    interim = event.interim !== false;
    endpointing = event.endpointing ?? 'client';
    const url = new URL(endpoint);
    const extra = options(event.provider_options);
    for (const key of ['vad_silence_threshold_secs', 'vad_threshold', 'min_speech_duration_ms', 'min_silence_duration_ms']) {
      if (typeof extra[key] === 'number') url.searchParams.set(key, String(extra[key]));
    }
    url.searchParams.set('model_id', config.realtime_model);
    url.searchParams.set('audio_format', 'pcm_16000');
    url.searchParams.set('commit_strategy', endpointing === 'auto' ? 'vad' : 'manual');
    if (event.language) url.searchParams.set('language_code', event.language);
    phase = 'connecting';
    upstream = new WebSocket(url, { headers: { 'xi-api-key': config.api_key },
      handshakeTimeout: 10000, maxPayload: 1024 * 1024, followRedirects: false });
    upstream.on('unexpected-response', async (_request, response) => {
      const timer = setTimeout(() => response.destroy(), 5000);
      let detail;
      try { detail = JSON.parse(await readBody(response, 64 * 1024))?.detail; }
      catch { response.destroy(); }
      finally { clearTimeout(timer); }
      fail(upstreamError(response.statusCode, detail));
    });
    upstream.on('error', () => fail(new ProviderError('provider_error')));
    upstream.on('close', () => {
      if (finished) return;
      if (phase === 'ending') done();
      else fail(new ProviderError('provider_error'));
    });
    upstream.on('message', data => {
      if (finished) return;
      try {
        const event = JSON.parse(data);
        const type = event.message_type;
        if (type === 'session_started' && phase === 'connecting') {
          phase = 'audio';
          send({ type: 'ready', session: event.session_id, effective: {
            native: true, interim, endpointing: endpointing === 'auto' ? 'provider' : 'client',
          }, warnings: [] });
        } else if (type === 'partial_transcript' && typeof event.text === 'string') {
          if (interim) send({ type: 'partial', seg, text: event.text });
        } else if (type === 'committed_transcript' && typeof event.text === 'string') {
          if (commits) commits--;
          else if (endpointing === 'client') {
            // Audio may already be in flight for the next segment. Flush it on end.
            send({ type: 'warning', code: 'segment_auto_committed', seg });
          }
          send({ type: 'final', seg: seg++, text: event.text });
          transcript += event.text;
          if (phase === 'ending' && commits === 0) done();
        } else if (Object.hasOwn(eventErrors, type)) {
          throw new ProviderError(eventErrors[type]);
        }
      } catch (error) { fail(error); }
    });
  }
  client.on('message', (data, binary) => {
    if (finished) return;
    try {
      if (binary) {
        if (phase !== 'audio' || data.length > 65536 || data.length % 2) throw new ProviderError('invalid_request');
        if (data.length) {
          dirty = true;
          chunk(data);
        }
        return;
      }
      let event;
      try { event = JSON.parse(data); } catch { throw new ProviderError('invalid_request'); }
      if (phase === 'start' && event?.type === 'start') return begin(event);
      if (phase !== 'audio' || !['commit', 'end'].includes(event?.type)) throw new ProviderError('invalid_request');
      if (dirty) {
        dirty = false;
        commits++;
        chunk(Buffer.alloc(0), true);
      }
      if (event.type === 'end') {
        phase = 'ending';
        if (!commits) done();
        else endTimer = setTimeout(done, END_TIMEOUT_MS);
      }
    } catch (error) { fail(error); }
  });
  client.on('close', close);
  client.on('error', close);
}
