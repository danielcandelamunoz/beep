// Plays the voice's PCM in the same WebView as the microphone, so the
// browser's echo cancellation hears it and removes it from the capture.

/// Milliseconds of audio that ran between `startedAt` and `now`, never more than
/// was scheduled (all values are in ms on the audio clock).
export function playedMs(startedAt: number, now: number, scheduledEnd: number): number {
  return Math.max(0, Math.min(now, scheduledEnd) - startedAt);
}

/// Milliseconds of 16-bit mono PCM in `bytes` at `rate`.
export function chunkDuration(bytes: number, rate: number): number {
  return (bytes / 2 / rate) * 1000;
}

/// Gapless playback of 16-bit mono PCM chunks at the provider's output rate.
export class Playback {
  readonly level: AnalyserNode;
  private readonly context: AudioContext;
  private readonly rate: number;
  private readonly onDrained: () => void;
  private readonly sources = new Set<AudioBufferSourceNode>();
  /// Audio clock time (seconds) where the next chunk starts.
  private nextAt = 0;
  /// Audio clock time (ms) where the current item began, or null before its first chunk.
  private itemStart: number | null = null;

  /// `onDrained` runs when the last queued chunk has played out.
  constructor(rate: number, onDrained: () => void = () => {}) {
    this.rate = rate;
    this.onDrained = onDrained;
    this.context = new AudioContext({ sampleRate: rate });
    this.level = this.context.createAnalyser();
    this.level.fftSize = 256;
    this.level.connect(this.context.destination);
    if (this.context.state === "suspended") void this.context.resume().catch(() => {});
  }

  /// Whether audio is queued or playing.
  get busy(): boolean {
    return this.sources.size > 0;
  }

  push(pcmBase64: string): void {
    const bytes = Uint8Array.from(atob(pcmBase64), ch => ch.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    const samples = Math.floor(bytes.length / 2);
    if (samples === 0) return;

    const buffer = this.context.createBuffer(1, samples, this.rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < samples; i++) data[i] = view.getInt16(i * 2, true) / 0x8000;

    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.level);
    source.onended = () => {
      this.sources.delete(source);
      if (this.sources.size === 0) this.onDrained();
    };
    this.sources.add(source);

    const at = Math.max(this.nextAt, this.context.currentTime);
    source.start(at);
    this.nextAt = at + buffer.duration;
    if (this.itemStart === null) this.itemStart = at * 1000;
  }

  /// Stops all queued audio and returns how many ms of the current item were heard.
  clear(): number {
    const played = this.itemStart === null ? 0 : playedMs(this.itemStart, this.context.currentTime * 1000, this.nextAt * 1000);

    for (const source of this.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already ended.
      }
    }
    this.sources.clear();
    this.nextAt = 0;
    this.itemStart = null;

    return played;
  }

  /// The current item has been fully sent; the next push starts a new one.
  turnDone(): void {
    this.itemStart = null;
  }

  close(): void {
    this.clear();
    void this.context.close().catch(() => {});
  }
}
