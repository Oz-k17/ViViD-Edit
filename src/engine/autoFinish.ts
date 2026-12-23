/**
 * おまかせで仕上げる: 音を測って、詰める所と音量を決める（計算は model/autoFinish.ts）。
 * 1 本ずつ読んで、測ったらすぐ手放す（何本もの音を同時に持つと、iPad ではメモリが足りなくなる）。
 */
import { analyzeLoudness } from '../analysis/audio/loudness';
import { usedSourceRange } from '../model/analysisEdits';
import { draftVolume } from '../model/audioFinish';
import { finishTargets, soundOf, type FinishPlan } from '../model/autoFinish';
import type { TimeRange } from '../model/tempo';
import type { Sequence } from '../model/types';
import { assetHasSound, mediaRegistry } from './media';
import { decodeAssetAudioRange } from './offline-export';
import { tempoPlan } from './tempoPlan';

/** これより長いクリップは測らない（「自動」タブの間を詰めると同じ上限）。 */
export const FINISH_LIMIT_SECONDS = 20 * 60;

export interface FinishMeasure {
  plans: FinishPlan[];
  /** 測れなかったもの（そのまま知らせる文）。 */
  notes: string[];
}

export async function measureFinish(
  sequence: Sequence,
  want: { tempo: boolean; level: boolean },
  onProgress: (done: number, total: number) => void,
  cancelled: () => boolean,
): Promise<FinishMeasure | null> {
  const plans: FinishPlan[] = [];
  const notes: string[] = [];
  if (!want.tempo && !want.level) return { plans, notes };
  const targets = finishTargets(sequence).filter((c) => !soundOf(sequence, c).muted && assetHasSound(c.mediaId));
  // 同じ録画から切った何本かは、音量をそろえて動かす（1 本ずつ変えると、つなぎ目で声の大きさが変わる）。いちばん長いもので決める。
  const volumes = new Map<string, { volume: number; seconds: number; short: boolean; name: string }>();
  for (const [i, clip] of targets.entries()) {
    if (cancelled()) return null;
    onProgress(i, targets.length);
    const name = mediaRegistry.get(clip.mediaId)?.name ?? '動画';
    const range = usedSourceRange(clip);
    if (range.to - range.from > FINISH_LIMIT_SECONDS) {
      notes.push(`「${name}」は 20 分より長いので、間と音量はそのままです（分割するとできます）。`);
      continue;
    }
    const decoded = await decodeAssetAudioRange(clip.mediaId!, range.from, range.to).catch(() => null);
    if (cancelled()) return null;
    if (!decoded) {
      notes.push(`「${name}」の音を読めなかったので、間と音量はそのままです。`);
      continue;
    }
    let keep: TimeRange[] | null = null;
    if (want.tempo) {
      const plan = tempoPlan(analyzeLoudness(decoded.buffer), 0.5, null);
      keep = plan.keep.map((r) => ({ start: r.start + decoded.start, end: r.end + decoded.start }));
    }
    if (want.level) {
      const v = draftVolume(decoded.buffer, decoded.start, keep && keep.length > 0 ? keep : null);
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
  onProgress(targets.length, targets.length);
  const mediaOf = new Map(targets.map((c) => [c.id, c.mediaId!]));
  return { plans: plans.map((p) => ({ ...p, volume: volumes.get(mediaOf.get(p.clipId)!)?.volume ?? null })), notes };
}
