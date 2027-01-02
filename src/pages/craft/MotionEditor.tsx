/**
 * 素材加工の「テロップの動き」。はじめの姿と弾み方を、動く見本を見ながら決める（model/textMotion.ts）。
 */

import { useEffect, useRef, useState } from 'react';
import { ButtonField, Field, Panel, Segmented, Slider, Toggle } from '../../components/ui';
import { KeyStrip } from '../../components/editor/KeyStrip';
import { PoseRows } from '../../components/editor/PoseRows';
import { player } from '../../engine/player';
import { renderFrame } from '../../engine/renderer';
import { DEFAULT_TEXT, createSequence, textClip } from '../../model/factory';
import { easeOf, keyAt, keyTimes, lockRatio, moveKeys, restOf, setEase, setValue, toggleAll, toggleKey, type PoseProp, type PoseTracks, type Posed } from '../../model/keyframes';
import { applyTextLook } from '../../model/textBulk';
import { MOTION_STARTS, glyphCount, motionKeys, motionPose, motionTimes, tidyMotion, withEnd, type MotionOut, type TextMotion } from '../../model/textMotion';
import type { Sequence, TextProps } from '../../model/types';
import { useNavigate } from '../../router';
import { useApp } from '../../store/app';
import { craftSeed } from '../../store/craft';
import { useEditor } from '../../store/editor';
import { PREVIEW_H, PREVIEW_W, drawBackdrop } from './StyleEditor';
import { CraftActions, CraftList, NameField } from './parts';
import { useDraft } from './useDraft';
import { useLoop } from './useLoop';

interface Editing {
  id: string | null;
  name: string;
  motion: TextMotion;
  duration: number;
}

const START = MOTION_STARTS[1];

/** 動きのキーは 0〜1。これより近ければ同じ所とみなす。 */
const GAP = 0.012;
const LAST = 1 - GAP * 2;
/** 直している間の、いちばん薄い見え方。 */
const GHOST = 0.35;
/** 位置は px のまま持つ。つまみは、画面の幅いっぱいまで。 */
const PX = { unit: [1, 1], from: [0, 0], min: [-1000, -1000], max: [1000, 1000] } satisfies Parameters<typeof PoseRows>[0]['position'];

/** おわり（ふつうの姿）のキーを足して直し、また外す。 */
function editKeys(tracks: PoseTracks, fn: (p: Posed) => Posed): PoseTracks {
  const next = fn({ x: 0, y: 0, scale: 1, rotate: 0, opacity: 1, keys: withEnd(tracks) }).keys ?? {};
  return Object.fromEntries(Object.entries(next).map(([prop, keys]) => [prop, keys.filter((k) => k.t <= LAST + 1e-9)]).filter(([, keys]) => keys.length > 0));
}

