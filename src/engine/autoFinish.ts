/**
 * おまかせで仕上げる: 音を測って、詰める所と音量を決める（計算は model/autoFinish.ts）。
 * 音は少しずつ読みながら測り、標本はすぐ捨てる（丸ごと展開すると、20 分で 1GB を超えて iPad では落ちる）。
 */
import { usedSourceRange } from '../model/analysisEdits';
import { volumeFor } from '../model/audioFinish';
import { loudnessOfSpans } from '../model/audioMeter';
import { finishTargets, musicTargets, musicVolume, soundOf, type FinishPlan } from '../model/autoFinish';
import type { TimeRange } from '../model/tempo';
import type { Sequence } from '../model/types';
import { assetHasSound, mediaRegistry } from './media';
import { measureAssetAudio } from './offline-export';
import { tempoPlan } from './tempoPlan';

/** これより長いクリップは測らない（詰める所が千を超え、組み替えに時間がかかりすぎる）。ちょうど 20 分の録画は端数が付くので、少し余裕を見る。 */
export const FINISH_LIMIT_SECONDS = 20 * 60 + 5;

/** BGM の大きさを測るのは、頭からこの長さまで（秒）。曲の大きさはそれで分かる。 */
const MUSIC_LISTEN_SECONDS = 180;
/** 詰められる間がこの割合より多ければ、曲ではなく話し声とみなす。 */
const TALK_LIKE_SILENCE = 0.08;

/** モノラルの音は、仕上がりでは左右の 2 つから鳴るので、測った値より 3 LU 大きくなる。声と BGM は、仕上がりの大きさで比べる。 */
const monoGain = (channels: number) => (channels === 1 ? 10 * Math.log10(2) : 0);

export interface FinishMeasure {
  plans: FinishPlan[];
  /** BGM の音量（クリップの id → 倍率）。変えないものは入らない。 */
  music: Map<string, number>;
  /** 測れなかったもの（そのまま知らせる文）。 */
  notes: string[];
}

