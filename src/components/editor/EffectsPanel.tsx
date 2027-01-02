/**
 * 「エフェクト」タブ。トランジションを、押すか、タイムラインの継ぎ目へドラッグして付ける。
 * 付ける先の決め方は model/transitions.ts の targetSeams。
 */

import { useMemo, useSyncExternalStore } from 'react';
import { formatTime } from '../../engine/media';
import { player } from '../../engine/player';
import { applyEffectSet, takesEffects } from '../../model/effectSet';
import { seamsOf, setTransition, targetSeams } from '../../model/transitions';
import { TRANSITION_META, type TransitionType } from '../../model/types';
import { useApp } from '../../store/app';
import { openCraft } from '../../store/craft';
import { useEditor } from '../../store/editor';
import { Icon } from '../Icon';
import { EmptyHint, Field, Panel, Slider } from '../ui';
import { TRANSITION_DND_TYPE } from './MultiTimeline';
import { TRANSITION_ICON } from './transitionIcon';
import { TransitionHint, TransitionName } from './TransitionPicker';

export function EffectsPanel() {
  const { sequence, selection, apply } = useEditor();
  const sets = useApp().templates.filter((t) => t.kind === 'effect');
  const visuals = sequence.clips.filter((c) => selection.includes(c.id) && takesEffects(c)).map((c) => c.id);
  const seams = useMemo(() => seamsOf(sequence), [sequence]);
  // 再生中に毎回描き直さないよう、時刻ではなく「付ける先」が変わったときだけ描く。
  const find = () => targetSeams(seams, sequence.clips, selection, player.getTime());
  const key = useSyncExternalStore(player.subscribeTime, () => find().map((s) => s.clipId).join());
  const ids = key ? key.split(',') : [];
  const targets = ids.flatMap((id) => sequence.clips.find((c) => c.id === id)?.transitionIn ?? []);
  const type = targets.length > 0 && targets.every((t) => t.type === targets[0].type) ? targets[0].type : null;
  const shown = targets.find((t) => t.type !== 'none');
  const times = new Set(seams.filter((s) => ids.includes(s.clipId)).map((s) => s.time.toFixed(1)));
  const where = times.size > 1 ? `${times.size} か所` : formatTime(seams.find((s) => s.clipId === ids[0])?.time ?? 0);

  return (
    <Panel title="エフェクト">
      <h3 className="fx-title">
        トランジション
        {ids.length > 0 && <span className="fx-target">{where} の継ぎ目</span>}
      </h3>
      {ids.length === 0 && (
        <EmptyHint>{seams.length === 0 ? '映像を 2 つくっつけると、継ぎ目に付けられます。' : '選んだ映像には、継ぎ目がありません。'}</EmptyHint>
      )}
      <div className="transition-grid in-panel">
        {(Object.keys(TRANSITION_META) as TransitionType[]).map((t) => (
          <TransitionHint key={t} type={t}>
            <button
              type="button"
              className={type === t ? 'transition-card active' : 'transition-card'}
              aria-pressed={type === t}
              // 付ける先が無くてもドラッグはできるように、disabled にはしない。
              aria-disabled={ids.length === 0}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(TRANSITION_DND_TYPE, t);
                e.dataTransfer.effectAllowed = 'copy';
              }}
              onClick={() => ids.length > 0 && apply((seq) => setTransition(seq, ids, { type: t }))}
            >
              <span className="transition-icon"><Icon name={TRANSITION_ICON[t]} size={20} /></span>
              <TransitionName type={t} />
            </button>
          </TransitionHint>
        ))}
      </div>
      {shown && (
        <Field label="長さ" hint="秒">
          <Slider
            value={shown.duration}
            min={0.1}
            max={2}
            step={0.05}
            onChange={(duration) => apply((seq) => setTransition(seq, ids, { duration }), `trDur:${key}`)}
            format={(v) => `${v.toFixed(2)}s`}
          />
        </Field>
      )}

      <h3 className="fx-title fx-second">
        自分のエフェクト
        {sets.length > 0 && <span className="fx-target">{visuals.length > 0 ? `選んだ映像 ${visuals.length} 本` : '映像を選ぶと付けられます'}</span>}
      </h3>
      <div className="chip-row wrap">
        {sets.map((s) =>
          s.kind === 'effect' ? (
            <button key={s.id} type="button" className="chip" disabled={visuals.length === 0} onClick={() => apply((seq) => applyEffectSet(seq, visuals, s.effects))}>
              {s.name}
            </button>
          ) : null,
        )}
        <button type="button" className="chip" onClick={() => openCraft('effect')}>
          <Icon name="plus" size={15} />作る
        </button>
      </div>
    </Panel>
  );
}
