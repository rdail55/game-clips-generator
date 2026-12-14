# Game Clips Generator

A browser app that records your gameplay, mic and camera into a vertical 1080×1920 layout for TikTok and Instagram Reels. It clips highlights automatically while you play.

Live at **https://ttv.2guysandabusiness.com**

## What it does
- **Capture**: game screen with system audio, a webcam and a microphone.
- **Clean mic**: AI noise removal (RNNoise), an automatic noise gate that learns your room's noise level, and browser auto-gain off by default.
- **Discord audio (optional)**: captures the Discord app's own audio, its own track with volume and meter. Friends' reactions can trigger clips too. The same helper can also capture the game app's audio, so you don't have to share system audio (which would include Discord twice).
- **Auto mixer**: levels game, mic and Discord toward a steady loudness, lowers the game while anyone talks, and limits the master so recordings don't clip.
- **Layouts**: Stacked (cam on top, game below), Cam bubble, Split and Game only. Each has zoom/pan controls, a handle tag, an accent colour, and an overlay showing where TikTok/Reels buttons will cover the video.
- **Auto highlights**: it watches game loudness, your voice and on-screen action, and compares each against a running baseline. A spike saves an MP4 clip of the last N seconds plus a few seconds after. You can also clip manually (button, `C` key, or say "clip that").
- **Auto-subtitles**: each new clip is transcribed on your PC (Whisper, in the browser) and exported with word-by-word animated captions. You can edit any word, restyle the captions, or turn them off.
- **Edit and post**: trim, add title and caption text, and re-export. The post buttons copy your description and open TikTok's upload page or Instagram.
- **Saving**: clips go to a folder you pick. The full session can be saved too.

Everything runs locally in the browser with WebCodecs. Nothing is uploaded.

## AppAudioBridge (per-app audio helper)
Browsers can only capture a whole screen's audio or one tab's, so per-app audio (Discord, or the game alone) comes from `helper/AppAudioBridge.exe`. It's a small Windows program using the per-process loopback capture API (Windows 10 2004+). It listens on `127.0.0.1:8791` only and answers only this site's origin (and localhost for development). Source: [`helper/AppAudioBridge.cpp`](helper/AppAudioBridge.cpp). Build it from an x64 Native Tools prompt with `cl /nologo /EHsc /O2 /std:c++17 /MT AppAudioBridge.cpp`.

## Requirements
Desktop Chrome or Edge (needs WebCodecs, `MediaStreamTrackProcessor` and the File System Access API).

## Tips
- Share **Entire screen** and tick **Share system audio** to get game sound.
- Run games in borderless/windowed fullscreen. Exclusive fullscreen can capture as black.
- The app keeps working while the tab sits behind your game.

## Run locally
Serve the folder with any static server, e.g. `python -m http.server 8777`, then open http://localhost:8777.
