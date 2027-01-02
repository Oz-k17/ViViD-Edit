/**
 * 素材加工の「映像エフェクト」。色と動きのエフェクトを組み合わせて、名前を付けて取っておく（model/effectSet.ts）。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { EffectItem } from '../../components/editor/EffectItem';
import { useMediaAssets } from '../../components/editor/MediaPanel';
import { Icon } from '../../components/Icon';
import { ButtonField, Field, Panel, Segmented } from '../../components/ui';
import { renderFrame, type RenderSources } from '../../engine/renderer';
import { EFFECT_STARTS, applyEffectSet, partsOf, takesEffects, type EffectPart } from '../../model/effectSet';
import { baseClip, createSequence, uid } from '../../model/factory';
import { EFFECT_META, MOTION_EFFECTS, type Effect, type EffectType, type Sequence } from '../../model/types';
import { useNavigate } from '../../router';
import { useApp } from '../../store/app';
import { craftSeed } from '../../store/craft';
import { useEditor } from '../../store/editor';
import { PREVIEW_H, PREVIEW_W, drawBackdrop } from './StyleEditor';
import { CraftActions, CraftList, NameField } from './parts';
import { useDraft } from './useDraft';
import { useLoop } from './useLoop';

/** 見本の 1 回ぶんの長さ（秒）。あとから変えられる。 */
const LENGTHS = [2, 3, 5, 10];
/** キーが同じ所にあるとみなす幅（1 コマの半分）。 */
const GAP = 1 / 60;

interface Editing {
  id: string | null;
  name: string;
  effects: Effect[];
}

/** 中に打ってあるキーが、全部見える長さ。 */
const lengthFor = (effects: EffectPart[]) => {
  const last = Math.max(0, ...effects.flatMap((e) => e.keys?.map((k) => k.t) ?? []));
  return LENGTHS.find((n) => n >= last - GAP && n >= 3) ?? Math.ceil(last);
};

const withIds = (parts: EffectPart[]): Effect[] => parts.map((p) => ({ ...structuredClone(p), id: uid('fx') }));
const TYPES = Object.keys(EFFECT_META) as EffectType[];

