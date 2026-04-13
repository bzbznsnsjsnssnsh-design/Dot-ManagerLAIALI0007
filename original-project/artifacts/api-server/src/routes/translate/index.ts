import { Router, type IRouter } from "express";
import { createReadStream, existsSync } from "fs";
import { createJob, getJob } from "./jobs.js";
import { processVideoSegment, getAudioPath, TTS_VOICES } from "./processor.js";
import { saveCookies, deleteCookies, hasCookies } from "./cookies.js";

const router: IRouter = Router();

router.get("/translate/models", (_req, res) => {
  res.json({ voices: TTS_VOICES });
});

router.get("/translate/cookies/status", async (_req, res) => {
  const has = await hasCookies();
  res.json({ hasCookies: has });
});

router.post("/translate/cookies", async (req, res) => {
  const { cookies } = req.body as { cookies?: string };
  if (!cookies || typeof cookies !== "string" || cookies.trim().length < 10) {
    res.status(400).json({ error: "يرجى تقديم محتوى الكوكيز" });
    return;
  }
  try {
    await saveCookies(cookies.trim());
    res.json({ success: true, message: "تم حفظ الكوكيز بنجاح ✅" });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "فشل حفظ الكوكيز" });
  }
});

router.delete("/translate/cookies", async (_req, res) => {
  await deleteCookies();
  res.json({ success: true, message: "تم حذف الكوكيز" });
});

router.post("/translate/process", async (req, res) => {
  const { videoUrl, startTime, voice, translationEngine, useOverlap } = req.body as {
    videoUrl?: string;
    startTime?: number;
    voice?: string;
    translationEngine?: string;
    useOverlap?: boolean;
  };

  if (!videoUrl || typeof startTime !== "number" || !voice) {
    res.status(400).json({ error: "validation_error", message: "videoUrl, startTime, and voice are required" });
    return;
  }

  const job = createJob(startTime);

  processVideoSegment({
    jobId: job.jobId,
    videoUrl,
    startTime,
    voice,
    translationEngine: (translationEngine as any) || "google",
    forceAudioExtraction: true,
    useOverlap: useOverlap !== false,
  }).catch(() => {});

  res.json({ jobId: job.jobId, status: job.status, message: "بدأت المعالجة" });
});

router.get("/translate/status/:jobId", (req, res) => {
  const { jobId } = req.params;
  if (!jobId) {
    res.status(400).json({ error: "validation_error", message: "jobId is required" });
    return;
  }

  const job = getJob(jobId);
  if (!job) {
    res.status(404).json({ error: "not_found", message: "المهمة غير موجودة" });
    return;
  }

  res.json({
    jobId: job.jobId,
    status: job.status,
    progress: job.progress,
    audioUrl: job.status === "completed" ? `/api/translate/audio/${job.jobId}` : null,
    transcript: job.transcript,
    translation: job.translation,
    error: job.error,
    startTime: job.startTime,
  });
});

router.get("/translate/stream/:jobId", (req, res) => {
  const { jobId } = req.params;
  if (!jobId) {
    res.status(400).json({ error: "validation_error", message: "jobId is required" });
    return;
  }

  const job = getJob(jobId);
  if (!job) {
    res.status(404).json({ error: "not_found", message: "المهمة غير موجودة" });
    return;
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const sendEvent = (data: object) => {
    try {
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    } catch {}
  };

  sendEvent({ type: "connected", jobId });

  const interval = setInterval(() => {
    const currentJob = getJob(jobId);
    if (!currentJob) {
      clearInterval(interval);
      res.end();
      return;
    }

    sendEvent({
      type: "update",
      jobId,
      status: currentJob.status,
      progress: currentJob.progress,
      audioUrl: currentJob.status === "completed" ? `/api/translate/audio/${jobId}` : null,
      transcript: currentJob.transcript,
      translation: currentJob.translation,
      error: currentJob.error,
      startTime: currentJob.startTime,
    });

    if (currentJob.status === "completed" || currentJob.status === "failed") {
      sendEvent({ type: "done", jobId, status: currentJob.status });
      clearInterval(interval);
      setTimeout(() => {
        try { res.end(); } catch {}
      }, 500);
    }
  }, 400);

  req.on("close", () => {
    clearInterval(interval);
  });
});

router.get("/translate/audio/:jobId", (req, res) => {
  const { jobId } = req.params;
  if (!jobId) {
    res.status(400).json({ error: "validation_error", message: "jobId is required" });
    return;
  }

  const audioPath = getAudioPath(jobId);
  if (!audioPath || !existsSync(audioPath)) {
    res.status(404).json({ error: "not_found", message: "الصوت غير متوفر" });
    return;
  }

  res.setHeader("Content-Type", "audio/mpeg");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Access-Control-Allow-Origin", "*");
  createReadStream(audioPath).pipe(res);
});

export default router;
