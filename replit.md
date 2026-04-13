# Workspace

## Overview

pnpm workspace monorepo using TypeScript. Each package manages its own dependencies.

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

## Artifacts

- **video-translator** (`/`) - واجهة المستخدم الرئيسية (React + Vite)
- **api-server** (`/api`) - الخادم الخلفي (Express 5)

## Key Commands

- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- `pnpm --filter @workspace/api-server run dev` — run API server locally

## Video Translator Features

- ترجمة فيديو يوتيوب إلى العربية بشكل مستمر
- صوت Remy Multilingual (fr-FR-RemyMultilingualNeural) - افتراضي
- نظام Sliding Buffer: مقطع 20 ثانية + overlap 3 ثوانٍ
- تزامن الصوت مع الفيديو (pause/resume/seek)
- عند التقديم/الرجوع 10 ثوانٍ: الصوت يتقدم/يرجع معه
- عند الإيقاف: الصوت يتوقف
- عند التشغيل: الصوت يستأنف من نفس المكان
- دعم محركات الترجمة: Google Translate + Pollinations AI
- دعم كوكيز يوتيوب

See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details.
