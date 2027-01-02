/**
 * 素材加工の「テロップの動き」。はじめの姿と弾み方を、動く見本を見ながら決める（model/textMotion.ts）。
 */

import { useEffect, useRef, useState } from 'react';
import { ButtonField, Field, Panel, Segmented, Slider, Toggle } from '../../components/ui';
import { player } from '../../engine/player';
import { renderFrame } from '../../engine/renderer';
import { DEFAULT_TEXT, createSequence, textClip } from '../../model/factory';
import { applyTextLook } from '../../model/textBulk';
import { MOTION_STARTS, glyphCount, motionTimes, tidyMotion, type MotionOut, type TextMotion } from '../../model/textMotion';
import type { Sequence, TextProps } from '../../model/types';
import { useNavigate } from '../../router';
import { useApp } from '../../store/app';
import { craftSeed } from '../../store/craft';
import { useEditor } from '../../store/editor';
import { PREVIEW_H, PREVIEW_W, drawBackdrop } from './StyleEditor';
import { CraftActions, CraftList, NameField } from './parts';
import { useDraft } from './useDraft';

interface Editing {
  id: string | null;
  name: string;
  motion: TextMotion;
  duration: number;
}

const START = MOTION_STARTS[1];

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

  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const base = createSequence();
    const track = base.tracks.find((t) => t.kind === 'text')!;
    // 出きってから少し見せて、消えるところまでを繰り返す。
    const enter = motionTimes(motion, duration, 60, glyphCount(sample)).enter;
    const length = enter + 1.3;
    const clip = {
      ...textClip(track.id, 0, length, { ...look, content: sample || 'あAa', animation: 'custom', motion, animationDuration: duration }),
      x: 0,
      y: 0,
    };
    const preview: Sequence = { ...base, width: PREVIEW_W, height: PREVIEW_H, background: 'rgba(0,0,0,0)', clips: [clip] };
    const sources = player.renderSources();
    const started = performance.now();
    let raf = 0;
    const draw = () => {
      const time = (((performance.now() - started) / 1000) * (slow ? 0.25 : 1)) % (length + 0.3);
      drawBackdrop(ctx, 'busy');
      renderFrame(ctx, preview, time, sources, { guides: false });
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [motion, duration, look, sample, slow]);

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
        <canvas ref={canvasRef} width={PREVIEW_W} height={PREVIEW_H} aria-label="動きの見本" />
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
        <h3 className="craft-sub">弾み方</h3>
        <div className="two-col">
        <Field label="長さ" hint="秒">
          <Slider value={duration} min={0.1} max={1.5} step={0.02} onChange={(v) => setEditing((e) => ({ ...e, duration: v }))} format={(v) => v.toFixed(2)} />
        </Field>
        <Field label="ふくらみ" hint="行き過ぎ">
          <Slider value={motion.over} min={0} max={0.6} step={0.01} onChange={(over) => set({ over })} format={(v) => `${Math.round(v * 100)}%`} />
        </Field>
        <Field label="ぷるぷる" hint="揺り戻し">
          <Slider value={motion.swings} min={0} max={4} step={1} onChange={(swings) => set({ swings })} format={(v) => `${v} 回`} />
        </Field>
        <Field label="1 文字ずつ" hint="遅れ">
          <Slider value={motion.each} min={0} max={0.15} step={0.005} onChange={(each) => set({ each })} format={(v) => (v === 0 ? 'まとめて' : `${v.toFixed(2)}`)} />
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
