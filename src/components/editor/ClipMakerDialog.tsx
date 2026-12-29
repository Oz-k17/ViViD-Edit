import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { savedApiKey } from '../../engine/chatEditor';
import { askAdvice, checkSound, findScenes, hearLines, hearSpeakers, type SoundCheck } from '../../engine/clipMaker';
import { ScanCancelled } from '../../engine/highlightScan';
import { assetHasSound, formatTime, mediaRegistry, type MediaAsset } from '../../engine/media';
import { player } from '../../engine/player';
import { checkWhisper, type WhisperSupport } from '../../engine/transcribe';
import type { Candidate } from '../../model/candidates';
import { applyAdvice, type ClipAdvice } from '../../model/clipAdvice';
import { buildClip, keepForLines, titleIssues, type ClipLine } from '../../model/clipMaker';
import { applyDictionary } from '../../model/dictionary';
import { createProject } from '../../model/factory';
import type { KitBands } from '../../model/kit';
import { adoptSourceFps } from '../../model/ops';
import type { TextProps } from '../../model/types';
import { TEXT_PRESETS } from '../../presets';
import { navigate } from '../../router';
import { useApp } from '../../store/app';
import { useEditor } from '../../store/editor';
import { toast } from '../Toast';
import { Field, Segmented, Toggle } from '../ui';
import { BandPicker, bandsFrom, initialBands } from './BandPicker';
import { importFiles, useMediaAssets } from './MediaPanel';

const MEMBERS = TEXT_PRESETS.filter((p) => p.group === 'member');
const memberName = (key: string) => MEMBERS.find((m) => m.key === key)?.label ?? key;
const styleOf = (key: string) => TEXT_PRESETS.find((p) => p.key === key)!.text;
const OUTRO = 'Twitchでのんびり活動中!!\nぜひ遊びに来てね!';
/** これより長い録画は、先に使う場面を選ぶ（秒）。 */
const WHOLE_LIMIT = 240;

const without = (text: TextProps): Omit<TextProps, 'content'> => {
  const { content: _content, ...rest } = text;
  return rest;
};

/** コメントの札（白い札・紫の枠・薄紫の帯）。 */
const CARD: Omit<TextProps, 'content'> = (() => {
  const base = without(styleOf('card'));
  return {
    ...base,
    fontSize: 92,
    maxWidth: 0.8,
    frame: { ...base.frame!, heading: '視聴者からのコメント', borderColor: '#9146ff', headingColor: '#5b21b6', headingBackground: '#efe5ff' },
  };
})();

