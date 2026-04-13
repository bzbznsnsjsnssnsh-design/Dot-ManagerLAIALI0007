# Workspace

## Overview

مترجم فيديو يوتيوب بالذكاء الاصطناعي - يترجم الفيديوهات فورياً إلى العربية

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Database**: PostgreSQL + Drizzle ORM
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)
- **Frontend**: React + Vite + TailwindCSS + shadcn/ui
- **TTS Engine**: Microsoft Edge TTS via `msedge-tts` (free, no API key)
- **Transcription**: OpenAI Whisper via Replit AI Integration
- **Translation**: Google Translate / Pollinations AI (free)

## Artifacts

### API Server (`artifacts/api-server`)
Express backend serving all API routes at `/api`. Handles:
- YouTube audio download via `yt-dlp` + `ffmpeg`
- Audio transcription via OpenAI Whisper (through AI integration)
- Translation via Google Translate or Pollinations AI (free, no key needed)
- TTS synthesis via Microsoft Edge TTS (free, no key needed)
- Job management with SSE streaming for real-time progress
- YouTube cookies management for age-restricted videos

### Video Translator (`artifacts/video-translator`)
React frontend at `/`. Features:
- YouTube video embed with real-time Arabic translation
- Continuous streaming architecture with overlapping buffers
- Web Audio API crossfade mixer for seamless segment transitions
- Global timeline renderer showing all buffered segments
- Speed control slider (0.5x–2.0x)
- Play/pause sync with video
- Seek detection with full reset
- Active translation display
- Pipeline progress bar

## Key Commands

- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- `pnpm --filter @workspace/api-server run dev` — run API server locally

See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details.