export function MotionEditor() {
  const { templates, addTemplate, replaceTemplate, removeTemplate } = useApp();
  const { sequence, selection, apply } = useEditor();
  const navigate = useNavigate();
  const mine = templates.filter((t) => t.kind === 'motion');
  const [editing, setEditing] = useDraft<Editing>(
    'motion',
    () => {
      const seed = craftSeed().motion;
      return { id: null, name: '', motion: { ...(seed?.motion ?? START.motion) }, duration: seed?.duration ?? START.duration };
    },
    !!craftSeed().motion,
  );
  const [look] = useState<TextProps>(() => craftSeed().motion?.text ?? { ...DEFAULT_TEXT, fontSize: 120 });
  const [sample, setSample] = useState(() => craftSeed().motion?.text.content || 'それはズルい！');
  const [slow, setSlow] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const { motion, duration } = editing;
  const set = (patch: Partial<TextMotion>) => setEditing((e) => ({ ...e, motion: { ...e.motion, ...patch } }));

  const keys = motion.keys;
  const setKeys = (fn: (p: Posed) => Posed) => setEditing((e) => ({ ...e, motion: { ...e.motion, keys: editKeys(e.motion.keys ?? {}, fn) } }));
  // 出きってから少し見せて、消えるところまでを繰り返す。
  const length = Math.max(motionTimes(motion, duration, 60, glyphCount(sample)).enter + 1.3, duration * 2 + 0.1);
  const loop = useLoop(length + 0.3, slow ? 0.25 : 1);
  /** 動きの中での時刻（0〜1）。1 より先は、出きったあと。 */
  const at = Math.min(1, loop.time / duration);
  // 流れている間は、どこに打つのか選べないので止めてから。最後はふつうの姿と決まっている。
  const editable = !loop.playing && at <= LAST + 1e-9;
  const pose = motionPose(motion, at);
  const valueOf = (prop: PoseProp): number[] =>
    ({ position: [pose.x, pose.y], scale: [pose.scale], ratio: [pose.ratio], rotate: [pose.rotate], opacity: [pose.alpha], anchor: [pose.ax, pose.ay] })[prop];
  const setPose = (prop: PoseProp, value: number[]) => setKeys((p) => setValue(p.keys?.[prop] ? p : toggleKey(p, prop, at, GAP), prop, at, value, GAP));
  const ghost = !loop.playing && pose.alpha < GHOST;
  const [free, setFree] = useState(!!keys?.ratio);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  /** 止めているときは、見本の文字を掴んで位置を決められる。 */
  const grab = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!keys || !editable) return;
    const canvas = event.currentTarget;
    canvas.setPointerCapture(event.pointerId);
    const ratio = PREVIEW_W / canvas.getBoundingClientRect().width;
    const from = { x: event.clientX, y: event.clientY, pose: [pose.x, pose.y] };
    const move = (e: PointerEvent) => setPose('position', [from.pose[0] + (e.clientX - from.x) * ratio, from.pose[1] + (e.clientY - from.y) * ratio]);
    const up = () => {
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
  };
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const base = createSequence();
    const track = base.tracks.find((t) => t.kind === 'text')!;
    // 止めて直しているときは、透明な時刻でも薄く見せる（見えないと、どこを掴めばよいか分からない）。
    const shown = ghost && motion.keys ? { ...motion, keys: { ...motion.keys, opacity: [{ t: 0, v: [GHOST] }] } } : motion;
    const clip = {
      ...textClip(track.id, 0, length, { ...look, content: sample || 'あAa', animation: 'custom', motion: shown, animationDuration: duration }),
      x: 0,
      y: 0,
    };
    const preview: Sequence = { ...base, width: PREVIEW_W, height: PREVIEW_H, background: 'rgba(0,0,0,0)', clips: [clip] };
    const sources = player.renderSources();
    let raf = 0;
    const draw = () => {
      const time = loop.now();
      drawBackdrop(ctx, 'busy');
      renderFrame(ctx, preview, time, sources, { guides: false });
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [motion, duration, look, sample, length, loop.now, ghost]);

  const save = (asNew: boolean) => {
    const name = editing.name.trim() || `動き ${mine.length + 1}`;
    const body = { kind: 'motion' as const, name, motion: tidyMotion(motion), duration };
    if (editing.id && !asNew) replaceTemplate(editing.id, body);
    const id = editing.id && !asNew ? editing.id : addTemplate(body).id;
    setEditing({ id, name, motion: body.motion, duration });
    setNote(`「${name}」を保存しました。テロップの「出てくるときの動き」から選べます。`);
  };

  const texts = sequence.clips.filter((c) => c.kind === 'text' && c.text);
  const picked = texts.filter((c) => selection.includes(c.id));
  const pops = texts.filter((c) => c.text!.animation === 'pop');
  const applyTo = (ids: string[]) => {
    apply((seq) => applyTextLook(seq, ids, { animation: 'custom', motion: tidyMotion(motion), animationDuration: duration }));
    navigate('/');
  };

  return (
    <div className="text-style-page">
      <CraftList
        noun="動き"
        starts={MOTION_STARTS}
        saved={mine}
        editingId={editing.id}
        onStart={(key) => {
          const s = MOTION_STARTS.find((m) => m.key === key)!;
          setEditing({ id: null, name: '', motion: { ...s.motion }, duration: s.duration });
          setNote(null);
        }}
        onOpen={(id) => {
          const t = mine.find((m) => m.id === id);
          if (t?.kind === 'motion') setEditing({ id, name: t.name, motion: { ...t.motion }, duration: t.duration });
          setNote(null);
        }}
      />

      <section className="text-style-preview">
        <canvas ref={canvasRef} width={PREVIEW_W} height={PREVIEW_H} aria-label="動きの見本" className={keys && editable ? 'grabbable' : undefined} onPointerDown={grab} />
        <div className="text-style-preview-controls">
          <textarea value={sample} rows={2} onChange={(e) => setSample(e.target.value)} aria-label="見本の文字" />
          <Segmented
            value={slow ? 'slow' : 'normal'}
            options={[
              { value: 'normal', label: 'ふつうの速さ' },
              { value: 'slow', label: 'ゆっくり（4 分の 1）' },
            ]}
            onChange={(v) => setSlow(v === 'slow')}
          />
        </div>
      </section>

      <Panel title={editing.id ? '動きを直す' : '新しい動き'}>
        <NameField value={editing.name} placeholder={`動き ${mine.length + 1}`} onChange={(name) => setEditing((e) => ({ ...e, name }))} />
        <div className="two-col">
        <Field label="長さ" hint="秒">
          <Slider value={duration} min={0.1} max={1.5} step={0.02} onChange={(v) => setEditing((e) => ({ ...e, duration: v }))} format={(v) => v.toFixed(2)} />
        </Field>
        <Field label="1 文字ずつ" hint="遅れ">
          <Slider value={motion.each} min={0} max={0.15} step={0.005} onChange={(each) => set({ each })} format={(v) => (v === 0 ? 'まとめて' : `${v.toFixed(2)}`)} />
        </Field>
        </div>
        <Segmented
          value={keys ? 'keys' : 'sliders'}
          options={[
            { value: 'sliders', label: 'つまみで決める' },
            { value: 'keys', label: 'キーフレームで決める' },
          ]}
          onChange={(v) => {
            if (v === 'sliders') set({ keys: undefined });
            else if (!keys) {
              // いまの動きを、そのままキーにして始める。
              set({ keys: motionKeys(motion) });
              loop.seek(0);
            }
          }}
        />
        {keys ? (
          <>
            <KeyStrip
              length={1}
              times={keyTimes(keys, GAP)}
              time={at}
              gap={GAP}
              format={(t) => `${(t * duration).toFixed(2)}s`}
              ease={easeOf(withEnd(keys), at, GAP)}
              end
              playing={loop.playing}
              onPlay={() => loop.play(!loop.playing)}
              onSeek={(t) => loop.seek(t * duration)}
              onToggle={() => editable && setKeys((p) => toggleAll(p, at, GAP))}
              onMove={(from, to) => setKeys((p) => moveKeys(p, from, to, GAP))}
              onEase={(ease) => setKeys((p) => setEase(p, at, ease, GAP))}
            />
            <PoseRows
              value={valueOf}
              keyed={(prop) => (!keys[prop] ? 'none' : keyAt(keys[prop], at, GAP) ? 'here' : 'some')}
              position={PX}
              locked={!free && !keys.ratio}
              disabled={!editable}
              onChange={setPose}
              onReset={(prop) => setPose(prop, restOf(prop))}
              onKey={(prop) => setKeys((p) => toggleKey(p, prop, at, GAP))}
              onLock={(locked) => {
                setFree(!locked);
                if (locked) setKeys((p) => lockRatio(p, true));
              }}
            />
          </>
        ) : (
          <>
            <h3 className="craft-sub">弾み方</h3>
            <div className="two-col">
        <Field label="ふくらみ" hint="行き過ぎ">
          <Slider value={motion.over} min={0} max={0.6} step={0.01} onChange={(over) => set({ over })} format={(v) => `${Math.round(v * 100)}%`} />
        </Field>
        <Field label="ぷるぷる" hint="揺り戻し">
          <Slider value={motion.swings} min={0} max={4} step={1} onChange={(swings) => set({ swings })} format={(v) => `${v} 回`} />
        </Field>
            </div>

            <h3 className="craft-sub">はじめの姿</h3>
            <div className="two-col">
        <Field label="大きさ">
          <Slider value={motion.scale} min={0} max={3} step={0.05} onChange={(scale) => set({ scale })} format={(v) => `${Math.round(v * 100)}%`} />
        </Field>
        <Field label="横の位置" hint="左 ↔ 右">
          <Slider value={motion.x} min={-600} max={600} step={10} onChange={(x) => set({ x })} format={(v) => `${v}`} />
        </Field>
        <Field label="縦の位置" hint="上 ↔ 下">
          <Slider value={motion.y} min={-600} max={600} step={10} onChange={(y) => set({ y })} format={(v) => `${v}`} />
        </Field>
        <Field label="傾き">
          <Slider value={motion.rotate} min={-360} max={360} step={5} onChange={(rotate) => set({ rotate })} format={(v) => `${v}°`} />
        </Field>
            </div>
        <Toggle label="透けた所から出す" checked={motion.fade} onChange={(fade) => set({ fade })} />
          </>
        )}

        <ButtonField label="消えるとき">
          <Segmented<MotionOut>
            value={motion.out}
            options={[
              { value: 'fade', label: 'すっと消える' },
              { value: 'reverse', label: '逆の動き' },
              { value: 'cut', label: 'パッと消える' },
            ]}
            onChange={(out) => set({ out })}
          />
        </ButtonField>

        <CraftActions
          saved={!!editing.id}
          note={note}
          onSave={save}
          onRemove={() => {
            if (editing.id) removeTemplate(editing.id);
            setEditing((e) => ({ ...e, id: null, name: '' }));
            setNote(null);
          }}
        >
          {picked.length > 0 && (
            <button type="button" className="wide" onClick={() => applyTo(picked.map((c) => c.id))}>
              選んでいるテロップ（{picked.length}）に付ける
            </button>
          )}
          {pops.length > 0 && (
            <button type="button" className="wide" onClick={() => applyTo(pops.map((c) => c.id))}>
              「ポップ」のテロップ全部（{pops.length}）をこれに変える
            </button>
          )}
        </CraftActions>
      </Panel>
    </div>
  );
}
