// Run under a dedicated system user with temporary HOME, ZYLOS_DIR, PM2_HOME,
// short TMPDIR and TZ=Asia/Singapore. Only loopback servers are used. Covers
// provider wire formats, credential isolation and error mapping. Run when
// these contracts change; skip for unrelated changes.
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket, { WebSocketServer } from 'ws';
import { createProvider } from '../src/provider.js';

async function fixture(t, { voice = 'account-voice', silentCommit = false } = {}) {
  const calls = [];
  let failure;
  const upstream = http.createServer(async (req, res) => {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    calls.push({ url: req.url, headers: req.headers, body: Buffer.concat(parts) });
    if (failure) {
      res.writeHead(failure.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ detail: { status: failure.code, code: failure.detailCode, message: 'fixture-key' } }));
    } else if (req.url.startsWith('/v2/voices')) {
      res.end(JSON.stringify({ voices: [{ voice_id: 'account-voice' }], has_more: false }));
    } else if (req.url === '/v1/speech-to-text') {
      res.end(JSON.stringify({ text: 'hello', language_code: 'en', words: [
        { type: 'word', text: 'hello', start: 0.1, end: 0.5 },
      ] }));
    } else {
      res.writeHead(200, { 'Content-Type': 'audio/wav' });
      res.flushHeaders();
      await new Promise(resolve => res.write(Buffer.from([1]), resolve));
      await delay(100);
      res.end(Buffer.from([0, 2, 0]));
    }
  });
  const upstreamWs = new WebSocketServer({ server: upstream });
  const frames = [];
  upstreamWs.on('connection', (ws, req) => {
    calls.push({ url: req.url, headers: req.headers });
    ws.send(JSON.stringify({ message_type: 'session_started', session_id: 'fixture-session' }));
    ws.on('message', buffer => {
      const event = JSON.parse(buffer);
      frames.push(event);
      if (silentCommit) {
        if (!event.commit) {
          ws.send(JSON.stringify({ message_type: 'warning' }));
          ws.send(JSON.stringify({ message_type: 'committed_transcript', text: 'auto' }));
        }
        return;
      }
      ws.send(JSON.stringify(event.commit ? { message_type: 'committed_transcript', text: 'hello' } :
        { message_type: 'partial_transcript', text: 'hel' }));
    });
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const target = '127.0.0.1:' + upstream.address().port;
  const provider = createProvider({ api_key: 'fixture-key', voice_id: voice },
    { apiBase: 'http://' + target, realtimeUrl: 'ws://' + target + '/v1/speech-to-text/realtime' });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  const local = '127.0.0.1:' + provider.address().port;
  t.after(async () => {
    provider.closeStreams();
    for (const ws of upstreamWs.clients) ws.terminate();
    upstreamWs.close();
    for (const server of [provider, upstream]) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  });
  return {
    calls, frames, fail: value => { failure = value; },
    request: (path, init = {}) => fetch('http://' + local + path, { signal: AbortSignal.timeout(5000), ...init }),
    connect: () => new WebSocket('ws://' + local + '/v1/stt/stream'),
  };
}

test('batch transcription and discovery implement provider protocol and credential boundary', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const info = await (await f.request('/v1/info')).json();
  assert.equal(info.protocol, 1);
  assert.equal(info.stt.stream, true);
  assert.equal(info.stt.endpointing, 'provider');
  assert.equal(info.tts.stream_output, true);
  assert.deepEqual(info.tts.voices, [{ id: 'account-voice', languages: [] }]);
  assert.ok(!JSON.stringify(info).includes('fixture-key'));
  for (const mime of ['audio/wav', 'audio/ogg', 'audio/webm', 'audio/mp4', 'audio/mpeg']) {
    const extra = encodeURIComponent(JSON.stringify({ model_id: 'override', language_code: 'override' }));
    const response = await f.request('/v1/stt/transcribe?language=en&timestamps=true&provider_options=' + extra, {
      method: 'POST', headers: { 'Content-Type': mime, Authorization: 'Bearer caller', Cookie: 'caller=1' }, body: 'audio',
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { text: 'hello', warnings: [], language: 'en',
      segments: [{ text: 'hello', start_ms: 100, end_ms: 500 }] });
    const call = f.calls.at(-1);
    assert.equal(call.headers['xi-api-key'], 'fixture-key');
    assert.equal(call.headers.authorization, undefined);
    assert.equal(call.headers.cookie, undefined);
    const form = await new Response(call.body, { headers: { 'Content-Type': call.headers['content-type'] } }).formData();
    assert.equal(form.get('file').type, mime);
    assert.equal(form.get('model_id'), 'scribe_v2');
    assert.equal(form.get('language_code'), 'en');
    assert.equal(form.get('timestamps_granularity'), 'word');
  }
  const plain = await f.request('/v1/stt/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: 'audio' });
  assert.equal(plain.status, 200);
  const plainCall = f.calls.at(-1);
  const plainForm = await new Response(plainCall.body, { headers: { 'Content-Type': plainCall.headers['content-type'] } }).formData();
  assert.equal(plainForm.has('timestamps_granularity'), false);
  const count = f.calls.length;
  assert.equal((await f.request('/v1/stt/transcribe', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' })).status, 415);
  assert.equal(f.calls.length, count);
});

test('native STT maps manual and VAD sessions with ordered partials and finals', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  for (const endpointing of ['client', 'auto']) {
    const ws = f.connect();
    t.after(() => ws.terminate());
    const events = [];
    ws.on('message', data => events.push(JSON.parse(data)));
    await once(ws, 'open', { signal: AbortSignal.timeout(5000) });
    async function wait(type) {
      const deadline = Date.now() + 5000;
      while (!events.some(e => e.type === type)) {
        assert.ok(!events.some(e => e.type === 'error'));
        assert.ok(Date.now() < deadline, 'Missing ' + type);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
    ws.send(JSON.stringify({ type: 'start', format: { encoding: 'pcm_s16le', rate: 16000, channels: 1 },
      language: 'zh', endpointing }));
    await wait('ready');
    assert.equal(events[0].effective.endpointing, endpointing === 'auto' ? 'provider' : 'client');
    const call = f.calls.at(-1);
    const query = new URL(call.url, 'http://localhost').searchParams;
    assert.equal(query.get('model_id'), 'scribe_v2_realtime');
    assert.equal(query.get('audio_format'), 'pcm_16000');
    assert.equal(query.get('commit_strategy'), endpointing === 'auto' ? 'vad' : 'manual');
    assert.equal(query.get('language_code'), 'zh');
    assert.equal(call.headers['xi-api-key'], 'fixture-key');
    ws.send(Buffer.from([1, 0]));
    await wait('partial');
    ws.send(JSON.stringify({ type: 'commit' }));
    await wait('final');
    ws.send(Buffer.from([2, 0]));
    ws.send(JSON.stringify({ type: 'end' }));
    await wait('done');
    assert.deepEqual(events.filter(e => e.type === 'final'), [
      { type: 'final', seg: 0, text: 'hello' }, { type: 'final', seg: 1, text: 'hello' },
    ]);
    assert.equal(events.at(-1).text, 'hellohello');
    assert.deepEqual(f.frames.slice(-4).map(e => [e.audio_base_64, e.commit]), [
      ['AQA=', false], ['', true], ['AgA=', false], ['', true],
    ]);
  }
});

test('batch and native TTS preserve voice, PCM alignment and error format', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const synthesize = body => f.request('/v1/tts/synthesize', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const batch = await synthesize({ text: 'hello', instructions: 'soft' });
  assert.equal(batch.status, 200);
  assert.equal(f.calls[0].url, '/v1/text-to-speech/account-voice?output_format=wav_24000');
  assert.deepEqual(JSON.parse(batch.headers.get('x-zylos-warnings')), [{ code: 'unsupported_option', field: 'instructions' }]);
  assert.deepEqual(Buffer.from(await batch.arrayBuffer()), Buffer.from([1, 0, 2, 0]));
  const stream = await synthesize({ text: 'hello', voice: 'requested-voice', stream: true, speed: 1.1 });
  assert.equal(f.calls[1].url, '/v1/text-to-speech/requested-voice/stream?output_format=pcm_24000');
  assert.deepEqual(JSON.parse(f.calls[1].body), { text: 'hello', model_id: 'eleven_flash_v2_5', voice_settings: { speed: 1.1 } });
  const events = (await stream.text()).trim().split('\n\n').map(block => ({
    type: block.match(/^event: (.+)$/m)[1], ...JSON.parse(block.match(/^data: (.+)$/m)[1]),
  }));
  assert.deepEqual(events[0], { type: 'start', format: { encoding: 'pcm_s16le', rate: 24000, channels: 1 }, warnings: [] });
  const audio = events.filter(e => e.type === 'audio');
  assert.ok(audio.every(e => Buffer.from(e.data, 'base64').length % 2 === 0));
  assert.deepEqual(Buffer.concat(audio.map(e => Buffer.from(e.data, 'base64'))), Buffer.from([1, 0, 2, 0]));
  assert.deepEqual(events.slice(-2), [{ type: 'segment_end', seg: 0, text: 'hello' }, { type: 'done' }]);
  for (const [status, code, detailCode, expected] of [
    [401, '', '', 'provider_auth_failed'], [401, 'quota_exceeded', '', 'quota_exceeded'],
    [402, '', 'insufficient_credits', 'quota_exceeded'], [429, '', '', 'rate_limited'],
  ]) {
    f.fail({ status, code, detailCode });
    const rejected = await synthesize({ text: 'hello' });
    const payload = await rejected.json();
    assert.equal(payload.error.code, expected);
    assert.equal(rejected.status, expected === 'provider_auth_failed' ? 502 : 429);
    assert.ok(!JSON.stringify(payload).includes('fixture-key'));
  }
  assert.equal((await synthesize({ text: 'hello', voice: '' })).status, 400);
});


test('voice discovery failure preserves local capability metadata', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  f.fail({ status: 401 });
  const response = await f.request('/v1/info');
  assert.equal(response.status, 200);
  const info = await response.json();
  assert.equal(info.stt.stream, true);
  assert.deepEqual(info.tts.voices, [{ id: 'account-voice', languages: [] }]);
  assert.equal(info.stt.max_seconds, Math.floor((20 * 1024 * 1024 - 44) / 32000));
  const calls = f.calls.length;
  assert.equal((await f.request('/v1/info')).status, 200);
  assert.equal(f.calls.length, calls);
});

test('VAD end drains existing finals even when upstream ignores the final commit', { timeout: 15000 }, async t => {
  const f = await fixture(t, { silentCommit: true });
  const ws = f.connect();
  t.after(() => ws.terminate());
  const events = [];
  ws.on('message', data => events.push(JSON.parse(data)));
  await once(ws, 'open', { signal: AbortSignal.timeout(5000) });
  async function wait(type, ms = 5000) {
    const deadline = Date.now() + ms;
    while (!events.some(event => event.type === type)) {
      assert.ok(!events.some(event => event.type === 'error'));
      assert.ok(Date.now() < deadline, 'Missing ' + type);
      await delay(10);
    }
  }
  ws.send(JSON.stringify({ type: 'start', format: { encoding: 'pcm_s16le', rate: 16000, channels: 1 }, endpointing: 'auto' }));
  await wait('ready');
  ws.send(Buffer.from([1, 0]));
  await wait('final');
  ws.send(JSON.stringify({ type: 'end' }));
  await wait('done', 7000);
  assert.deepEqual(events.filter(event => event.type === 'final'), [{ type: 'final', seg: 0, text: 'auto' }]);
  assert.equal(events.at(-1).text, 'auto');
  assert.ok(!events.some(event => event.type === 'warning' || event.type === 'error'));
  assert.equal(f.frames.at(-1).commit, true);
});
