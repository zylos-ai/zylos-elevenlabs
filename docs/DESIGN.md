# ElevenLabs provider design

The host PM2 service binds 127.0.0.1:3111 and implements Zylos speech provider
protocol v1. Core handles consumer authorization and default provider selection.
The configure hook accepts JSON through stdin and atomically writes a mode-0600
config.json under ZYLOS_DIR/components/elevenlabs. The API key is sent only in
the upstream xi-api-key header. The lifecycle preserves the private configuration.

| Core endpoint | ElevenLabs endpoint |
|---|---|
| GET /v1/info | GET /v2/voices (best-effort, cached) |
| POST /v1/stt/transcribe | POST /v1/speech-to-text (multipart, five minimum MIME formats) |
| WS /v1/stt/stream | WSS /v1/speech-to-text/realtime (pcm_16000) |
| POST /v1/tts/synthesize | POST /v1/text-to-speech/{voice_id} (wav_24000 or MP3) |
| POST /v1/tts/synthesize with stream | POST /v1/text-to-speech/{voice_id}/stream (pcm_24000) |

| Core STT event | Upstream |
|---|---|
| start | Connect with manual or vad commit strategy, language_code |
| ready | session_started |
| binary PCM | input_audio_chunk with base64 audio |
| partial | partial_transcript |
| commit | input_audio_chunk with commit true |
| final | committed_transcript, increasing segment number |
| end | Flush pending audio, drain finals for up to five seconds |
| done | Concatenated finals, close upstream |

Native synthesis maps the upstream audio byte stream to start, aligned PCM
audio events, segment_end and done. Failures after start use an SSE error.

| Upstream failure | Provider code |
|---|---|
| quota_exceeded, insufficient_credits, payment_required or 402 | quota_exceeded |
| 401/403, auth_error, unaccepted_terms | provider_auth_failed |
| 429, rate_limited, queue_overflow, commit_throttled, resource_exhausted | rate_limited |
| 400/422, input_error, invalid_request | invalid_request |
| 413, chunk_size_exceeded, session_time_limit_exceeded | input_too_long |
| 415 | unsupported_format |
| Other known error events or HTTP failures | provider_error |

The voice list is optional metadata, with the configured voice as fallback.
Batch uploads are capped at 20 MiB, corresponding to about 655 seconds of
16 kHz mono PCM with a WAV header. Core owns the consumer stream limits.
