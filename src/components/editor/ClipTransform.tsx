import { useSyncExternalStore } from 'react';
import { player } from '../../engine/player';
import { clearKeys, easeOf, keyAt, keyTimes, lockRatio, moveKeys, restOf, setEase, setValue, toggleAll, toggleKey, valueAt, type PoseProp } from '../../model/keyframes';
import type { Clip, Sequence } from '../../model/types';
import { useEditor } from '../../store/editor';
import { InspectorSection } from './InspectorSection';
import { KeyStrip } from './KeyStrip';
import { PoseRows } from './PoseRows';

/** 「同じ所」とみなす幅。1 コマの半分。 */
export const keyGap = (sequence: Pick<Sequence, 'fps'>) => 0.5 / (sequence.fps || 30);

/** 再生ヘッドの、クリップの頭からの秒（外にあるときは近い方の端）。 */
export const localTime = (clip: Clip, sequence: Pick<Sequence, 'fps'>, time = player.time) =>
  Math.max(0, Math.min(clip.duration - 1 / (sequence.fps || 30), time - clip.start));

/**
 * キーを打つ・値を変える時刻を決める。再生中なら止め、再生ヘッドがクリップの外なら中へ動かす
 *（見えていない所にキーが付かないように）。
 */
export function keyMoment(clip: Clip, sequence: Pick<Sequence, 'fps'>): number {
  if (player.playing) player.pause();
  const local = localTime(clip, sequence);
  if (Math.abs(clip.start + local - player.time) > 1e-6) player.seek(clip.start + local);
  return local;
}

export const clipSeconds = (t: number) => `${t.toFixed(2)}s`;

function usePose(clip: Clip) {
  const { sequence, apply } = useEditor();
  const time = useSyncExternalStore(player.subscribeTime, player.getTime, player.getTime);
  const change = (fn: (c: Clip) => Clip, key?: string) =>
    apply((seq) => ({ ...seq, clips: seq.clips.map((c) => (c.id === clip.id ? fn(c) : c)) }), key ? `${key}:${clip.id}` : undefined);
  return { sequence, gap: keyGap(sequence), local: localTime(clip, sequence, time), change };
}

/** テロップの位置・大きさなどと、キーフレーム。 */
export function ClipTransform({ clip }: { clip: Clip }) {
  const { sequence, gap, local, change } = usePose(clip);
  const times = keyTimes(clip.keys, gap);
  const { width: W, height: H } = sequence;
  const set = (prop: PoseProp, value: number[], key?: string) => {
    const t = clip.keys ? keyMoment(clip, sequence) : local;
    change((c) => setValue(c, prop, t, value, gap), key);
  };
  return (
    <InspectorSection
      id="props.place"
      title="トランスフォームとキーフレーム"
      defaultOpen
      help="時刻を動かして値を変えると、キーの間がつながって動きます。キーを打ったあとは、プレビューで文字をドラッグしてもキーになります。"
      summary={times.length > 0 ? `キー ${times.length} 個` : '動きなし'}
    >
      <KeyStrip
        length={clip.duration}
        times={times}
        time={local}
        gap={gap}
        format={clipSeconds}
        ease={easeOf(clip.keys, local, gap)}
        onSeek={(t) => {
          if (player.playing) player.pause();
          player.seek(clip.start + Math.min(t, clip.duration - 1 / (sequence.fps || 30)));
        }}
        onToggle={() => {
          const t = keyMoment(clip, sequence);
          change((c) => toggleAll(c, t, gap));
        }}
        onMove={(from, to) => change((c) => moveKeys(c, from, to, gap), 'keyMove')}
        onEase={(ease) => change((c) => setEase(c, local, ease, gap))}
      />
      <PoseRows
        value={(prop) => valueAt(clip, prop, local)}
        keyed={(prop) => (!clip.keys?.[prop] ? 'none' : keyAt(clip.keys[prop], local, gap) ? 'here' : 'some')}
        position={{ unit: [W, H], from: [W / 2, H / 2], min: [-W / 2, -H / 2], max: [W * 1.5, H * 1.5] }}
        locked={clip.ratio === undefined}
        onChange={(prop, value) => set(prop, value, `pose-${prop}`)}
        onReset={(prop) => set(prop, restOf(prop))}
        onKey={(prop) => {
          const t = keyMoment(clip, sequence);
          change((c) => toggleKey(c, prop, t, gap));
        }}
        onLock={(locked) => change((c) => lockRatio(c, locked))}
      />
      {times.length > 0 && (
        <button type="button" className="wide ghost" onClick={() => change((c) => clearKeys(c, local))}>
          キーを全部外す
        </button>
      )}
    </InspectorSection>
  );
}

/** 再生ボタンの並びに出す ◆（テロップを 1 つ選んでいるとき）。 */
export function KeyButton({ className, label }: { className?: string; label?: string }) {
  const { sequence, selection } = useEditor();
  const clip = selection.length === 1 ? sequence.clips.find((c) => c.id === selection[0] && c.kind === 'text') : undefined;
  return clip ? <KeyButtonFor clip={clip} className={className} label={label} /> : null;
}

function KeyButtonFor({ clip, className = '', label }: { clip: Clip; className?: string; label?: string }) {
  const { sequence, gap, local, change } = usePose(clip);
  const here = keyTimes(clip.keys, gap).some((t) => Math.abs(t - local) <= gap);
  return (
    <button
      type="button"
      className={`${className} key-button${here ? ' active' : ''}`}
      aria-pressed={here}
      title={here ? 'ここのキーを外す' : 'ここにキーを打つ'}
      aria-label={here ? 'ここのキーを外す' : 'ここにキーを打つ'}
      onClick={() => {
        const t = keyMoment(clip, sequence);
        change((c) => toggleAll(c, t, gap));
      }}
    >
      <span className="key-mark" />
      {label}
    </button>
  );
}
