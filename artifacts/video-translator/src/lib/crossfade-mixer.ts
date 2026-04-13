export class CrossfadeMixer {
  private audioA: HTMLAudioElement | null = null;
  private audioB: HTMLAudioElement | null = null;
  private active: "A" | "B" = "A";
  private _playbackRate: number = 1.0;
  private _isPlaying = false;
  private _isPending = false;
  private _isPaused = false;
  private _currentUrl = "";

  private ensureElements() {
    if (!this.audioA) {
      this.audioA = new Audio();
      this.audioA.crossOrigin = "anonymous";
      this.audioA.preload = "auto";
    }
    if (!this.audioB) {
      this.audioB = new Audio();
      this.audioB.crossOrigin = "anonymous";
      this.audioB.preload = "auto";
    }
  }

  async init(): Promise<void> {
    this.ensureElements();
  }

  get isPlaying(): boolean {
    return this._isPlaying || this._isPending;
  }

  get isPaused(): boolean {
    return this._isPaused;
  }

  get currentUrl(): string {
    return this._currentUrl;
  }

  async playUrl(
    url: string,
    startOffset: number = 0,
    onEnded?: () => void
  ): Promise<void> {
    if (this._isPending && this._currentUrl === url) return;

    this.ensureElements();
    this._isPaused = false;
    this._isPending = true;
    this._currentUrl = url;

    const next: "A" | "B" = this.active === "A" ? "B" : "A";
    const currentEl = this.active === "A" ? this.audioA! : this.audioB!;
    const nextEl = next === "A" ? this.audioA! : this.audioB!;

    currentEl.pause();
    currentEl.src = "";
    currentEl.onended = null;
    currentEl.oncanplay = null;

    nextEl.onended = null;
    nextEl.oncanplay = null;
    nextEl.src = url;
    nextEl.playbackRate = this._playbackRate;
    nextEl.volume = 1;

    nextEl.onended = () => {
      this._isPlaying = false;
      this._currentUrl = "";
      if (onEnded) onEnded();
    };

    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          nextEl.oncanplay = null;
          resolve();
        }, 3000);

        nextEl.oncanplay = () => {
          clearTimeout(timeout);
          nextEl.oncanplay = null;
          if (startOffset > 0.1) {
            nextEl.currentTime = startOffset;
          }
          resolve();
        };

        nextEl.load();
      });

      await nextEl.play();
      this._isPlaying = true;
    } catch {
      this._isPlaying = false;
      this._currentUrl = "";
    } finally {
      this._isPending = false;
    }

    this.active = next;
  }

  async preload(url: string): Promise<void> {
    this.ensureElements();
    const idle: "A" | "B" = this.active === "A" ? "B" : "A";
    const idleEl = idle === "A" ? this.audioA! : this.audioB!;
    if (idleEl.src !== url && !this._isPlaying && !this._isPending) {
      idleEl.src = url;
      idleEl.load();
    }
  }

  set playbackRate(rate: number) {
    this._playbackRate = rate;
    if (this.audioA) this.audioA.playbackRate = rate;
    if (this.audioB) this.audioB.playbackRate = rate;
  }

  get playbackRate(): number {
    return this._playbackRate;
  }

  pause() {
    if (this.audioA) this.audioA.pause();
    if (this.audioB) this.audioB.pause();
    this._isPlaying = false;
    this._isPending = false;
    this._isPaused = true;
  }

  resume() {
    if (this._isPaused) {
      const current = this.active === "A" ? this.audioA : this.audioB;
      if (current && current.src) {
        current.play().catch(() => {});
        this._isPlaying = true;
        this._isPaused = false;
      }
    }
  }

  seekTo(seconds: number) {
    const current = this.active === "A" ? this.audioA : this.audioB;
    if (!current || !current.src) return;
    const dur = current.duration;
    if (!isNaN(dur) && isFinite(dur) && seconds >= 0 && seconds < dur) {
      current.currentTime = seconds;
    }
  }

  getCurrentTime(): number {
    const current = this.active === "A" ? this.audioA : this.audioB;
    return current?.currentTime ?? 0;
  }

  stop() {
    if (this.audioA) {
      this.audioA.pause();
      this.audioA.src = "";
      this.audioA.onended = null;
      this.audioA.oncanplay = null;
    }
    if (this.audioB) {
      this.audioB.pause();
      this.audioB.src = "";
      this.audioB.onended = null;
      this.audioB.oncanplay = null;
    }
    this._isPlaying = false;
    this._isPending = false;
    this._isPaused = false;
    this._currentUrl = "";
    this.active = "A";
  }

  destroy() {
    this.stop();
    this.audioA = null;
    this.audioB = null;
  }
}
