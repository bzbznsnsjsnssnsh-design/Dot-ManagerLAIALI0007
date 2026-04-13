import React from "react";
import { motion } from "framer-motion";
import { Clock, Radio } from "lucide-react";
import { formatTime, timeToPercent } from "@/lib/global-timeline";

interface SegmentInfo {
  startTime: number;
  status: "pending" | "processing" | "completed" | "failed";
  audioUrl: string | null;
  progress: string;
}

interface GlobalTimelineRendererProps {
  videoTime: number;
  duration: number;
  activeSegStart: number;
  segments: Map<number, SegmentInfo>;
  segDuration: number;
  isPlaying: boolean;
}

const STATUS_COLORS: Record<string, string> = {
  completed: "bg-emerald-500",
  processing: "bg-amber-400",
  failed: "bg-red-500",
  pending: "bg-slate-600",
};

export function GlobalTimelineRenderer({
  videoTime,
  duration,
  activeSegStart,
  segments,
  segDuration,
  isPlaying,
}: GlobalTimelineRendererProps) {
  const playheadPct = timeToPercent(videoTime, duration);

  const segArr = Array.from(segments.entries())
    .sort(([a], [b]) => a - b)
    .slice(0, 12);

  return (
    <div className="w-full rounded-xl bg-slate-900/60 border border-slate-700/40 p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-slate-300 text-sm font-medium">
          <Radio className={`w-4 h-4 ${isPlaying ? "text-emerald-400 animate-pulse" : "text-slate-500"}`} />
          <span>الجدول الزمني العالمي</span>
        </div>
        <div className="flex items-center gap-1.5 text-xs text-slate-400 font-mono">
          <Clock className="w-3.5 h-3.5" />
          <span className="text-violet-300 font-semibold">{formatTime(videoTime)}</span>
          {duration > 0 && (
            <span className="text-slate-600"> / {formatTime(duration)}</span>
          )}
        </div>
      </div>

      {duration > 0 && (
        <div className="relative h-3 bg-slate-800 rounded-full overflow-hidden">
          {segArr.map(([seg, info]) => {
            const leftPct = timeToPercent(seg, duration);
            const widthPct = timeToPercent(segDuration, duration);
            return (
              <div
                key={seg}
                className={`absolute top-0 h-full opacity-60 transition-all duration-500 ${STATUS_COLORS[info.status] || "bg-slate-600"} ${seg === activeSegStart ? "opacity-100 ring-1 ring-white/30" : ""}`}
                style={{
                  left: `${leftPct}%`,
                  width: `${widthPct}%`,
                  minWidth: "2px",
                }}
                title={`${formatTime(seg)} — ${info.status}`}
              />
            );
          })}
          <motion.div
            className="absolute top-0 h-full w-0.5 bg-white/90 shadow-[0_0_6px_2px_rgba(255,255,255,0.3)] z-10"
            style={{ left: `${playheadPct}%` }}
            transition={{ type: "tween", duration: 0.3 }}
          />
        </div>
      )}

      {segArr.length > 0 && (
        <div className="grid grid-cols-2 gap-1.5">
          {segArr.map(([seg, info]) => (
            <div
              key={seg}
              className={`flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-all ${
                seg === activeSegStart
                  ? "bg-violet-500/15 border border-violet-500/30 text-violet-200"
                  : "bg-slate-800/50 border border-transparent text-slate-400"
              }`}
            >
              <span className="font-mono text-[10px]">{formatTime(seg)}</span>
              <span className={`text-[10px] font-medium ${
                info.status === "completed" ? "text-emerald-400" :
                info.status === "failed" ? "text-red-400" :
                info.status === "processing" ? "text-amber-400" :
                "text-slate-500"
              }`}>
                {info.status === "completed" ? "✅" :
                 info.status === "failed" ? "❌" :
                 info.status === "processing" ? "⚙️" : "⏳"}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
