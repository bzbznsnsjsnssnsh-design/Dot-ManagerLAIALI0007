import React, { useState, useRef, useEffect, useCallback } from 'react';
import YouTube from 'react-youtube';
import {
  Play, Square, Youtube, Volume2, Loader2, CheckCircle2,
  Cookie, ChevronDown, ChevronUp, Trash2, Globe, Gauge, Radio,
  SkipBack, SkipForward,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';

import { useToast } from '@/hooks/use-toast';
import { useYoutubeUrl } from '@/hooks/use-youtube-url';
import { PipelineBar } from '@/components/pipeline-bar';
import { GlobalTimelineRenderer } from '@/components/global-timeline-renderer';
import { CrossfadeMixer } from '@/lib/crossfade-mixer';

import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { Slider } from '@/components/ui/slider';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

const SEGMENT = 20;
const POLL_MS = 800;
const MAX_RETRIES = 2;
const PRELOAD_AHEAD = 3;

type TranslationEngine = 'google' | 'pollinations';

interface SegJob {
  jobId: string;
  status: 'processing' | 'completed' | 'failed';
  audioUrl: string | null;
  progress: string;
  transcript?: string | null;
  translation?: string | null;
}

function fmt(s: number) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  return `${m}:${String(ss).padStart(2, '0')}`;
}

function segLabel(k: number) {
  return `${fmt(k)} – ${fmt(k + SEGMENT)}`;
}

async function postProcess(
  videoUrl: string,
  startTime: number,
  voice: string,
  translationEngine: TranslationEngine,
): Promise<string> {
  const r = await fetch('/api/translate/process', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoUrl, startTime, voice, translationEngine, forceAudioExtraction: true, useOverlap: true }),
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || 'فشل الطلب');
  return d.jobId as string;
}

async function fetchStatus(jobId: string) {
  const r = await fetch(`/api/translate/status/${jobId}`);
  return r.json();
}

async function fetchCookiesStatus(): Promise<boolean> {
  try {
    const r = await fetch('/api/translate/cookies/status');
    const d = await r.json();
    return d.hasCookies === true;
  } catch { return false; }
}

async function postCookies(content: string): Promise<{ success: boolean; message: string }> {
  const r = await fetch('/api/translate/cookies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cookies: content }),
  });
  const d = await r.json();
  if (!r.ok) return { success: false, message: d.error || 'فشل الحفظ' };
  return { success: true, message: d.message };
}

async function deleteCookiesReq(): Promise<void> {
  await fetch('/api/translate/cookies', { method: 'DELETE' });
}

const TRANSLATION_ENGINES: { value: TranslationEngine; label: string; description: string }[] = [
  { value: 'google', label: 'Google Translate', description: 'ترجمة مجانية عبر جوجل' },
  { value: 'pollinations', label: 'Pollinations AI', description: 'ترجمة مجانية عبر Pollinations' },
];

const DEFAULT_VOICE = 'fr-FR-RemyMultilingualNeural';

