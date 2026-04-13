export interface TimelineSegment {
  startTime: number;
  endTime: number;
  jobId: string;
  status: "pending" | "processing" | "completed" | "failed";
  audioUrl: string | null;
  progress: string;
  transcript: string | null;
  translation: string | null;
}

export interface GlobalTimelineState {
  videoTime: number;
  duration: number;
  activeSegStart: number;
  segments: Map<number, TimelineSegment>;
  isPlaying: boolean;
}

export function segStartFromTime(time: number, segDuration: number): number {
  return Math.floor(time / segDuration) * segDuration;
}

export function formatTime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function getOverlapSegments(currentSeg: number, segDuration: number, overlapSeconds: number): number[] {
  const segments: number[] = [currentSeg];
  const prevSeg = currentSeg - segDuration;
  const nextSeg = currentSeg + segDuration;
  const nextNextSeg = currentSeg + segDuration * 2;

  if (prevSeg >= 0) segments.push(prevSeg);
  segments.push(nextSeg);
  segments.push(nextNextSeg);

  return segments;
}

export function timeToPercent(time: number, duration: number): number {
  if (!duration) return 0;
  return Math.min(100, Math.max(0, (time / duration) * 100));
}
