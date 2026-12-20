---
name: elevenlabs
version: 0.1.0
description: >
  ElevenLabs batch and realtime speech provider. Use when configuring or
  troubleshooting transcription and speech synthesis through Zylos.
type: provider
provides:
  protocol: 1
  target: 127.0.0.1:3111
  capabilities: [stt, tts]
lifecycle:
  npm: true
  service:
    type: pm2
    name: zylos-elevenlabs
    entry: src/index.js
  data_dir: ~/zylos/components/elevenlabs
  hooks:
    configure: hooks/configure.js
    post-install: hooks/post-install.js
    pre-upgrade: hooks/pre-upgrade.js
    post-upgrade: hooks/post-upgrade.js
  preserve:
    - config.json
upgrade:
  repo: zylos-ai/zylos-elevenlabs
  branch: main
config:
  required:
    - name: ELEVENLABS_API_KEY
      description: ElevenLabs API key
      sensitive: true
    - name: ELEVENLABS_VOICE_ID
      description: Voice ID from your ElevenLabs account
  optional:
    - name: ELEVENLABS_STT_MODEL
      description: Batch transcription model
      default: scribe_v2
    - name: ELEVENLABS_REALTIME_MODEL
      description: Realtime transcription model
      default: scribe_v2_realtime
    - name: ELEVENLABS_TTS_MODEL
      description: Synthesis model
      default: eleven_flash_v2_5
dependencies: []
---

# ElevenLabs speech provider

Install on the host with `zylos add elevenlabs`. Use `zylos provider list`
to inspect registration and runtime status. Select the default separately with
`zylos provider default stt elevenlabs` and `zylos provider default tts elevenlabs`.

To update configuration, pass JSON through stdin to `hooks/configure.js` using
the config keys in the frontmatter, then restart `pm2 restart zylos-elevenlabs`.
For `provider_auth_failed`, check the account key. For `provider_unreachable`,
check the service status. For `quota_exceeded`, check account quota.