export default function Home() {
  const { toast } = useToast();
  const { url, setUrl, videoId, isValid } = useYoutubeUrl();

  const ytRef = useRef<any>(null);
  const mixerRef = useRef<CrossfadeMixer | null>(null);
  const jobsRef = useRef<Map<number, SegJob>>(new Map());
  const activeSegRef = useRef<number>(-1);
  const isRunningRef = useRef(false);
  const stopRequestedRef = useRef(false);
  const playingSegRef = useRef<number>(-1);
  const finishedSegRef = useRef<number>(-1);
  const waitingRef = useRef(false);
  const kickCountRef = useRef<Map<number, number>>(new Map());
  const lastRetryRef = useRef<Map<number, number>>(new Map());
  const lastVideoTimeRef = useRef<number>(-1);
  const lastLoopTimestampRef = useRef<number>(0);
  const sseMapRef = useRef<Map<number, EventSource>>(new Map());
  const isVideoPlayingRef = useRef<boolean>(false);
  const seekResetRef = useRef<boolean>(false);

  const [jobs, setJobs] = useState<Map<number, SegJob>>(new Map());
  const [activeSeg, setActiveSeg] = useState<number>(-1);
  const [processingProgress, setProcessingProgress] = useState('');
  const [isRunning, setIsRunning] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [ytReady, setYtReady] = useState(false);
  const [duration, setDuration] = useState(0);
  const [videoTime, setVideoTime] = useState(0);
  const [selectedVoice, setSelectedVoice] = useState(DEFAULT_VOICE);
  const [selectedEngine, setSelectedEngine] = useState<TranslationEngine>('google');
  const [hasStarted, setHasStarted] = useState(false);
  const [isWaitingForProcess, setIsWaitingForProcess] = useState(false);
  const [manualSpeed, setManualSpeed] = useState<number>(1.0);
  const manualSpeedRef = useRef<number>(1.0);
  const [activeTranslation, setActiveTranslation] = useState<string>('');

  const [showCookies, setShowCookies] = useState(false);
  const [cookieText, setCookieText] = useState('');
  const [hasCookies, setHasCookies] = useState(false);
  const [cookiesSaving, setCookiesSaving] = useState(false);

  const [voices, setVoices] = useState<{ id: string; name: string }[]>([]);

  useEffect(() => {
    fetchCookiesStatus().then(setHasCookies);
    fetch('/api/translate/models')
      .then(r => r.json())
      .then(d => {
        if (d?.voices?.length) {
          setVoices(d.voices);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    manualSpeedRef.current = manualSpeed;
    if (mixerRef.current) {
      mixerRef.current.playbackRate = manualSpeed;
    }
  }, [manualSpeed]);

  useEffect(() => {
    mixerRef.current = new CrossfadeMixer();
    return () => {
      mixerRef.current?.destroy();
    };
  }, []);

  const syncJobs = useCallback(() => {
    setJobs(new Map(jobsRef.current));
  }, []);

  const openSSEForJob = useCallback((seg: number, jobId: string) => {
    if (sseMapRef.current.has(seg)) return;
    const sse = new EventSource(`/api/translate/stream/${jobId}`);
    sseMapRef.current.set(seg, sse);

    sse.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === 'update' || data.type === 'done') {
          jobsRef.current.set(seg, {
            jobId: data.jobId,
            status: data.status,
            audioUrl: data.audioUrl,
            progress: data.progress || '',
            transcript: data.transcript,
            translation: data.translation,
          });
          syncJobs();
          if (seg === activeSegRef.current) {
            setProcessingProgress(data.progress || '');
            if (data.translation) setActiveTranslation(data.translation);
          }
          if (data.status === 'completed' || data.status === 'failed') {
            sse.close();
            sseMapRef.current.delete(seg);
          }
        }
      } catch {}
    };

    sse.onerror = () => {
      sse.close();
      sseMapRef.current.delete(seg);
    };
  }, [syncJobs]);

  const pollJob = useCallback(async (seg: number, jobId: string) => {
    while (true) {
      await new Promise(r => setTimeout(r, POLL_MS));
      try {
        const status = await fetchStatus(jobId);
        jobsRef.current.set(seg, {
          jobId,
          status: status.status,
          audioUrl: status.audioUrl,
          progress: status.progress,
          transcript: status.transcript,
          translation: status.translation,
        });
        syncJobs();
        if (seg === activeSegRef.current) {
          setProcessingProgress(status.progress || '');
          if (status.translation) setActiveTranslation(status.translation);
        }
        if (status.status === 'completed' || status.status === 'failed') break;
      } catch {
        break;
      }
    }
  }, [syncJobs]);

  const startSegJob = useCallback(async (seg: number, force = false) => {
    const count = kickCountRef.current.get(seg) ?? 0;
    if (!force && count > 0) return;
    if (count >= MAX_RETRIES + 1) return;

    kickCountRef.current.set(seg, count + 1);
    lastRetryRef.current.set(seg, Date.now());

    jobsRef.current.set(seg, {
      jobId: '',
      status: 'processing',
      audioUrl: null,
      progress: '⏳ جاري التحضير...',
    });
    syncJobs();

    try {
      const jobId = await postProcess(url, seg, selectedVoice, selectedEngine);
      const entry = jobsRef.current.get(seg);
      if (entry) {
        entry.jobId = jobId;
        jobsRef.current.set(seg, entry);
      }
      openSSEForJob(seg, jobId);
      pollJob(seg, jobId);
    } catch {
      jobsRef.current.set(seg, {
        jobId: '',
        status: 'failed',
        audioUrl: null,
        progress: '❌ فشل الاتصال بالخادم',
      });
      syncJobs();
    }
  }, [url, selectedVoice, selectedEngine, pollJob, syncJobs, openSSEForJob]);

  const handleYtReady = (e: any) => {
    ytRef.current = e.target;
    setYtReady(true);
    const dur = e.target.getDuration();
    if (dur > 0) setDuration(dur);
  };

  const handleYtStateChange = (e: any) => {
    const YT = (window as any).YT;
    if (!YT) return;
    if (e.data === YT.PlayerState.ENDED) {
      isVideoPlayingRef.current = false;
      setIsPlaying(false);
      mixerRef.current?.stop();
    } else if (e.data === YT.PlayerState.PAUSED) {
      if (!waitingRef.current) {
        isVideoPlayingRef.current = false;
        mixerRef.current?.pause();
        setIsPlaying(false);
      }
    } else if (e.data === YT.PlayerState.PLAYING) {
      if (!isVideoPlayingRef.current) {
        isVideoPlayingRef.current = true;
        const currentVideoTime = ytRef.current?.getCurrentTime() ?? 0;
        const isSeeked = lastVideoTimeRef.current >= 0 &&
          Math.abs(currentVideoTime - lastVideoTimeRef.current) > 2;
        if (mixerRef.current?.isPaused && !isSeeked) {
          mixerRef.current.resume();
        } else if (isSeeked) {
          mixerRef.current?.stop();
          playingSegRef.current = -1;
          finishedSegRef.current = -1;
        }
      }
      setIsPlaying(true);
    }
  };

  const playSegAudio = useCallback((seg: number) => {
    const job = jobsRef.current.get(seg);
    if (!job?.audioUrl || !isVideoPlayingRef.current) return;
    const mixer = mixerRef.current;
    if (!mixer) return;
    if (mixer.currentUrl === job.audioUrl && mixer.isPlaying) return;

    playingSegRef.current = seg;
    finishedSegRef.current = -1;
    if (job.translation) setActiveTranslation(job.translation);

    const currentVideoTime = ytRef.current?.getCurrentTime() ?? seg;
    const audioOffset = Math.max(0, currentVideoTime - seg);

    mixer.playUrl(job.audioUrl, audioOffset, () => {
      finishedSegRef.current = seg;
    }).then(() => {
      if (!mixer.isPlaying && playingSegRef.current === seg) {
        playingSegRef.current = -1;
      }
    }).catch(() => {
      if (playingSegRef.current === seg) playingSegRef.current = -1;
    });
    mixer.playbackRate = manualSpeedRef.current;
  }, []);

  const handleSeek = useCallback((deltaSeconds: number) => {
    if (!ytRef.current || !isRunningRef.current) return;

    const currentTime = ytRef.current.getCurrentTime() ?? 0;
    const dur = ytRef.current.getDuration() ?? 0;
    const newTime = Math.max(0, Math.min(dur, currentTime + deltaSeconds));

    const oldSeg = Math.floor(currentTime / SEGMENT) * SEGMENT;
    const newSeg = Math.floor(newTime / SEGMENT) * SEGMENT;

    ytRef.current.seekTo(newTime, true);

    if (newSeg === oldSeg) {
      const audioOffset = Math.max(0, newTime - newSeg);
      mixerRef.current?.seekTo(audioOffset);
      if (mixerRef.current?.isPaused) {
        isVideoPlayingRef.current = true;
        mixerRef.current.resume();
      }
    } else {
      mixerRef.current?.stop();
      isVideoPlayingRef.current = true;
      playingSegRef.current = -1;
      finishedSegRef.current = -1;
      waitingRef.current = false;
      setIsWaitingForProcess(false);
    }

    if (newSeg !== activeSegRef.current) {
      activeSegRef.current = newSeg;
      setActiveSeg(newSeg);
      setProcessingProgress('');
      setActiveTranslation('');
    }

    seekResetRef.current = true;
    lastVideoTimeRef.current = newTime;
    lastLoopTimestampRef.current = Date.now();

    setTimeout(() => { seekResetRef.current = false; }, 800);
  }, []);

  const startTranslation = useCallback(async () => {
    if (!ytRef.current || !isValid || !selectedVoice) return;

    await mixerRef.current?.init();

    isVideoPlayingRef.current = true;
    stopRequestedRef.current = false;
    isRunningRef.current = true;
    waitingRef.current = false;
    setIsRunning(true);
    setHasStarted(true);
    setIsWaitingForProcess(false);
    jobsRef.current.clear();
    kickCountRef.current.clear();
    lastRetryRef.current.clear();
    lastVideoTimeRef.current = -1;
    sseMapRef.current.forEach(sse => sse.close());
    sseMapRef.current.clear();
    mixerRef.current?.stop();
    playingSegRef.current = -1;
    finishedSegRef.current = -1;
    syncJobs();

    const dur = ytRef.current.getDuration() || duration;

    ytRef.current.playVideo();
    setIsPlaying(true);

    const runLoop = async () => {
      while (!stopRequestedRef.current) {
        const now = Date.now();
        const currentTime = ytRef.current?.getCurrentTime() ?? 0;
        setVideoTime(currentTime);

        const elapsed = (now - lastLoopTimestampRef.current) / 1000;
        if (!seekResetRef.current && lastVideoTimeRef.current >= 0 && elapsed > 0 && elapsed < 3) {
          const expectedTime = lastVideoTimeRef.current + elapsed;
          const drift = Math.abs(currentTime - expectedTime);
          if (drift > 4) {
            mixerRef.current?.stop();
            playingSegRef.current = -1;
            finishedSegRef.current = -1;
            waitingRef.current = false;
            setIsWaitingForProcess(false);
          }
        }
        lastVideoTimeRef.current = currentTime;
        lastLoopTimestampRef.current = now;

        const seg = Math.floor(currentTime / SEGMENT) * SEGMENT;

        if (seg !== activeSegRef.current) {
          activeSegRef.current = seg;
          setActiveSeg(seg);
          setProcessingProgress('');
          setActiveTranslation('');
          if (playingSegRef.current !== seg) {
            playingSegRef.current = -1;
            finishedSegRef.current = -1;
          }
        }

        const currentJob = jobsRef.current.get(seg);

        if (!currentJob) {
          startSegJob(seg);
        } else if (currentJob.status === 'failed') {
          const count = kickCountRef.current.get(seg) ?? 0;
          const lastRetry = lastRetryRef.current.get(seg) ?? 0;
          const cooldown = 5000;
          if (count <= MAX_RETRIES && Date.now() - lastRetry > cooldown) {
            startSegJob(seg, true);
          }
        }

        const freshJob = jobsRef.current.get(seg);
        const audioIsActive = mixerRef.current?.isPlaying || false;
        const needsPlay = freshJob?.status === 'completed' && playingSegRef.current !== seg;

        if (!needsPlay) {
          for (let i = 1; i <= PRELOAD_AHEAD; i++) {
            const futureSeg = seg + SEGMENT * i;
            if (futureSeg < dur) {
              if (!kickCountRef.current.has(futureSeg)) startSegJob(futureSeg);
              const futureJob = jobsRef.current.get(futureSeg);
              if (futureJob?.status === 'completed' && futureJob.audioUrl && i === 1) {
                mixerRef.current?.preload(futureJob.audioUrl);
              }
            }
          }
        } else {
          for (let i = 1; i <= PRELOAD_AHEAD; i++) {
            const futureSeg = seg + SEGMENT * i;
            if (futureSeg < dur && !kickCountRef.current.has(futureSeg)) {
              startSegJob(futureSeg);
            }
          }
        }

        if (!freshJob || freshJob.status === 'processing') {
          if (!waitingRef.current) {
            waitingRef.current = true;
            setIsWaitingForProcess(true);
            ytRef.current?.pauseVideo();
          }
          if (freshJob?.progress) setProcessingProgress(freshJob.progress);
        } else if (freshJob.status === 'completed') {
          if (waitingRef.current) {
            waitingRef.current = false;
            setIsWaitingForProcess(false);
            ytRef.current?.playVideo();
            setIsPlaying(true);
          }
          if (playingSegRef.current !== seg) {
            playSegAudio(seg);
          } else if (audioIsActive && !mixerRef.current?.isPaused) {
            const expectedAudioTime = currentTime - seg;
            const actualAudioTime = mixerRef.current?.getCurrentTime() ?? 0;
            const drift = actualAudioTime - expectedAudioTime;
            if (drift < -2.0) {
              mixerRef.current?.seekTo(Math.max(0, expectedAudioTime));
            }
          }
        } else if (freshJob.status === 'failed') {
          const count = kickCountRef.current.get(seg) ?? 0;
          if (count > MAX_RETRIES && waitingRef.current) {
            waitingRef.current = false;
            setIsWaitingForProcess(false);
            ytRef.current?.playVideo();
            setIsPlaying(true);
          }
        }

        await new Promise(r => setTimeout(r, 300));
      }

      isRunningRef.current = false;
      setIsRunning(false);
      setIsWaitingForProcess(false);
      waitingRef.current = false;
    };

    runLoop();
  }, [isValid, selectedVoice, selectedEngine, url, duration, syncJobs, startSegJob, playSegAudio]);

  const stopTranslation = useCallback(() => {
    stopRequestedRef.current = true;
    isRunningRef.current = false;
    isVideoPlayingRef.current = false;
    waitingRef.current = false;
    setIsRunning(false);
    setIsWaitingForProcess(false);

    if (ytRef.current) ytRef.current.pauseVideo();
    mixerRef.current?.stop();
    setIsPlaying(false);
    activeSegRef.current = -1;
    setActiveSeg(-1);
    sseMapRef.current.forEach(sse => sse.close());
    sseMapRef.current.clear();
  }, []);

  const handleSaveCookies = async () => {
    if (!cookieText.trim()) return;
    setCookiesSaving(true);
    const result = await postCookies(cookieText.trim());
    setCookiesSaving(false);
    if (result.success) {
      toast({ title: result.message });
      setHasCookies(true);
      setCookieText('');
    } else {
      toast({ title: 'خطأ', description: result.message, variant: 'destructive' });
    }
  };

  const handleDeleteCookies = async () => {
    await deleteCookiesReq();
    setHasCookies(false);
    toast({ title: 'تم حذف الكوكيز' });
  };

  const activeJob = activeSeg >= 0 ? jobs.get(activeSeg) : undefined;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-6 flex flex-col items-center" dir="rtl">
      <div className="w-full max-w-2xl space-y-4">

        <div className="text-center pt-4 pb-2">
          <div className="flex items-center justify-center gap-2 mb-1">
            <Youtube className="w-6 h-6 text-red-500" />
            <h1 className="text-2xl font-bold text-white">مترجم الفيديو</h1>
            <Radio className={`w-5 h-5 ${isRunning ? 'text-emerald-400 animate-pulse' : 'text-slate-600'}`} />
          </div>
          <p className="text-slate-400 text-sm">ترجمة فورية مستمرة لمقاطع يوتيوب إلى العربية</p>
        </div>

        <Card className="bg-slate-900/50 border-slate-800/60 p-4 space-y-3">
          <div className="space-y-2">
            <label className="text-xs text-slate-400 font-medium">رابط يوتيوب</label>
            <Input
              placeholder="https://youtube.com/watch?v=..."
              value={url}
              onChange={e => setUrl(e.target.value)}
              className="bg-slate-800 border-slate-700 text-slate-100 placeholder:text-slate-500 text-left"
              dir="ltr"
            />
          </div>

          <div className="space-y-2">
            <label className="text-xs text-slate-400 font-medium flex items-center gap-1.5">
              <Globe className="w-3.5 h-3.5" />
              محرك الترجمة
            </label>
            <div className="grid grid-cols-2 gap-2">
              {TRANSLATION_ENGINES.map(engine => (
                <button
                  key={engine.value}
                  onClick={() => setSelectedEngine(engine.value)}
                  className={`p-2.5 rounded-lg border text-right transition-all text-xs ${
                    selectedEngine === engine.value
                      ? 'border-violet-500 bg-violet-500/10 text-violet-300'
                      : 'border-slate-700 bg-slate-800/50 text-slate-400 hover:border-slate-600'
                  }`}
                >
                  <div className="font-medium mb-0.5">{engine.label}</div>
                  <div className="text-slate-500 text-[10px] leading-tight">{engine.description}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-xs text-slate-400 font-medium">الصوت</label>
            <Select value={selectedVoice} onValueChange={setSelectedVoice}>
              <SelectTrigger className="bg-slate-800 border-slate-700 text-slate-100">
                <SelectValue placeholder="اختر الصوت..." />
              </SelectTrigger>
              <SelectContent className="bg-slate-800 border-slate-700">
                {voices.map(v => (
                  <SelectItem key={v.id} value={v.id} className="text-slate-100 focus:bg-slate-700">
                    {v.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <label className="text-xs text-slate-400 font-medium flex items-center gap-1.5">
              <Gauge className="w-3.5 h-3.5" />
              سرعة الصوت المترجم
              <span className="mr-auto text-violet-400 font-mono text-xs bg-violet-900/30 px-2 py-0.5 rounded-full">
                {manualSpeed.toFixed(1)}x
              </span>
            </label>
            <div className="flex items-center gap-3">
              <span className="text-[10px] text-slate-500 font-mono shrink-0">0.5x</span>
              <Slider
                value={[manualSpeed]}
                min={0.5}
                max={2.0}
                step={0.1}
                onValueChange={([v]) => setManualSpeed(Math.round(v * 10) / 10)}
                className="flex-1"
              />
              <span className="text-[10px] text-slate-500 font-mono shrink-0">2.0x</span>
            </div>
            <p className="text-[10px] text-slate-500">
              يُطبَّق فوراً على كل المقاطع عبر محرك الصوت المتقاطع
            </p>
          </div>
        </Card>

        {isValid && (
          <Card className="bg-slate-900/50 border-slate-800/60 overflow-hidden">
            <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
              <div className="absolute inset-0">
                <YouTube
                  videoId={videoId!}
                  onReady={handleYtReady}
                  onStateChange={handleYtStateChange}
                  opts={{
                    width: '100%',
                    height: '100%',
                    playerVars: { autoplay: 0, controls: 1, rel: 0 },
                  }}
                  className="w-full h-full"
                />
              </div>

              <AnimatePresence>
                {isWaitingForProcess && (
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="absolute inset-0 flex flex-col items-center justify-center bg-black/80 backdrop-blur-sm z-10"
                  >
                    <div className="flex flex-col items-center gap-3 text-center px-6">
                      <div className="relative">
                        <div className="w-14 h-14 rounded-full border-4 border-violet-500/30 border-t-violet-500 animate-spin" />
                        <Volume2 className="w-5 h-5 text-violet-400 absolute inset-0 m-auto" />
                      </div>
                      <div>
                        <p className="text-white font-semibold text-base">جاري معالجة الفيديو</p>
                        <p className="text-slate-300 text-sm mt-1">
                          {processingProgress || 'يتم تحضير الترجمة العربية...'}
                        </p>
                        <p className="text-slate-500 text-xs mt-1">سيبدأ الفيديو تلقائياً بعد الانتهاء</p>
                      </div>
                      <div className="flex gap-1.5">
                        {[0, 1, 2].map(i => (
                          <motion.div
                            key={i}
                            className="w-2 h-2 rounded-full bg-violet-500"
                            animate={{ scale: [1, 1.5, 1], opacity: [0.5, 1, 0.5] }}
                            transition={{ duration: 1.2, repeat: Infinity, delay: i * 0.2 }}
                          />
                        ))}
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </Card>
        )}

        {isValid && ytReady && (
          <div className="space-y-2">
            <div className="flex gap-3">
              {!isRunning ? (
                <Button
                  onClick={startTranslation}
                  disabled={!selectedVoice}
                  className="flex-1 bg-violet-600 hover:bg-violet-500 text-white gap-2 h-11"
                >
                  <Play className="w-4 h-4" />
                  شغّل مع الترجمة العربية المستمرة
                  <span className="text-xs opacity-70">
                    ({TRANSLATION_ENGINES.find(e => e.value === selectedEngine)?.label})
                  </span>
                </Button>
              ) : (
                <Button
                  onClick={stopTranslation}
                  variant="destructive"
                  className="flex-1 gap-2 h-11"
                >
                  <Square className="w-4 h-4" />
                  إيقاف الترجمة
                </Button>
              )}
            </div>

            {isRunning && (
              <div className="flex gap-2">
                <Button
                  onClick={() => handleSeek(-10)}
                  variant="outline"
                  className="flex-1 gap-1.5 h-9 border-slate-700 bg-slate-800/60 text-slate-300 hover:bg-slate-700 hover:text-white text-sm"
                >
                  <SkipBack className="w-3.5 h-3.5" />
                  ← 10 ثوانٍ
                </Button>
                <Button
                  onClick={() => handleSeek(10)}
                  variant="outline"
                  className="flex-1 gap-1.5 h-9 border-slate-700 bg-slate-800/60 text-slate-300 hover:bg-slate-700 hover:text-white text-sm"
                >
                  10 ثوانٍ →
                  <SkipForward className="w-3.5 h-3.5" />
                </Button>
              </div>
            )}
          </div>
        )}

        {hasStarted && (
          <PipelineBar
            isVisible={!!activeJob || isRunning}
            progressText={processingProgress}
            segmentLabel={activeSeg >= 0 ? segLabel(activeSeg) : ''}
            done={activeJob?.status === 'completed'}
          />
        )}

        {hasStarted && activeTranslation && (
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            className="w-full rounded-xl bg-slate-900/60 border border-violet-500/20 p-4"
          >
            <div className="text-xs text-slate-500 mb-2 flex items-center gap-1.5">
              <Volume2 className="w-3.5 h-3.5 text-violet-400" />
              <span>الترجمة الحالية</span>
              {activeSeg >= 0 && (
                <span className="mr-auto text-[10px] bg-slate-800 px-2 py-0.5 rounded-full font-mono">
                  {segLabel(activeSeg)}
                </span>
              )}
            </div>
            <p className="text-slate-200 text-sm leading-relaxed">{activeTranslation}</p>
          </motion.div>
        )}

        {hasStarted && (
          <GlobalTimelineRenderer
            videoTime={videoTime}
            duration={duration}
            activeSegStart={activeSeg}
            segments={jobs}
            segDuration={SEGMENT}
            isPlaying={isPlaying}
          />
        )}

        {hasStarted && jobs.size > 0 && (
          <Card className="bg-slate-900/50 border-slate-800/60 p-4 space-y-2">
            <div className="flex items-center gap-2 text-slate-300 text-sm font-medium mb-3">
              <CheckCircle2 className="w-4 h-4 text-violet-400" />
              <span>مقاطع التدفق المستمر</span>
              <span className="mr-auto text-xs text-slate-500">({jobs.size} مقطع)</span>
            </div>
            <div className="space-y-1.5">
              {Array.from(jobs.entries())
                .sort(([a], [b]) => a - b)
                .map(([seg, job]) => (
                  <div
                    key={seg}
                    className={`flex items-center justify-between rounded-lg px-3 py-2 text-xs transition-colors ${
                      seg === activeSeg
                        ? 'bg-violet-500/10 border border-violet-500/30'
                        : 'bg-slate-800/50 border border-transparent'
                    }`}
                  >
                    <span className="text-slate-400 font-mono">{segLabel(seg)}</span>
                    <span className={`font-medium ${
                      job.status === 'completed' ? 'text-emerald-400' :
                      job.status === 'failed' ? 'text-red-400' :
                      'text-amber-400'
                    }`}>
                      {job.status === 'completed' ? '✅ جاهز' :
                       job.status === 'failed' ? '❌ فشل' :
                       <span className="flex items-center gap-1">
                         <Loader2 className="w-3 h-3 animate-spin" />
                         {job.progress?.slice(0, 25) || 'جاري...'}
                       </span>}
                    </span>
                  </div>
                ))}
            </div>
          </Card>
        )}

        <Card className="bg-slate-900/50 border-slate-800/60">
          <button
            onClick={() => setShowCookies(p => !p)}
            className="w-full flex items-center justify-between px-4 py-3 text-sm text-slate-400 hover:text-slate-300 transition-colors"
          >
            <div className="flex items-center gap-2">
              <Cookie className="w-4 h-4" />
              <span>كوكيز يوتيوب</span>
              {hasCookies && (
                <span className="text-[10px] bg-emerald-500/20 text-emerald-400 px-1.5 py-0.5 rounded-full">
                  محفوظة
                </span>
              )}
            </div>
            {showCookies ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>

          <AnimatePresence>
            {showCookies && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                className="overflow-hidden"
              >
                <div className="px-4 pb-4 space-y-3">
                  <p className="text-xs text-slate-500">
                    إذا واجهت مشكلة "bot detection"، أضف كوكيز يوتيوب بصيغة Netscape.
                  </p>
                  <Textarea
                    placeholder="الصق محتوى ملف كوكيز Netscape هنا..."
                    value={cookieText}
                    onChange={e => setCookieText(e.target.value)}
                    className="bg-slate-800 border-slate-700 text-slate-300 text-xs font-mono h-28 resize-none"
                    dir="ltr"
                  />
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      onClick={handleSaveCookies}
                      disabled={cookiesSaving || !cookieText.trim()}
                      className="bg-violet-600 hover:bg-violet-500 text-white gap-1.5"
                    >
                      {cookiesSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                      حفظ الكوكيز
                    </Button>
                    {hasCookies && (
                      <Button
                        size="sm"
                        variant="destructive"
                        onClick={handleDeleteCookies}
                        className="gap-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        حذف
                      </Button>
                    )}
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </Card>

      </div>
    </div>
  );
}
