import { execFile } from "child_process";
import { promisify } from "util";
import { mkdtemp, unlink, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { existsSync, readdirSync } from "fs";
import { logger } from "../../lib/logger.js";
import { updateJob } from "./jobs.js";
import { synthesizeEdgeTTS, EDGE_TTS_VOICES } from "./edge-tts.js";
import { hasCookies, getCookiesPath } from "./cookies.js";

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

interface WordTimestamp {
  word: string;
  start: number;
  end: number;
}

interface SentenceSegment {
  text: string;
  translatedText: string;
  start: number;
  end: number;
  ttsPath: string;
  ttsDuration: number;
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

async function transcribeWithWordTimestamps(
  audioPath: string
): Promise<{ text: string; words: WordTimestamp[] }> {
  const baseUrl = process.env.AI_INTEGRATIONS_OPENAI_BASE_URL;
  const apiKey = process.env.AI_INTEGRATIONS_OPENAI_API_KEY;

  if (!baseUrl || !apiKey) {
    throw new Error("لا يوجد مزود Whisper متاح. يرجى إعداد OpenAI integration.");
  }

  const { default: OpenAI } = await import("openai");
  const { createReadStream } = await import("fs");
  const openai = new OpenAI({ baseURL: baseUrl, apiKey });

  try {
    const stream = createReadStream(audioPath) as any;
    stream.path = audioPath;

    const response = await (openai.audio.transcriptions.create as any)({
      file: stream,
      model: "whisper-1",
      response_format: "verbose_json",
      timestamp_granularities: ["word"],
    });

    const words: WordTimestamp[] = ((response as any).words ?? []).map((w: any) => ({
      word: w.word ?? "",
      start: w.start ?? 0,
      end: w.end ?? 0,
    }));

    logger.info({ wordCount: words.length }, "Got word-level timestamps from Whisper");

    return { text: (response as any).text ?? "", words };
  } catch (e: any) {
    logger.warn({ err: e?.message }, "whisper-1 failed, trying gpt-4o-mini-transcribe");

    const stream2 = createReadStream(audioPath) as any;
    stream2.path = audioPath;

    const response2 = await openai.audio.transcriptions.create({
      file: stream2,
      model: "gpt-4o-mini-transcribe",
    });

    return { text: response2.text ?? "", words: [] };
  }
}

function buildSentencesFromWords(
  words: WordTimestamp[],
  fallbackText: string,
  audioStartOffset: number,
  segmentStart: number,
  segmentEnd: number
): Array<{ text: string; start: number; end: number }> {
  if (words.length === 0) {
    if (!fallbackText.trim()) return [];
    const chunks = splitTextIntoChunks(fallbackText, 60);
    const chunkDuration = (segmentEnd - segmentStart) / chunks.length;
    return chunks.map((text, i) => ({
      text,
      start: segmentStart + i * chunkDuration,
      end: segmentStart + (i + 1) * chunkDuration,
    }));
  }

  const sentences: Array<{ text: string; start: number; end: number }> = [];
  let currentWords: WordTimestamp[] = [];

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const nextWord = words[i + 1];

    const absStart = word.start + audioStartOffset;
    const absEnd = word.end + audioStartOffset;

    if (absEnd < segmentStart || absStart >= segmentEnd) continue;

    currentWords.push({ word: word.word, start: absStart, end: absEnd });

    const accText = currentWords.map(w => w.word).join("").trim();
    const endsWithPunct = /[.!?,;]$/.test(accText);
    const nextAbsStart = nextWord ? nextWord.start + audioStartOffset : Infinity;
    const gap = nextAbsStart - absEnd;
    const longGap = gap > 0.6;
    const tooLong = accText.length > 70;
    const isLast = !nextWord || nextAbsStart >= segmentEnd;

    if ((endsWithPunct && currentWords.length >= 3) || longGap || tooLong || isLast) {
      if (accText.length > 1) {
        sentences.push({
          text: accText,
          start: currentWords[0].start,
          end: currentWords[currentWords.length - 1].end,
        });
      }
      currentWords = [];
    }
  }

  return sentences;
}

function splitTextIntoChunks(text: string, maxLen: number): string[] {
  const words = text.split(" ");
  const chunks: string[] = [];
  let current = "";
  for (const word of words) {
    if ((current + " " + word).trim().length > maxLen && current) {
      chunks.push(current.trim());
      current = word;
    } else {
      current = (current + " " + word).trim();
    }
  }
  if (current) chunks.push(current);
  return chunks;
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
  const response = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!response.ok) throw new Error(`Pollinations: ${response.status}`);
  const result = await response.text();
  if (!result.trim()) throw new Error("Pollinations returned empty result");
  return result.trim();
}