/** 見本に使う絵。動画なら音なしで流す。 */
function useSampleSource(asset: { url: string; kind: string } | undefined) {
  const ref = useRef<{ image: CanvasImageSource | null; width: number; height: number }>({ image: null, width: PREVIEW_W, height: PREVIEW_H });
  const pattern = useMemo(() => {
    const c = document.createElement('canvas');
    c.width = PREVIEW_W;
    c.height = PREVIEW_H;
    drawBackdrop(c.getContext('2d')!, 'busy');
    return c;
  }, []);
  useEffect(() => {
    ref.current = { image: pattern, width: PREVIEW_W, height: PREVIEW_H };
    if (!asset) return;
    if (asset.kind === 'image') {
      const img = new Image();
      img.onload = () => (ref.current = { image: img, width: img.naturalWidth, height: img.naturalHeight });
      img.src = asset.url;
      return () => {
        img.onload = null;
      };
    }
    const video = document.createElement('video');
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.src = asset.url;
    video.onloadeddata = () => {
      ref.current = { image: video, width: video.videoWidth, height: video.videoHeight };
      void video.play().catch(() => undefined);
    };
    return () => {
      ref.current = { image: pattern, width: PREVIEW_W, height: PREVIEW_H };
      video.onloadeddata = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [asset, pattern]);
  return ref;
}

export function EffectEditor() {
  const { templates, addTemplate, replaceTemplate, removeTemplate } = useApp();
  const { sequence, selection, apply } = useEditor();
  const navigate = useNavigate();
  const mine = templates.filter((t) => t.kind === 'effect');
  const [editing, setEditing] = useDraft<Editing>(
    'effect',
    () => ({ id: null, name: '', effects: withIds(craftSeed().effects ?? EFFECT_STARTS[0].effects) }),
    !!craftSeed().effects,
  );
  const [note, setNote] = useState<string | null>(null);
  const [before, setBefore] = useState(false);
  const { effects } = editing;
  const setEffects = (fn: (effects: Effect[]) => Effect[]) => setEditing((e) => ({ ...e, effects: fn(e.effects) }));
  const [length, setLength] = useState(() => lengthFor(effects));
  const loop = useLoop(length);

  const picked = sequence.clips.filter((c) => selection.includes(c.id) && takesEffects(c));
  const assets = useMediaAssets().filter((a) => a.kind === 'video' || a.kind === 'image');
  const [assetId, setAssetId] = useState(() => picked.find((c) => c.mediaId)?.mediaId ?? '');
  const asset = assets.find((a) => a.id === assetId) ?? assets[0];
  const source = useSampleSource(asset);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    const base = createSequence();
    const track = base.tracks.find((t) => t.kind === 'video')!;
    const clip = { ...baseClip('image', track.id), mediaId: 'sample', start: 0, duration: length, effects: before ? [] : effects };
    const preview: Sequence = { ...base, width: PREVIEW_W, height: PREVIEW_H, clips: [clip] };
    const sources: RenderSources = { frameFor: () => source.current.image, sizeFor: () => source.current, emojiFor: () => null };
    let raf = 0;
    const draw = () => {
      renderFrame(ctx, preview, Math.min(loop.now(), length - 1e-3), sources, { guides: false });
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [effects, before, source, length, loop.now]);

  const parts = (): EffectPart[] => partsOf(effects);
  const save = (asNew: boolean) => {
    const name = editing.name.trim() || `エフェクト ${mine.length + 1}`;
    const body = { kind: 'effect' as const, name, effects: parts() };
    if (editing.id && !asNew) replaceTemplate(editing.id, body);
    const id = editing.id && !asNew ? editing.id : addTemplate(body).id;
    setEditing((e) => ({ ...e, id, name }));
    setNote(`「${name}」を保存しました。編集画面の「エフェクト」タブに並びます。`);
  };

  return (
    <div className="text-style-page">
      <CraftList
        noun="エフェクト"
        starts={[...EFFECT_STARTS, { key: 'empty', label: '何もない所から' }]}
        saved={mine}
        editingId={editing.id}
        onStart={(key) => {
          setEditing({ id: null, name: '', effects: withIds(EFFECT_STARTS.find((s) => s.key === key)?.effects ?? []) });
          setNote(null);
        }}
        onOpen={(id) => {
          const t = mine.find((m) => m.id === id);
          if (t?.kind === 'effect') {
            setEditing({ id, name: t.name, effects: withIds(t.effects) });
            setLength(lengthFor(t.effects));
          }
          setNote(null);
        }}
      />

      <section className="text-style-preview">
        <canvas ref={canvasRef} width={PREVIEW_W} height={PREVIEW_H} aria-label="エフェクトの見本" />
        <div className="text-style-preview-controls">
          <Segmented
            value={before ? 'before' : 'after'}
            options={[
              { value: 'after', label: 'かけた後' },
              { value: 'before', label: '元の絵' },
            ]}
            onChange={(v) => setBefore(v === 'before')}
          />
          <ButtonField label="見本の長さ">
            <div className="chip-row">
              {[...new Set([...LENGTHS, length])].sort((a, b) => a - b).map((n) => (
                <button key={n} type="button" className={n === length ? 'chip active' : 'chip'} onClick={() => setLength(n)}>
                  {n} 秒
                </button>
              ))}
            </div>
          </ButtonField>
          {assets.length > 0 && (
            <Field label="見本に使う素材">
              <select value={asset?.id ?? ''} onChange={(e) => setAssetId(e.target.value)}>
                {assets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
      </section>

      <Panel title={editing.id ? 'エフェクトを直す' : '新しいエフェクト'}>
        <NameField value={editing.name} placeholder={`エフェクト ${mine.length + 1}`} onChange={(name) => setEditing((e) => ({ ...e, name }))} />
        <ul className="effect-list">
          {effects.map((effect) => (
            <EffectItem
              key={effect.id}
              effect={effect}
              duration={length}
              time={loop.time}
              gap={GAP}
              moment={loop.hold}
              playing={loop.playing}
              onPlay={() => loop.play(!loop.playing)}
              onSeek={loop.seek}
              onChange={(patch) => setEffects((list) => list.map((e) => (e.id === effect.id ? { ...e, ...patch(e) } : e)))}
              onRemove={() => setEffects((list) => list.filter((e) => e.id !== effect.id))}
            />
          ))}
        </ul>
        {[
          { label: '動きを足す', types: TYPES.filter((t) => MOTION_EFFECTS.includes(t)) },
          { label: '色・ぼかしを足す', types: TYPES.filter((t) => !MOTION_EFFECTS.includes(t)) },
        ].map((g) => (
          <div key={g.label}>
            <h3 className="craft-sub">{g.label}</h3>
            <div className="chip-row wrap">
              {g.types.map((type) => (
                <button
                  key={type}
                  type="button"
                  className="chip"
                  // 付けるときに同じ種類は置き換わるので、1 つずつ。
                  disabled={effects.some((e) => e.type === type)}
                  onClick={() => setEffects((list) => [...list, { id: uid('fx'), type, intensity: EFFECT_META[type].def }])}
                >
                  <Icon name="plus" size={15} />
                  {EFFECT_META[type].label}
                </button>
              ))}
            </div>
          </div>
        ))}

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
          {picked.length > 0 && effects.length > 0 && (
            <button
              type="button"
              className="wide"
              onClick={() => {
                apply((seq) => applyEffectSet(seq, picked.map((c) => c.id), parts()));
                navigate('/');
              }}
            >
              選んでいる映像（{picked.length}）に付ける
            </button>
          )}
        </CraftActions>
      </Panel>
    </div>
  );
}
