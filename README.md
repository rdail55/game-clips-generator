# Game Clips Generator

A browser app that records your gameplay, mic and camera into a vertical 1080×1920 layout for TikTok and Instagram Reels. It clips highlights automatically while you play.

Live at **https://ttv.2guysandabusiness.com**

## What it does
- **Capture**: game screen with system audio, a webcam and a microphone.
- **Layouts**: Stacked (cam on top, game below), Cam bubble, Split and Game only. Each has zoom/pan controls, a handle tag, an accent colour, and an overlay showing where TikTok/Reels buttons will cover the video.
- **Auto highlights**: it watches game loudness, your voice and on-screen action, and compares each against a running baseline. A spike saves an MP4 clip of the last N seconds plus a few seconds after. You can also clip manually (button, `C` key, or say "clip that").
- **Edit and post**: trim, add title and caption text, and re-export. The post buttons copy your description and open TikTok's upload page or Instagram.
- **Saving**: clips go to a folder you pick. The full session can be saved too.

Everything runs locally in the browser with WebCodecs. Nothing is uploaded.

## Requirements
Desktop Chrome or Edge (needs WebCodecs, `MediaStreamTrackProcessor` and the File System Access API).

## Tips
- Share **Entire screen** and tick **Share system audio** to get game sound.
- Run games in borderless/windowed fullscreen. Exclusive fullscreen can capture as black.
- The app keeps working while the tab sits behind your game.

## Run locally
Serve the folder with any static server, e.g. `python -m http.server 8777`, then open http://localhost:8777.
