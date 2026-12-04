/**
 * `player.audio.cue@1`: one audio sequence at a time on a screen.
 *
 * A sequence is 1 to 16 audio variants that one of the plugin's current
 * state entries declares, so the Player already holds each of them: the
 * Server delivered it and the host verified it before the state reached the
 * Runtime. The items play one after the other, and the host adds no gap: the
 * next item is loaded while the one before it plays.
 *
 * One sequence plays at a time for every plugin. Each plugin has at most
 * `PLAYER_AUDIO_CUE_MAX_WAITING` waiting sequences; a new one drops that
 * plugin's oldest waiting sequence. The host refuses a cue while the screen
 * sleeps, and stops the playing sequence when the screen falls asleep or its
 * plugin ends.
 */
import {
  PLAYER_AUDIO_CUE_MAX_ITEMS,
  PLAYER_AUDIO_CUE_MAX_WAITING,
  type PlayerAudioCueEnd,
  type PlayerAudioCueService,
  type PlayerMediaRef,
} from "@tilecast/plugin-sdk/player";
import type { PlayerServiceProvider } from "./services";

/** The part of an audio element the queue uses; tests supply a fake. */
export interface CueAudio {
  src: string;
  volume: number;
  preload: string;
  play(): Promise<void>;
  pause(): void;
  addEventListener(type: "ended" | "error", listener: () => void): void;
}

interface Sequence {
  readonly owner: symbol;
  readonly sources: readonly string[];
  readonly volume: number;
  readonly finish: (end: PlayerAudioCueEnd) => void;
}

export interface AudioCuesOptions {
  resolve(assetId: string, variantId: string): string;
  /** Test seam; defaults to `new Audio()`. */
  createAudio?: () => CueAudio;
}

export class AudioCues {
  private readonly waiting: Sequence[] = [];
  private playing: { sequence: Sequence; audio: CueAudio | null } | null = null;
  private awake = true;
  private readonly createAudio: () => CueAudio;

  constructor(private readonly options: AudioCuesOptions) {
    this.createAudio =
      options.createAudio ?? (() => new Audio() as unknown as CueAudio);
  }

  setAwake(awake: boolean): void {
    this.awake = awake;
    if (!awake) {
      for (const sequence of this.waiting.splice(0)) sequence.finish("stopped");
      this.stopPlaying("stopped");
    }
  }

  provider(): PlayerServiceProvider<PlayerAudioCueService> {
    return {
      name: "player.audio.cue",
      version: 1,
      bind: (context) => {
        const owner = Symbol(context.pluginId);
        const declared = (ref: PlayerMediaRef) =>
          context
            .entries()
            .some((entry) =>
              entry.media.some(
                (media) =>
                  media.assetId === ref?.assetId &&
                  media.variantId === ref?.variantId,
              ),
            );
        return {
          api: {
            cue: (cue) => {
              const items = cue?.items;
              if (
                !Array.isArray(items) ||
                items.length < 1 ||
                items.length > PLAYER_AUDIO_CUE_MAX_ITEMS ||
                typeof cue.volume !== "number" ||
                !(cue.volume >= 0 && cue.volume <= 1)
              ) {
                return { accepted: false, code: "invalid" };
              }
              if (!this.awake) return { accepted: false, code: "asleep" };
              const sources: string[] = [];
              for (const item of items as readonly PlayerMediaRef[]) {
                if (!declared(item))
                  return { accepted: false, code: "audio_item_missing" };
                try {
                  sources.push(
                    this.options.resolve(item.assetId, item.variantId),
                  );
                } catch {
                  return { accepted: false, code: "audio_item_missing" };
                }
              }
              let finish!: (end: PlayerAudioCueEnd) => void;
              const ended = new Promise<PlayerAudioCueEnd>((resolve) => {
                finish = resolve;
              });
              const ours = this.waiting.filter(
                (sequence) => sequence.owner === owner,
              );
              if (ours.length >= PLAYER_AUDIO_CUE_MAX_WAITING) {
                const oldest = ours[0]!;
                this.waiting.splice(this.waiting.indexOf(oldest), 1);
                oldest.finish("dropped");
              }
              this.waiting.push({
                owner,
                sources,
                volume: cue.volume,
                finish,
              });
              this.next();
              return { accepted: true, ended };
            },
          },
          dispose: () => {
            for (let index = this.waiting.length - 1; index >= 0; index -= 1) {
              if (this.waiting[index]!.owner === owner)
                this.waiting.splice(index, 1)[0]!.finish("stopped");
            }
            if (this.playing?.sequence.owner === owner)
              this.stopPlaying("stopped");
          },
        };
      },
    };
  }

  private stopPlaying(end: PlayerAudioCueEnd): void {
    const current = this.playing;
    if (!current) return;
    this.playing = null;
    current.audio?.pause();
    current.sequence.finish(end);
    this.next();
  }

  private next(): void {
    if (this.playing || !this.awake) return;
    const sequence = this.waiting.shift();
    if (!sequence) return;
    const current: { sequence: Sequence; audio: CueAudio | null } = {
      sequence,
      audio: null,
    };
    this.playing = current;
    const load = (index: number): CueAudio => {
      const audio = this.createAudio();
      audio.preload = "auto";
      audio.volume = sequence.volume;
      audio.src = sequence.sources[index]!;
      return audio;
    };
    const play = (index: number, audio: CueAudio) => {
      if (this.playing !== current) return;
      current.audio = audio;
      // Load the next item while this one plays, so none waits for a load.
      const following =
        index + 1 < sequence.sources.length ? load(index + 1) : null;
      let settled = false;
      const done = (failed: boolean) => {
        if (settled || this.playing !== current) return;
        settled = true;
        if (failed) return this.stopPlaying("failed");
        if (following) return play(index + 1, following);
        this.stopPlaying("played");
      };
      audio.addEventListener("ended", () => done(false));
      audio.addEventListener("error", () => done(true));
      audio.play().catch(() => done(true));
    };
    play(0, load(0));
  }
}
