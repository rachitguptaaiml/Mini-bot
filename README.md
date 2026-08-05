# MiniBot 💗

A personal AI chat app built with React Native and Expo — powered by Groq's Llama models, with real-time web search and image understanding.

Built as a mobile-first alternative to web-only AI chat apps, with a focus on speed (thanks to Groq's inference) and genuinely live, verifiable answers rather than stale training data.

## Features

- **Streaming chat** — fast, token-by-token responses powered by Groq (Llama 3.3 70B)
- **Live web search** — the model can call a `web_search` tool (backed by Tavily) whenever a question needs current information, like scores, news, or weather. Answers are tagged with a "🔍 Searched the web" badge so it's always clear when live data was used, instead of trusting a black box.
- **Image understanding** — attach a photo and ask questions about it, powered by Llama 4 Scout (vision)
- **Multiple conversations** — a full chat history sidebar, auto-generated titles, and persistent local storage so conversations survive app restarts
- **Dark UI** with a custom heart icon

## Tech stack

- **React Native + Expo** (SDK 54)
- **Groq API** — `llama-3.3-70b-versatile` for chat, `llama-4-scout-17b-16e-instruct` for vision
- **Tavily API** — real-time web search, called via local tool-calling (function calling) rather than a black-box search agent
- **AsyncStorage** — local persistence for conversation history
- **EAS Build** — for producing a standalone installable Android APK

## Why local tool calling instead of an all-in-one search model?

Early versions of this app used `groq/compound`, a system model with built-in server-side web search. In practice, it was inconsistent — sometimes silently failing, sometimes answering from stale training knowledge without actually searching despite claiming to. Rebuilding this with **explicit local tool calling** (the model requests a search, the app runs it via Tavily, results get fed back to the model) gives full visibility into whether a search actually happened and what data backed the answer.

## Setup

1. Clone the repo and install dependencies:
   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env` and add your API keys:
   ```
   GROQ_API_KEY=your_groq_api_key_here
   TAVILY_API_KEY=your_tavily_api_key_here
   ```
   - Get a free Groq key at [console.groq.com](https://console.groq.com)
   - Get a free Tavily key (1,000 searches/month) at [tavily.com](https://tavily.com)

3. Start the dev server:
   ```bash
   npx expo start
   ```
   Scan the QR code with the Expo Go app on your phone.

4. To build a standalone Android APK:
   ```bash
   eas build -p android --profile preview
   ```

## Project structure

```
App.js                        — main app logic and UI
app.json                      — Expo config (icons, permissions, build plugins)
withFixBundleCompression.js   — custom config plugin patching a known SDK 54 Gradle bug
assets/                       — app icons and splash screen
```

## Notes

- The Kotlin/Gradle build pipeline required a custom config plugin (`withFixBundleCompression.js`) to work around a known Expo SDK 54 bug where the generated `build.gradle` references a deprecated `enableBundleCompression` property. See the file for details.
- `expo/fetch` (used for streaming) routes through Expo's local dev server in development mode, which has its own body-size handling quirks — the non-streaming tool-calling path uses the plain global `fetch` instead to avoid this.
