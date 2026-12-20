# Zylos ElevenLabs speech provider

Host speech provider for ElevenLabs through Zylos provider protocol v1.
Install with `zylos add elevenlabs`, supply an API key and an account voice ID,
then select the default with `zylos provider default stt elevenlabs` or
`zylos provider default tts elevenlabs`.

The configure hook stores configuration in the component's private
`config.json`. Defaults are `scribe_v2`, `scribe_v2_realtime`, and
`eleven_flash_v2_5`. Update the corresponding model keys using the configure
hook and restart the service. The service listens only on 127.0.0.1:3111.

Batch STT accepts WAV, OGG, WebM, MP4 and MPEG. Realtime STT uses 16 kHz mono
PCM, with manual or VAD endpointing. Batch TTS returns WAV at 24 kHz and native
streaming returns 24 kHz mono PCM over SSE. Voices are discovered from the
account. Requests can override the configured voice ID.

See the [ElevenLabs transcription documentation](https://elevenlabs.io/docs/overview/capabilities/speech-to-text),
[realtime API](https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime),
[streaming TTS](https://elevenlabs.io/docs/api-reference/text-to-speech/stream),
and [voice listing](https://elevenlabs.io/docs/api-reference/voices/search).

Run `npm test` under a dedicated test user with temporary HOME, ZYLOS_DIR,
PM2_HOME and short TMPDIR, TZ=Asia/Singapore. Tests use loopback fixtures.