/** 「1:23」「1:02:03」「83」→ 秒。 */
function parseTime(text: string): number | null {
  const parts = text.trim().split(':').map(Number);
  if (parts.length === 0 || parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return parts.reduce((sum, n) => sum * 60 + n, 0);
}

/**
 * 切り抜きを自動編集（model/clipMaker.ts の型どおりに組む）。
 * 1. 動画と場面を選ぶ → 2. 言葉・人・見出し・切り取る位置を確かめる → 組む。
 * できたものは新しい作品として開くので、いまの作品はプロジェクトに残る。
 */
export function ClipMakerDialog({ onClose }: { onClose: () => void }) {
  const { replaceProject } = useEditor();
  const { settings, updateSettings, dictionary } = useApp();
  const assets = useMediaAssets().filter((a) => a.kind === 'video');
  const saved = settings.clipMaker;

  const [step, setStep] = useState<'pick' | 'check'>('pick');
  const [assetId, setAssetId] = useState<string | null>(null);
  const [mine, setMine] = useState(false);
  const [length, setLength] = useState('45');
  const [scenes, setScenes] = useState<Candidate[] | null>(null);
  const [from, setFrom] = useState('0:00');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [support, setSupport] = useState<WhisperSupport | null>(null);
  const [sound, setSound] = useState<SoundCheck>({ keep: null, volume: 1 });
  const [tempo, setTempo] = useState(true);
  const [lines, setLines] = useState<ClipLine[]>([]);
  const [members, setMembers] = useState<string[]>(saved?.members ?? []);
  const [title, setTitle] = useState('');
  const [comment, setComment] = useState('');
  const [outro, setOutro] = useState(saved?.outro ?? OUTRO);
  const [bands, setBands] = useState<KitBands | null>(null);
  const [advice, setAdvice] = useState<ClipAdvice | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const cancelled = useRef(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const playUntil = useRef(Infinity);
  const asset: MediaAsset | null = assets.find((a) => a.id === assetId) ?? null;
  const media = asset ? { width: asset.width || 1920, height: asset.height || 1080 } : null;
  const range = { start: parseTime(from) ?? NaN, end: parseTime(to) ?? NaN };
  const rangeOk = !!asset && range.end > range.start && range.start < asset.duration;
  const apiKey = savedApiKey();

  useEffect(() => {
    cancelled.current = false;
    void checkWhisper().then(setSupport);
    return () => {
      cancelled.current = true;
    };
  }, []);

  const choose = (id: string) => {
    setAssetId(id);
    setScenes(null);
    setError(null);
    const found = mediaRegistry.get(id);
    if (!found) return;
    setFrom('0:00');
    setTo(found.duration <= WHOLE_LIMIT ? formatTime(Math.ceil(found.duration)) : '');
  };

  /** 時間のかかる仕事。途中で閉じたら、結果は捨てる。 */
  const work = async (label: string, job: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await job();
    } catch (e) {
      if (!(e instanceof ScanCancelled) && !cancelled.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!cancelled.current) setBusy(null);
    }
  };

  const importOne = (file: File) =>
    work('読み込んでいます…', async () => {
      const before = new Set(mediaRegistry.all().map((a) => a.id));
      const errors = await importFiles([file]);
      const added = mediaRegistry.all().find((a) => !before.has(a.id) && a.kind === 'video');
      if (added) choose(added.id);
      else throw new Error(errors.join(' / ') || '動画として読めませんでした');
    });

  const search = () =>
    work('見どころを探しています…', async () => {
      const found = await findScenes(asset!, Number(length), (r) => setBusy(`見どころを探しています… ${Math.round(r * 100)}%`), () => cancelled.current);
      setScenes(found);
      if (found.length === 0) setError('目立つ所が見つかりませんでした。始めと終わりを入れてください');
    });

  const pickScene = (scene: Candidate) => {
    setFrom(formatTime(scene.start));
    setTo(formatTime(scene.end));
    watch(scene.start, scene.end);
  };
  const watch = (start: number, end: number) => {
    const el = videoRef.current;
    if (!el) return;
    playUntil.current = end;
    el.currentTime = start;
    void el.play().catch(() => undefined);
  };

  const analyze = () =>
    work('音を調べています…', async () => {
      videoRef.current?.pause();
      const id = asset!.id;
      const r = { start: range.start, end: Math.min(range.end, asset!.duration) };
      setBands(initialBands(media!, saved?.bands));
      setAdvice(null);
      setNote(null);
      const heard = assetHasSound(id) ? await checkSound(id, r, true, (p) => setBusy(`音を調べています… ${Math.round(p * 100)}%`), () => cancelled.current) : { keep: null, volume: 1 };
      if (cancelled.current) return;
      setSound(heard);
      let rows: ClipLine[] = [];
      if (support?.installed && assetHasSound(id)) {
        const listen = (device: 'webgpu' | 'wasm') => hearLines(id, r, support, { device, fix: (t) => applyDictionary(t, dictionary).text, onNote: setBusy });
        try {
          rows = await listen(support.webgpu ? 'webgpu' : 'wasm');
        } catch (e) {
          // GPU があるように見えて使えない端末がある。CPU でやり直す。
          if (!support.webgpu || cancelled.current) throw e;
          rows = await listen('wasm');
        }
        if (cancelled.current) return;
        if (rows.length === 0) setNote('言葉が見つかりませんでした。字幕なしで組みます。');
      } else if (assetHasSound(id)) {
        setNote('この開き方では文字起こしを使えないので、字幕なしで組みます（Windows のソフト版か NAS で使えます）。');
      }
      setLines(members.length === 1 ? rows.map((l) => ({ ...l, speaker: members[0] })) : rows);
      setStep('check');
    });

  // ---- 確かめる
  const patch = (id: string, change: Partial<ClipLine>) => setLines((list) => list.map((l) => (l.id === id ? { ...l, ...change } : l)));
  const toggleMember = (key: string) => {
    const next = members.includes(key) ? members.filter((m) => m !== key) : [...members, key];
    setMembers(next);
    // 1 人だけなら、全部その人。外した人の印は消す。
    setLines((list) => list.map((l) => (next.length === 1 ? { ...l, speaker: next[0], guess: null } : l.speaker && !next.includes(l.speaker) ? { ...l, speaker: null } : next.length > 1 && members.length === 1 ? { ...l, speaker: null } : l)));
  };
  const marked = new Set(lines.map((l) => l.speaker).filter(Boolean));
  const canSort = members.length > 1 && members.every((m) => marked.has(m)) && lines.some((l) => !l.speaker);
  const sortVoices = () =>
    work('声を聞き分けています…', async () => {
      const result = await hearSpeakers(asset!.id, lines);
      if (cancelled.current) return;
      setLines(result.lines);
      setNote(
        result.sorted + result.unsure === 0
          ? `声を取り出せませんでした${result.missing.length ? `（${result.missing.map(memberName).join('・')}）` : ''}。もっと長く話している行を選んでみてください。`
          : `${result.sorted} 行を分けました。${result.unsure ? `${result.unsure} 行は言い切れないので、色を付けていません。` : ''}`,
      );
    });
  const think = () =>
    work('場面と見出しを考えてもらっています…', async () => {
      const result = await askAdvice(apiKey, lines, memberName);
      if (cancelled.current) return;
      setAdvice(result);
      setLines((list) => applyAdvice(list, result));
      const best = result.titles[result.best];
      if (best && !title.trim()) setTitle(`${best.line1}\n${best.line2}`);
    });

  const keep = useMemo(
    () => (step === 'check' && rangeOk ? keepForLines({ start: range.start, end: Math.min(range.end, asset!.duration) }, tempo ? sound.keep : null, lines) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [step, from, to, tempo, sound, lines, assetId],
  );
  const seconds = keep.reduce((sum, r) => sum + r.end - r.start, 0);
  const issues = titleIssues(title, lines);
  const unknown = members.length > 1 ? lines.filter((l) => l.use && !l.speaker).length : 0;

  const build = () =>
    work('組んでいます…', async () => {
      const name = title.trim().replace(/\n/g, ' ') || asset!.name.replace(/\.[^.]+$/, '');
      const project = createProject(name);
      const made = buildClip(
        adoptSourceFps(project.sequence, 30),
        { media: { id: asset!.id, ...media!, hasAudio: assetHasSound(asset!.id) }, keep, lines, title, comment, outro, bands: bands!, volume: sound.volume },
        {
          title: without(styleOf('title')),
          card: CARD,
          members: Object.fromEntries(members.map((m) => [m, without(styleOf(m))])),
          plain: without(styleOf('member-rumi')),
        },
      );
      updateSettings({ clipMaker: { bands: { middle: bands!.middle, bottom: bands!.bottom }, members, outro } });
      if (!(await replaceProject({ ...project, sequence: made.sequence }))) throw new Error('いまの作品を控えられないので、組みませんでした');
      player.seek(0);
      onClose();
      navigate('/');
      toast([`${formatTime(made.seconds)} の切り抜きを組みました`, made.unknown ? `誰の声か分からない ${made.unknown} 行に、赤い印を付けました` : '', ...made.notes].filter(Boolean).join('。'));
    });

  const close = () => {
    cancelled.current = true;
    onClose();
  };

  // 開いた所の見た目（はじめの案内の番号など）を引き継がないよう、いちばん外に出す。
  return createPortal(
    <div className="modal-backdrop">
      <div className="modal clip-maker" role="dialog" aria-label="切り抜きを自動編集">
        <h2>切り抜きを自動編集</h2>
        {step === 'pick' ? (
          <>
            <Field label="録画">
              <div className="clip-source">
                <select value={assetId ?? ''} disabled={!!busy} onChange={(e) => choose(e.target.value)}>
                  <option value="" disabled>
                    選んでください
                  </option>
                  {assets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}（{formatTime(a.duration)}）
                    </option>
                  ))}
                </select>
                <button type="button" disabled={!!busy} onClick={() => fileRef.current?.click()}>
                  ファイルから
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="video/*"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void importOne(file);
                  }}
                />
              </div>
            </Field>
            {asset && (
              <>
                <video ref={videoRef} className="clip-preview" src={asset.url} controls playsInline onTimeUpdate={(e) => e.currentTarget.currentTime >= playUntil.current && (e.currentTarget.pause(), (playUntil.current = Infinity))} />
                {asset.duration > WHOLE_LIMIT && assetHasSound(asset.id) && (
                  <div className="clip-search">
                    <Segmented value={length} options={['30', '45', '60', '90'].map((v) => ({ value: v, label: `${v} 秒` }))} onChange={setLength} />
                    <button type="button" disabled={!!busy} onClick={() => void search()}>
                      見どころを探す
                    </button>
                  </div>
                )}
                {scenes && scenes.length > 0 && (
                  <ul className="clip-scenes">
                    {scenes.map((s) => (
                      <li key={s.start}>
                        <button type="button" className={from === formatTime(s.start) ? 'active' : ''} onClick={() => pickScene(s)}>
                          <strong>
                            {formatTime(s.start)} 〜 {formatTime(s.end)}
                          </strong>
                          <span className="muted small">{s.reason}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="two-col">
                  <Field label="始め">
                    <input type="text" inputMode="numeric" value={from} placeholder="1:23" onChange={(e) => setFrom(e.target.value)} />
                  </Field>
                  <Field label="終わり">
                    <input type="text" inputMode="numeric" value={to} placeholder="2:10" onChange={(e) => setTo(e.target.value)} />
                  </Field>
                </div>
                <label className="clip-consent">
                  <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
                  <span>自分の配信の録画です。映っているほかの人（V 体も）には、使ってよいと言ってもらっています</span>
                </label>
              </>
            )}
            {error && <p className="error-note">{error}</p>}
            <button type="button" className="wide primary" disabled={!!busy || !rangeOk || !mine || !support} onClick={() => void analyze()}>
              {busy ?? '次へ'}
            </button>
          </>
        ) : (
          <>
            <section className="clip-card">
              <h3>切り取る所</h3>
              {bands && asset && media && (
                <BandPicker url={asset.url} time={Math.min(asset.duration - 0.1, range.start + 1)} media={media} value={bands} onChange={(b) => setBands(bandsFrom(media, b.middle, b.bottom))} />
              )}
            </section>

            {lines.length > 0 && (
              <section className="clip-card">
                <h3>セリフ</h3>
                <Field label="出ている人">
                  <div className="chip-row wrap">
                    {MEMBERS.map((m) => (
                      <button key={m.key} type="button" className={members.includes(m.key) ? 'chip active' : 'chip'} onClick={() => toggleMember(m.key)}>
                        <i className="member-dot" style={{ background: m.text.color }} />
                        {m.label}
                      </button>
                    ))}
                  </div>
                </Field>
                {members.length > 1 && (
                  <button
                    type="button"
                    className="wide"
                    disabled={!!busy || !canSort}
                    title="1 人につき 1 行、誰のセリフかを選ぶと使えます。なるべく長く話している行を選んでください"
                    onClick={() => void sortVoices()}
                  >
                    {canSort || !lines.some((l) => !l.speaker) ? '残りを声で分ける' : '1 人 1 行ずつ選ぶと、残りを声で分けられます'}
                  </button>
                )}
                <ul className="clip-lines">
                  {lines.map((l) => (
                    <li key={l.id} className={l.use ? '' : 'off'}>
                      <input type="checkbox" checked={l.use} aria-label="この行を使う" title="外すと、映像ごと切ります" onChange={(e) => patch(l.id, { use: e.target.checked })} />
                      <button type="button" className="clip-time" title="ここを再生する" onClick={() => watch(l.start, l.end + 0.2)}>
                        {formatTime(l.start)}
                      </button>
                      <input type="text" value={l.text.replace(/\n/g, '／')} aria-label="セリフ" onChange={(e) => patch(l.id, { text: e.target.value.replace(/／/g, '\n') })} />
                      {members.length > 1 && (
                        <select value={l.speaker ?? ''} aria-label="話している人" className={l.speaker ? '' : 'unknown'} onChange={(e) => patch(l.id, { speaker: e.target.value || null, guess: null })}>
                          <option value="">{l.guess ? `${memberName(l.guess)}？` : '？'}</option>
                          {members.map((m) => (
                            <option key={m} value={m}>
                              {memberName(m)}
                            </option>
                          ))}
                        </select>
                      )}
                      <select value={l.punch ?? ''} aria-label="見せ方" title="強調: 大きく揺らす / 見せ場: 顔のアップの上に大きな文字" onChange={(e) => patch(l.id, { punch: (e.target.value || null) as ClipLine['punch'] })}>
                        <option value="">ふつう</option>
                        <option value="strong">強調</option>
                        <option value="scene">見せ場</option>
                      </select>
                    </li>
                  ))}
                </ul>
                <video ref={videoRef} className="clip-preview small" src={asset!.url} controls playsInline onTimeUpdate={(e) => e.currentTarget.currentTime >= playUntil.current && (e.currentTarget.pause(), (playUntil.current = Infinity))} />
              </section>
            )}

            <section className="clip-card">
              <h3>見出し</h3>
              {lines.length > 0 && apiKey && (
                <button type="button" className="wide" disabled={!!busy} title="起こした文字だけを Anthropic に送ります。映像と音は送りません" onClick={() => void think()}>
                  AI に場面と見出しを考えてもらう
                </button>
              )}
              {lines.length > 0 && !apiKey && <p className="muted small">タイムラインの「AI に頼む」で API キーを入れておくと、場面と見出しの案も出せます。</p>}
              {advice && advice.titles.length > 0 && (
                <ul className="clip-titles">
                  {advice.titles.map((t, i) => {
                    const text = `${t.line1}\n${t.line2}`;
                    return (
                      <li key={text}>
                        <button type="button" className={title === text ? 'active' : ''} onClick={() => setTitle(text)}>
                          <span className="muted small">
                            {t.type}
                            {i === advice.best ? '・おすすめ' : ''}
                          </span>
                          <strong>
                            {t.line1}
                            <br />
                            {t.line2}
                          </strong>
                          <span className="muted small">{t.reason}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <textarea rows={2} value={title} aria-label="見出し（2 行）" placeholder={'1 行目: 何の場面か\n2 行目: ツッコミ・ギャップ'} onChange={(e) => setTitle(e.target.value)} />
              {issues.length > 0 && <p className="clip-issue small">{issues.join('・')}</p>}
              <Field label="きっかけのコメント（あれば）">
                <input type="text" value={comment} placeholder="冒頭に白い札で出します" onChange={(e) => setComment(e.target.value)} />
              </Field>
              <Field label="締めの言葉">
                <textarea rows={2} value={outro} onChange={(e) => setOutro(e.target.value)} />
              </Field>
              <Toggle label="しゃべっていない間を詰める" checked={tempo} disabled={!sound.keep} onChange={setTempo} />
            </section>

            {note && <p className="muted small">{note}</p>}
            {unknown > 0 && <p className="muted small">誰の声か決まっていない {unknown} 行は、グレーの字幕にして印を付けます。</p>}
            {seconds > 180 && <p className="clip-issue small">3 分を超えています。YouTube ではショートになりません。</p>}
            {error && <p className="error-note">{error}</p>}
            <button type="button" className="wide primary" disabled={!!busy || keep.length === 0} onClick={() => void build()}>
              {busy ?? `組み立てる（${formatTime(seconds)}）`}
            </button>
            <button type="button" className="wide ghost" disabled={!!busy} onClick={() => setStep('pick')}>
              場面を選び直す
            </button>
          </>
        )}
        <button type="button" className="wide ghost" onClick={close}>
          やめる
        </button>
      </div>
    </div>,
    document.body,
  );
}
