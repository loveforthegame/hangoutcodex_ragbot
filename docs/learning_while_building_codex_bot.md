# Learning While Building — Codex Bot

One-liners in plain language, newest at the bottom.

- The bot's real magic is the correction loop, not the answering. A bot that answers is common; one that permanently learns from a single mod fix is the story worth telling. The whole brag video is built around that red-to-green moment.
- "I don't have that info" is a feature, not a gap. The bot refusing to guess when the knowledge base has no match is what makes people trust it. We showed that on-screen instead of hiding it.
- Corrections are stored as normal knowledge, not special data. A `!correct` just becomes another Q/A chunk in the same knowledge base, so the next search finds it like anything else. Simple beats clever.
- The dashboard's colors are Discord's own (the blurple #5865f2). Matching the palette makes the video feel like it belongs to the product, not a generic template.
- For the video, animations can't use the browser clock. The render jumps around frame by frame, so anything that "plays over time" on its own (looping CSS glows, spinners) would desync. Everything had to be driven by one scrubber-style timeline.
- Muted gray micro-labels look right in a live app but fail readability on video. Bumped the dim label grays lighter so the text passes contrast when frozen on screen.
- The poster frame matters. Discord, X and Slack all grab the video's first frame for the thumbnail, so we bake our best-looking still into frame 0 so the idle preview looks intentional.
