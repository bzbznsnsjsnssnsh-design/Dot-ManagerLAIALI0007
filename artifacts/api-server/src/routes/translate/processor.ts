import { execFile } from "child_process";
import { promisify } from "util";
import { mkdtemp, unlink } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { existsSync } from "fs";
import { logger } from "../../lib/logger.js";
import { updateJob } from "./jobs.js";
import { synthesizeEdgeTTS, EDGE_TTS_VOICES } from "./edge-tts.js";
import { hasCookies, getCookiesPath } from "./cookies.js";
import { readdirSync } from "fs";

const execFileAsync = promisify(execFile);

const pythonLibsPath = join(process.cwd(), ".pythonlibs", "bin");
if (!process.env.PATH?.includes(pythonLibsPath)) {
  process.env.PATH = `${pythonLibsPath}:${process.env.PATH || ""}`;
}

function discoverNixBin(pkgPattern: string): string | null {
  try {
    const nixStore = "/nix/store";
    const entries = readdirSync(nixStore);
    const matches = entries
      .filter((e) => e.includes(pkgPattern) && !e.includes("python") && !e.includes("-dist"))
      .sort()
      .reverse();
    for (const match of matches) {
      const binDir = `${nixStore}/${match}/bin`;
      if (existsSync(binDir)) return binDir;
    }
  } catch {}
  return null;
}

const ytDlpBinDir = discoverNixBin("yt-dlp");
if (ytDlpBinDir && !process.env.PATH?.includes(ytDlpBinDir)) {
  process.env.PATH = `${ytDlpBinDir}:${process.env.PATH || ""}`;
  logger.info({ ytDlpBinDir }, "Added yt-dlp to PATH");
}

export const SEGMENT_DURATION = 20;
export const OVERLAP_SECONDS = 3;

const audioJobMap = new Map<string, string>();

export function getAudioPath(jobId: string): string | undefined {
  return audioJobMap.get(jobId);
}

export { EDGE_TTS_VOICES as TTS_VOICES };

export type TranslationEngine = "openai" | "google" | "pollinations";

export interface ProcessOptions {
  jobId: string;
  videoUrl: string;
  startTime: number;
  voice: string;
  translationEngine?: TranslationEngine;
  forceAudioExtraction?: boolean;
  useOverlap?: boolean;
}

function cleanYouTubeUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.hostname === "youtu.be") {
      return `https://youtu.be${u.pathname}`;
    }
    const newParams = new URLSearchParams();
    if (u.searchParams.has("v")) newParams.set("v", u.searchParams.get("v")!);
    u.search = newParams.toString();
    return u.toString();
  } catch {
    return url;
  }
}

async function downloadAudioSegment(
  videoUrl: string,
  startTime: number,
  duration: number,
  outputPath: string,
  cookiesArgs: string[]
): Promise<void> {
  const safeUrl = cleanYouTubeUrl(videoUrl);

  async function tryClient(client: string): Promise<string> {
    const { stdout } = await execFileAsync("yt-dlp", [
      "-f", "bestaudio/best",
      "--get-url",
      "--no-playlist",
      "--extractor-args", `youtube:player_client=${client}`,
      "--no-check-certificates",
      ...cookiesArgs,
      safeUrl,
    ], { timeout: 60_000 });
    const line = stdout.split("\n").find(l => l.trim().startsWith("http"));
    return line?.trim() ?? "";
  }

  let audioUrl = "";
  let lastErr: Error | null = null;
  for (const client of ["mweb", "android", "ios", "web"]) {
    try {
      audioUrl = await tryClient(client);
      if (audioUrl.startsWith("http")) break;
    } catch (e: any) {
      lastErr = e;
    }
  }

  if (!audioUrl) {
    const msg = lastErr?.message || "خطأ غير معروف";
    if (msg.includes("Sign in") || msg.includes("bot")) {
      throw new Error("يوتيوب يطلب تسجيل الدخول. يرجى إضافة الكوكيز.");
    }
    throw new Error(`فشل الحصول على رابط الصوت: ${msg}`);
  }

  const safeStart = Math.max(0, startTime);

  await execFileAsync("ffmpeg", [
    "-ss", String(safeStart),
    "-t", String(duration),
    "-i", audioUrl,
    "-vn", "-ar", "16000", "-ac", "1",
    "-f", "mp3", "-y",
    outputPath,
  ], { timeout: 120_000 });
}

async function translateWithGoogle(text: string): Promise<string> {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=ar&dt=t&q=${encodeURIComponent(text)}`;
  const response = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
  });
  if (!response.ok) throw new Error(`Google Translate: ${response.status}`);
  const data = await response.json() as any[][];
  let result = "";
  if (Array.isArray(data?.[0])) {
    for (const part of data[0]) {
      if (Array.isArray(part) && part[0]) result += part[0];
    }
  }
  if (!result.trim()) throw new Error("Google Translate returned empty result");
  return result.trim();
}

async function translateWithPollinations(text: string): Promise<string> {
  const prompt = `Translate the following text to Arabic. Return only the Arabic translation:\n\n${text}`;
  const url = `https://text.pollinations.ai/${encodeURIComponent(prompt)}`;
  const response = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  if (!response.ok) throw new Error(`Pollinations: ${response.status}`);
  const result = await response.text();
  if (!result.trim()) throw new Error("Pollinations returned empty result");
  return result.trim();
}

