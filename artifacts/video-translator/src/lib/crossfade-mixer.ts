export class CrossfadeMixer {
  private audioA: HTMLAudioElement | null = null;
  private audioB: HTMLAudioElement | null = null;
  private active: "A" | "B" = "A";
  private _playbackRate: number = 1.0;
  private _isPlaying = false;
  private _isPaused = false;
  private _currentUrl = "";
  private _pendingUrl = "";

  private _preloadUrl = "";
  private _preloadReady = false;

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
    return this._isPlaying || this._pendingUrl !== "";
  }

  get isPaused(): boolean {
    return this._isPaused;
  }

  get currentUrl(): string {
    return this._currentUrl || this._pendingUrl;
  }

  private get activeEl(): HTMLAudioElement | null {
    return this.active === "A" ? this.audioA : this.audioB;
  }

  private get idleEl(): HTMLAudioElement | null {
    return this.active === "A" ? this.audioB : this.audioA;
  }

  private get idleSide(): "A" | "B" {
    return this.active === "A" ? "B" : "A";
  }

  async preload(url: string): Promise<void> {
    this.ensureElements();
    if (this._preloadUrl === url && this._preloadReady) return;
    if (this._currentUrl === url || this._pendingUrl === url) return;

    const idle = this.idleEl!;
    this._preloadUrl = url;
    this._preloadReady = false;

    idle.oncanplay = null;
    idle.src = url;
    idle.load();

    await new Promise<void>((resolve) => {
      const done = () => {
        idle.oncanplay = null;
        if (this._preloadUrl === url) {
          this._preloadReady = true;
        }
        resolve();
      };
      const timeout = setTimeout(done, 6000);
      idle.oncanplay = () => {
        clearTimeout(timeout);
        done();
      };
    });
  }

  async playUrl(
    url: string,
    startOffset: number = 0,
    onEnded?: () => void
  ): Promise<void> {
    this.ensureElements();

    if ((this._currentUrl === url || this._pendingUrl === url) && this._isPlaying) {
      if (startOffset > 0.1) this.seekTo(startOffset);
      return;
    }

    if (this._pendingUrl === url) return;

    this._isPaused = false;
    this._pendingUrl = url;

    const isPreloaded = this._preloadUrl === url && this._preloadReady;

    const current = this.activeEl!;
    const next = this.idleEl!;
    const nextSide = this.idleSide;

    current.pause();
    current.onended = null;
    current.oncanplay = null;

    next.onended = null;
    if (!isPreloaded) {
      next.oncanplay = null;
      next.src = url;
      next.load();
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          next.oncanplay = null;
          resolve();
        }, 5000);
        next.oncanplay = () => {
          clearTimeout(timeout);
          next.oncanplay = null;
          resolve();
        };
      });
    } else {
      next.oncanplay = null;
      this._preloadUrl = "";
      this._preloadReady = false;
    }

    if (this._pendingUrl !== url) {
      return;
    }

    next.playbackRate = this._playbackRate;
    next.volume = 1;

    if (startOffset > 0.05) {
      next.currentTime = startOffset;
      await new Promise(r => setTimeout(r, 25));
    }

    if (this._pendingUrl !== url) {
      return;
    }

    next.onended = () => {
      this._isPlaying = false;
      this._currentUrl = "";
      if (onEnded) onEnded();
    };

    try {
      await next.play();
      if (this._pendingUrl === url) {
        this._isPlaying = true;
        this._currentUrl = url;
        this._pendingUrl = "";
        this.active = nextSide;
      }
    } catch {
      this._isPlaying = false;
      this._pendingUrl = "";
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
    this._isPaused = true;
  }

  resume() {
    if (this._isPaused) {
      const el = this.activeEl;
      if (el && el.src) {
        el.play().catch(() => {});
        this._isPlaying = true;
        this._isPaused = false;
      }
    }
  }

  seekTo(seconds: number) {
    const el = this.activeEl;
    if (!el || !el.src) return;
    const dur = el.duration;
    if (!isNaN(dur) && isFinite(dur) && seconds >= 0 && seconds < dur) {
      el.currentTime = seconds;
    }
  }

  getCurrentTime(): number {
    return this.activeEl?.currentTime ?? 0;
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
    this._isPaused = false;
    this._currentUrl = "";
    this._pendingUrl = "";
    this._preloadUrl = "";
    this._preloadReady = false;
    this.active = "A";
  }

  destroy() {
    this.stop();
    this.audioA = null;
    this.audioB = null;
  }
}