async function getAudioDuration(filePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v", "quiet",
      "-print_format", "json",
      "-show_format",
      filePath,
    ], { timeout: 10_000 });
    const data = JSON.parse(stdout);
    return parseFloat(data.format?.duration ?? "0") || 0;
  } catch {
    return 0;
  }
}

function atempoFilter(ratio: number): string {
  const clamped = Math.min(2.5, Math.max(1.0, ratio));
  if (clamped <= 2.0) return `atempo=${clamped.toFixed(3)}`;
  return `atempo=2.000,atempo=${(clamped / 2).toFixed(3)}`;
}

async function buildTimedAudio(
  sentences: SentenceSegment[],
  segmentStart: number,
  segmentDuration: number,
  outputPath: string
): Promise<void> {
  if (sentences.length === 0) {
    await execFileAsync("ffmpeg", [
      "-f", "lavfi",
      "-i", `anullsrc=r=44100:cl=mono`,
      "-t", String(segmentDuration),
      "-q:a", "2",
      "-y", outputPath,
    ], { timeout: 30_000 });
    return;
  }

  const inputs: string[] = [
    "-t", String(segmentDuration),
    "-f", "lavfi",
    "-i", "anullsrc=r=44100:cl=stereo",
  ];

  const filterParts: string[] = [];
  const mixLabels: string[] = ["[0:a]"];

  sentences.forEach((s, i) => {
    const delayMs = Math.max(0, Math.round((s.start - segmentStart) * 1000));
    inputs.push("-i", s.ttsPath);
    filterParts.push(`[${i + 1}:a]adelay=${delayMs}|${delayMs}[a${i}]`);
    mixLabels.push(`[a${i}]`);
  });

  const filterComplex = [
    ...filterParts,
    `${mixLabels.join("")}amix=inputs=${mixLabels.length}:normalize=0:duration=first[out]`,
  ].join(";");

  await execFileAsync("ffmpeg", [
    ...inputs,
    "-filter_complex", filterComplex,
    "-map", "[out]",
    "-t", String(segmentDuration),
    "-q:a", "2",
    "-y", outputPath,
  ], { timeout: 120_000 });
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

  const tmpDir = await mkdtemp(join(tmpdir(), "vt-"));
  const audioInputPath = join(tmpDir, `input.mp3`);
  const audioOutputPath = join(tmpDir, `output.mp3`);

  try {
    const cookiesAvailable = await hasCookies();
    const cookiesArgs = cookiesAvailable ? ["--cookies", getCookiesPath()] : [];
    const safeUrl = cleanYouTubeUrl(videoUrl);

    const overlapBefore = useOverlap && startTime > 0 ? OVERLAP_SECONDS : 0;
    const actualStart = Math.max(0, startTime - overlapBefore);
    const downloadDuration = SEGMENT_DURATION + overlapBefore + OVERLAP_SECONDS;

    updateJob(jobId, {
      status: "processing",
      progress: "⬇️ تنزيل الصوت من يوتيوب...",
      startTime,
    });

    await downloadAudioSegment(safeUrl, actualStart, downloadDuration, audioInputPath, cookiesArgs);

    if (!existsSync(audioInputPath)) {
      throw new Error("فشل تنزيل الصوت");
    }

    updateJob(jobId, { progress: "🎙️ تحليل الكلام وتحديد مواضع الجمل..." });

    const { text: rawTranscript, words } = await transcribeWithWordTimestamps(audioInputPath);

    if (!rawTranscript || rawTranscript.trim().length < 3) {
      throw new Error("لم يتم اكتشاف كلام في هذا المقطع");
    }

    const segmentEnd = startTime + SEGMENT_DURATION;

    const rawSentences = buildSentencesFromWords(
      words,
      rawTranscript,
      actualStart,
      startTime,
      segmentEnd
    );

    if (rawSentences.length === 0) {
      throw new Error("لا يوجد كلام في نطاق هذا المقطع");
    }

    updateJob(jobId, {
      transcript: rawSentences.map(s => s.text).join(" "),
      progress: `🌍 ترجمة ${rawSentences.length} جملة...`,
    });

    const translatedSentences: Array<{ text: string; translatedText: string; start: number; end: number }> = [];

    for (const s of rawSentences) {
      try {
        let translatedText = "";
        if (translationEngine === "pollinations") {
          translatedText = await translateWithPollinations(s.text);
        } else {
          translatedText = await translateWithGoogle(s.text);
        }
        translatedSentences.push({ ...s, translatedText });
      } catch {
        translatedSentences.push({ ...s, translatedText: s.text });
      }
    }

    const fullTranslation = translatedSentences.map(s => s.translatedText).join(" ");
    updateJob(jobId, { translation: fullTranslation });

    updateJob(jobId, { progress: `🔊 توليد الصوت لـ ${translatedSentences.length} جملة (Edge TTS)...` });

    const builtSentences: SentenceSegment[] = [];

    for (let i = 0; i < translatedSentences.length; i++) {
      const s = translatedSentences[i];
      const rawTtsPath = join(tmpDir, `tts_raw_${i}.mp3`);
      const finalTtsPath = join(tmpDir, `tts_${i}.mp3`);

      try {
        await synthesizeEdgeTTS(s.translatedText, voice, 1.0, rawTtsPath);
        const rawDuration = await getAudioDuration(rawTtsPath);

        if (rawDuration < 0.1) continue;

        const timeSlot = Math.max(0.5, s.end - s.start);
        let usedPath = rawTtsPath;
        let ttsDuration = rawDuration;

        if (rawDuration > timeSlot * 1.1) {
          const tempo = Math.min(2.5, rawDuration / timeSlot);
          const filter = atempoFilter(tempo);

          await execFileAsync("ffmpeg", [
            "-i", rawTtsPath,
            "-filter:a", filter,
            "-y", finalTtsPath,
          ], { timeout: 30_000 });

          if (existsSync(finalTtsPath)) {
            usedPath = finalTtsPath;
            ttsDuration = await getAudioDuration(finalTtsPath);
          }
        }

        builtSentences.push({
          text: s.text,
          translatedText: s.translatedText,
          start: s.start,
          end: s.end,
          ttsPath: usedPath,
          ttsDuration,
        });
      } catch (e: any) {
        logger.warn({ err: e?.message, i }, "TTS generation failed for sentence, skipping");
      }
    }

    if (builtSentences.length === 0) {
      throw new Error("فشل توليد الصوت");
    }

    updateJob(jobId, { progress: "🎵 بناء الصوت المتزامن مع الفيديو..." });

    await buildTimedAudio(builtSentences, startTime, SEGMENT_DURATION, audioOutputPath);

    if (!existsSync(audioOutputPath)) {
      throw new Error("فشل بناء ملف الصوت النهائي");
    }

    audioJobMap.set(jobId, audioOutputPath);
    updateJob(jobId, {
      status: "completed",
      progress: "✅ اكتمل! الصوت متزامن مع الفيديو",
    });

    logger.info({ jobId, sentenceCount: builtSentences.length }, "Processing complete with sentence-level sync");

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
      if (existsSync(audioInputPath)) await unlink(audioInputPath);
    } catch {}
  }
}
