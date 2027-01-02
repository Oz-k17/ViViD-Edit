import { useSyncExternalStore } from 'react';
import { player } from '../../engine/player';
import { keysFromTiming } from '../../model/effects';
import { keyAt, moveKey, putKey, sampleKeys, segmentAt } from '../../model/keyframes';
import { EFFECT_META, type Clip, type Effect } from '../../model/types';
import { useEditor } from '../../store/editor';
import { Icon } from '../Icon';
import { Slider } from '../ui';
import { clipSeconds, keyGap, keyMoment, localTime } from './ClipTransform';
import { EffectTimingRow } from './EffectTimingRow';
import { KeyStrip } from './KeyStrip';

/** かかっているエフェクト 1 つぶん（強さ・いつ効かせるか・キーフレーム）。 */
export function EffectItem({
  effect,
  duration,
  time,
  gap,
  moment,
  playing,
  onPlay,
  onSeek,
  onChange,
  onRemove,
}: {
  effect: Effect;
  duration: number;
  /** 頭からの秒。 */
  time: number;
  gap: number;
  /** キーを打つ時刻を決める（再生中なら止める）。 */
  moment: () => number;
  playing?: boolean;
  onPlay?: () => void;
  onSeek: (time: number) => void;
  /** ドラッグ中は続けて呼ばれるので、変え方は「いまの値から」で渡す。 */
  onChange: (patch: (effect: Effect) => Partial<Effect>, key?: string) => void;
  onRemove: () => void;
}) {
  const label = EFFECT_META[effect.type].label;
  const { keys } = effect;
  const value = keys ? sampleKeys(keys, time)[0] : effect.intensity;
  return (
    <li>
      <div className="effect-head">
        <strong>{label}</strong>
        <button type="button" className="danger" aria-label={`${label}を外す`} onClick={onRemove}>
          <Icon name="xmark" size={14} />
        </button>
      </div>
      <Slider
        value={value}
        min={0}
        max={1}
        onChange={(v) => {
          const t = keys ? moment() : 0;
          onChange((e) => (e.keys ? { keys: putKey(e.keys, t, [v], gap) } : { intensity: v }), 'fx');
        }}
        format={(v) => `${Math.round(v * 100)}%`}
      />
      <EffectTimingRow
        effect={effect}
        duration={duration}
        onChange={(timing) => onChange(() => ({ timing, keys: undefined }), 'fxt')}
        // いまの効かせ方を、そのままキーにして始める。
        onKeys={() => onChange((e) => ({ keys: keysFromTiming(e, duration) }))}
      />
      {keys && (
        <KeyStrip
          length={duration}
          times={keys.map((k) => k.t)}
          time={time}
          gap={gap}
          format={clipSeconds}
          ease={segmentAt(keys, time, gap) ? (segmentAt(keys, time, gap)!.ease ?? 'smooth') : null}
          playing={playing}
          onPlay={onPlay}
          onSeek={onSeek}
          onToggle={() => {
            const t = moment();
            const left = keys.filter((k) => k !== keyAt(keys, t, gap));
            if (left.length === keys.length) onChange(() => ({ keys: putKey(keys, t, sampleKeys(keys, t), gap) }));
            // 最後の 1 つを外したら、その強さのまま「ずっと」に戻す。
            else if (left.length === 0) onChange(() => ({ keys: undefined, timing: null, intensity: value }));
            else onChange(() => ({ keys: left }));
          }}
          onMove={(from, to) => onChange((e) => ({ keys: moveKey(e.keys ?? [], from, to, gap) }), 'fxKeyMove')}
          onEase={(ease) => {
            const from = segmentAt(keys, time, gap);
            onChange(() => ({ keys: keys.map((k) => (k === from ? { ...k, ease } : k)) }));
          }}
        />
      )}
    </li>
  );
}

/** クリップにかかっているエフェクトの一覧。再生ヘッドを見るのは、ここだけ（欄ぜんぶを描き直さないように）。 */
export function ClipEffects({ clip }: { clip: Clip }) {
  const { sequence, apply } = useEditor();
  const keyed = clip.effects.some((e) => e.keys);
  const time = useSyncExternalStore(player.subscribeTime, player.getTime, player.getTime);
  const change = (fn: (effects: Effect[]) => Effect[], key?: string) =>
    apply((seq) => ({ ...seq, clips: seq.clips.map((c) => (c.id === clip.id ? { ...c, effects: fn(c.effects) } : c)) }), key);
  return (
    <ul className="effect-list">
      {clip.effects.map((effect) => (
        <EffectItem
          key={effect.id}
          effect={effect}
          duration={clip.duration}
          time={keyed ? localTime(clip, sequence, time) : 0}
          gap={keyGap(sequence)}
          moment={() => keyMoment(clip, sequence)}
          onSeek={(t) => {
            if (player.playing) player.pause();
            player.seek(clip.start + Math.min(t, clip.duration - 1 / (sequence.fps || 30)));
          }}
          onChange={(patch, key) => change((list) => list.map((e) => (e.id === effect.id ? { ...e, ...patch(e) } : e)), key && `${key}:${effect.id}`)}
          onRemove={() => change((list) => list.filter((e) => e.id !== effect.id))}
        />
      ))}
    </ul>
  );
}