export async function measureFinish(
  sequence: Sequence,
  want: { tempo: boolean; level: boolean; music: boolean },
  /** `ratio` は、いま測っている 1 本の中での進み具合（0〜1）。 */
  onProgress: (done: number, total: number, ratio: number) => void,
  cancelled: () => boolean,
): Promise<FinishMeasure | null> {
  const plans: FinishPlan[] = [];
  const notes: string[] = [];
  const music = new Map<string, number>();
  if (!want.tempo && !want.level && !want.music) return { plans, notes, music };
  const songs = want.music ? musicTargets(sequence).filter((c) => assetHasSound(c.mediaId)) : [];
  /** いちばん長く話している動画の声の大きさ（いまの音量での LUFS と、倍率 1 での LUFS）。 */
  let voice: { seconds: number; mediaId: string; raw: number; now: number } | null = null;
  const targets = finishTargets(sequence).filter((c) => !soundOf(sequence, c).muted && assetHasSound(c.mediaId));
  // 同じ録画から切った何本かは、音量をそろえて動かす（1 本ずつ変えると、つなぎ目で声の大きさが変わる）。いちばん長いもので決める。
  const volumes = new Map<string, { volume: number; seconds: number; short: boolean; name: string }>();
  for (const [i, clip] of targets.entries()) {
    if (cancelled()) return null;
    onProgress(i, targets.length + songs.length, 0);
    const name = mediaRegistry.get(clip.mediaId)?.name ?? '動画';
    const range = usedSourceRange(clip);
    if (range.to - range.from > FINISH_LIMIT_SECONDS) {
      notes.push(`「${name}」は 20 分より長いので、間と音量はそのままです（分割するとできます）。`);
      continue;
    }
    const measured = await measureAssetAudio(clip.mediaId!, range.from, range.to, {
      onProgress: (ratio) => onProgress(i, targets.length + songs.length, ratio),
      cancelled,
    }).catch(() => null);
    if (cancelled()) return null;
    if (!measured) {
      notes.push(`「${name}」の音を読めなかったので、間と音量はそのままです。`);
      continue;
    }
    let keep: TimeRange[] | null = null;
    if (want.tempo) {
      const plan = tempoPlan(measured.track, 0.5, null);
      keep = plan.keep.map((r) => ({ start: r.start + measured.start, end: r.end + measured.start }));
    }
    // 残す所だけを測る（詰めた間の静かな音で、大きさを低く見積もらないように）。
    const spans = keep && keep.length > 0 ? keep.map((r) => ({ start: r.start - measured.start, end: r.end - measured.start })) : null;
    const loud = loudnessOfSpans(measured.blocks, spans);
    if (loud.integratedLufs !== null && (!voice || clip.duration > voice.seconds)) {
      const raw = loud.integratedLufs + monoGain(measured.blocks.channels);
      voice = { seconds: clip.duration, mediaId: clip.mediaId!, raw, now: raw + 20 * Math.log10(Math.max(0.01, soundOf(sequence, clip).volume)) };
    }
    if (want.level) {
      const v = volumeFor(loud);
      const known = volumes.get(clip.mediaId!);
      if (v.limitedBy !== 'unmeasurable' && (!known || clip.duration > known.seconds)) {
        // 割れない所・上限で止まって、目安（-14 LUFS）に 2 以上届かないものは、そう知らせる。
        const short = v.limitedBy !== 'none' && (v.afterLufs ?? -14) < -16;
        volumes.set(clip.mediaId!, { volume: v.volume, seconds: clip.duration, short, name });
      }
    }
    plans.push({ clipId: clip.id, keep, volume: null });
  }
  for (const v of volumes.values()) {
    if (v.short) notes.push(`「${v.name}」はもとの声が小さいので、割れないところまで上げました。まだ小さければ、書き出しの「音量（試験的）」で仕上げてください。`);
  }
  // BGM は、仕上げたあとの声の大きさに合わせて決める。
  const levelled = voice && volumes.get(voice.mediaId);
  const voiceLufs = voice ? (levelled ? voice.raw + 20 * Math.log10(levelled.volume) : voice.now) : null;
  for (const [i, clip] of (voiceLufs === null ? [] : songs).entries()) {
    if (cancelled()) return null;
    const at = targets.length + i;
    const all = targets.length + songs.length;
    onProgress(at, all, 0);
    const asset = mediaRegistry.get(clip.mediaId);
    const range = usedSourceRange(clip);
    const end = Math.min(range.to, asset?.duration || range.to, range.from + MUSIC_LISTEN_SECONDS);
    const heard = await measureAssetAudio(clip.mediaId!, range.from, end, { onProgress: (ratio) => onProgress(at, all, ratio), cancelled }).catch(() => null);
    if (cancelled()) return null;
    if (!heard) continue;
    // 間の多い音は、あとから録ったナレーションかもしれない。声を小さくしてしまわないよう、触らない。
    const quiet = tempoPlan(heard.track, 0.5, null).removed / Math.max(1, heard.track.duration);
    if (quiet > TALK_LIKE_SILENCE) {
      notes.push(`「${asset?.name ?? '音'}」は話し声かもしれないので、音量はそのままです。`);
      continue;
    }
    const song = loudnessOfSpans(heard.blocks, null).integratedLufs;
    const volume = musicVolume(clip.volume, song === null ? null : song + monoGain(heard.blocks.channels), voiceLufs);
    if (volume !== null) music.set(clip.id, volume);
  }
  onProgress(targets.length + songs.length, targets.length + songs.length, 0);
  const mediaOf = new Map(targets.map((c) => [c.id, c.mediaId!]));
  return { plans: plans.map((p) => ({ ...p, volume: volumes.get(mediaOf.get(p.clipId)!)?.volume ?? null })), notes, music };
}