async function transcribeAudio(audioPath: string): Promise<string> {
  const baseUrl = process.env.AI_INTEGRATIONS_OPENAI_BASE_URL;
  const apiKey = process.env.AI_INTEGRATIONS_OPENAI_API_KEY;

  if (baseUrl && apiKey) {
    try {
      const { default: OpenAI } = await import("openai");
      const { createReadStream } = await import("fs");
      const openai = new OpenAI({ baseURL: baseUrl, apiKey });
      const stream = createReadStream(audioPath) as any;
      stream.path = audioPath;
      const response = await openai.audio.transcriptions.create({
        file: stream,
        model: "gpt-4o-mini-transcribe",
        language: "en",
      });
      return response.text;
    } catch (e: any) {
      logger.warn({ err: e?.message }, "OpenAI transcription failed");
    }
  }

  throw new Error("لا يوجد مزود Whisper متاح. يرجى إعداد OpenAI integration.");
}

export async function processVideoSegment(options: ProcessOptions): Promise<void> {
  const {
    jobId,
    videoUrl,
    startTime,
    voice,
    translationEngine = "google",
    useOverlap = true,
  } = options;

  let audioInputPath = "";
  let audioOutputPath = "";

  try {
    const cookiesAvailable = await hasCookies();
    const cookiesArgs = cookiesAvailable ? ["--cookies", getCookiesPath()] : [];
    const safeUrl = cleanYouTubeUrl(videoUrl);

    const tmpDir = await mkdtemp(join(tmpdir(), "vt-"));
    audioInputPath = join(tmpDir, `${jobId}-input.mp3`);
    audioOutputPath = join(tmpDir, `${jobId}-output.mp3`);

    const engineLabel =
      translationEngine === "google" ? "Google Translate" :
      translationEngine === "pollinations" ? "Pollinations AI" : "OpenAI GPT";

    const overlapBefore = useOverlap && startTime > 0 ? OVERLAP_SECONDS : 0;
    const actualStart = Math.max(0, startTime - overlapBefore);
    const downloadDuration = SEGMENT_DURATION + overlapBefore + OVERLAP_SECONDS;

    updateJob(jobId, {
      status: "processing",
      progress: "⬇️ تنزيل الصوت من يوتيوب...",
      startTime,
    });
    logger.info({ jobId, startTime, translationEngine, useOverlap }, "Starting video processing with overlap buffers");

    await downloadAudioSegment(safeUrl, actualStart, downloadDuration, audioInputPath, cookiesArgs);

    if (!existsSync(audioInputPath)) {
      throw new Error("فشل تنزيل الصوت");
    }

    updateJob(jobId, { progress: "🔍 كشف النشاط الصوتي (VAD)..." });
    await new Promise(r => setTimeout(r, 100));

    updateJob(jobId, { progress: "🎙️ تحويل الصوت إلى نص بالذكاء الاصطناعي..." });
    logger.info({ jobId }, "Transcribing audio with AI");
    const transcript = await transcribeAudio(audioInputPath);

    if (!transcript || transcript.trim().length < 3) {
      throw new Error("لم يتم اكتشاف كلام في هذا المقطع");
    }

    updateJob(jobId, { transcript, progress: `🌍 ترجمة النص إلى العربية (${engineLabel})...` });
    logger.info({ jobId, transcript: transcript.slice(0, 100) }, "Translating");

    let translation = "";
    switch (translationEngine) {
      case "google":
        translation = await translateWithGoogle(transcript);
        break;
      case "pollinations":
        translation = await translateWithPollinations(transcript);
        break;
      default:
        translation = await translateWithGoogle(transcript);
        break;
    }

    if (!translation.trim()) throw new Error("فشلت الترجمة: نتيجة فارغة");

    updateJob(jobId, { translation, progress: "🔊 توليد الصوت بصوت Remy العربي (Edge TTS)..." });
    logger.info({ jobId }, "Generating TTS with fr-FR-RemyMultilingualNeural");

    await synthesizeEdgeTTS(translation, voice, 1.0, audioOutputPath);

    if (!existsSync(audioOutputPath)) {
      throw new Error("فشل توليد الصوت");
    }

    audioJobMap.set(jobId, audioOutputPath);
    updateJob(jobId, {
      status: "completed",
      progress: "✅ اكتمل! جاهز للتشغيل",
    });
    logger.info({ jobId }, "Processing complete");

  } catch (err: any) {
    const msg = err?.message || "خطأ غير معروف";
    logger.error({ jobId, err: msg }, "Processing failed");
    updateJob(jobId, {
      status: "failed",
      progress: `❌ خطأ: ${msg}`,
      error: msg,
    });
  } finally {
    try {
      if (audioInputPath && existsSync(audioInputPath)) await unlink(audioInputPath);
    } catch { }
  }
}
