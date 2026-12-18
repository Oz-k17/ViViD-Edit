import { useEffect, useRef, useState } from 'react';
import { analyzeLoudness } from '../../analysis/audio/loudness';
import { planJetCut } from '../../analysis/audio/silence';
import { formatTime, type MediaAsset } from '../../engine/media';
import { decodeAssetAudioRange } from '../../engine/offline-export';
import { player } from '../../engine/player';
import { draftVolume } from '../../model/audioFinish';
import { uid } from '../../model/factory';
import { buildDraft, isWeakCandidate } from '../../model/highlights';
import { PEAK_HANDOFF_KEY, matchesRecording, parsePeakList, type PeakItem, type PeakList } from '../../model/peakList';
import { tempoOptions, type TimeRange } from '../../model/tempo';
import { TEXT_PRESETS } from '../../presets';
import { useApp } from '../../store/app';
import { useEditor } from '../../store/editor';
import { Toggle } from '../ui';

/** おまかせ下書きを出す長さ（秒）。これより短い素材は、そのまま使えばよい。 */
export const DRAFT_MIN_SECONDS = 90;

/** ピーク探し（別のページ）から、この端末の置き場経由で届いている候補リスト。無ければ null。 */
function handedOffList(): PeakList | null {
  try {
    return parsePeakList(localStorage.getItem(PEAK_HANDOFF_KEY) ?? '');
  } catch {
    return null;
  }
}

/** 音量をそろえた結果を一言で。 */
export function levelSummary(v: ReturnType<typeof draftVolume>): string {
  const pct = `${Math.round(v.volume * 100)}%`;
  const lufs = (x: number | null) => (x === null ? '?' : (Math.round(x * 10) / 10).toFixed(1));
  if (v.limitedBy === 'unmeasurable') return '音が小さすぎて音量を測れなかったので、音量はそのままです。';
  const base = `音量を ${pct} にしました（${lufs(v.beforeLufs)} → ${lufs(v.afterLufs)} LUFS）。`;
  if (v.limitedBy === 'peak') return `${base}これ以上上げると音が割れるので、ここで止めました。書き出しの「音量（試験的）」で仕上げると、目標まで届きます。`;
  if (v.limitedBy === 'max') return `${base}音量の上限（200%）で止めました。書き出しの「音量（試験的）」で仕上げると、目標まで届きます。`;
  return base;
}

/**
 * おまかせ下書き。長い録画の見どころを、そのまま下書き（切り出し → 間を詰める → 3 分割）にする。
 *
 * 見どころを探すのは、別のページの **ピーク探し**（peak/）。ここはそこから届いた候補を受け取って、下書きに組むだけ。
 * 届く道は 2 つ: 同じ端末なら置き場（localStorage）経由ですぐ、ほかの端末からはファイル（*_peaks.json）。
 * 同じ録画かどうかは、名前と長さで見分ける（src/model/peakList.ts）。
 */
export function DraftFinder({ asset }: { asset: MediaAsset }) {
  const { sequence, apply, setSelection, nestPath } = useEditor();
  const { templates } = useApp();
  const [peakList, setPeakList] = useState<PeakList | null>(() => {
    const list = handedOffList();
    return list && matchesRecording(list, asset) ? list : null;
  });
  const [note, setNote] = useState<string | null>(null);
  const [tempo, setTempo] = useState(true);
  const [level, setLevel] = useState(asset.hasAudio !== false);
  const [threeBand, setThreeBand] = useState(asset.kind === 'video');
  const [confirming, setConfirming] = useState<number | null>(null);
  const [building, setBuilding] = useState(false);
  const [previewAt, setPreviewAt] = useState<PeakItem | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  const kits = templates.filter((t) => t.kind === 'kit');
  const kitTemplate = kits[kits.length - 1];
  const kit = kitTemplate?.kind === 'kit' ? kitTemplate.kit : null;
  const timelineEmpty = sequence.clips.length === 0;
  const items = peakList ? [...peakList.items].sort((a, b) => b.score - a.score) : [];
  const best = items[0]?.score ?? 0;

  // 別のタブでピーク探しから送られてきたら、開いたままでも受け取る。
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== PEAK_HANDOFF_KEY) return;
      const list = handedOffList();
      if (list && matchesRecording(list, asset)) setPeakList(list);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [asset]);

  const readPeakFile = async (file: File) => {
    const list = parsePeakList(await file.text());
    if (!list) {
      setNote('候補リストのファイルではありません（ピーク探しで保存した *_peaks.json を選んでください）。');
      return;
    }
    if (!matchesRecording(list, asset)) {
      setNote(`別の録画のリストです（「${list.recording.name}」のもの）。その録画を選んでから読んでください。`);
      return;
    }
    setNote(null);
    setPeakList(list);
  };

  const preview = (item: PeakItem) => {
    setPreviewAt(item);
    const el = videoRef.current;
    if (!el) return;
    el.currentTime = item.start;
    void el.play().catch(() => undefined);
  };

  const makeDraft = async (item: PeakItem) => {
    if (asset.kind !== 'video' && asset.kind !== 'audio') return;
    setBuilding(true);
    setConfirming(null);
    videoRef.current?.pause();
    try {
      // 間を詰める・音量をそろえるなら、候補の範囲の音だけを読む（長い録画を丸ごとは読まない）。
      let keep: TimeRange[] | null = null;
      let volume: number | null = null;
      let levelNote: string | null = null;
      const wantsLevel = level && asset.hasAudio !== false;
      if (tempo || wantsLevel) {
        const decoded = await decodeAssetAudioRange(asset.id, item.start, item.end).catch(() => null);
        if (decoded && tempo) {
          const plan = planJetCut(analyzeLoudness(decoded.buffer), { mode: 'level', ...tempoOptions(0.5) });
          keep = plan.keep.map((r) => ({ start: r.start + decoded.start, end: r.end + decoded.start }));
        }
        if (decoded && wantsLevel) {
          // 残す所だけを測る（詰めた間の無音で、大きさを低く見積もらないように）。
          const v = draftVolume(decoded.buffer, decoded.start, keep);
          volume = v.volume;
          levelNote = levelSummary(v);
        }
      }
      const nestId = uid('cl');
      const titleStyle = TEXT_PRESETS.find((preset) => preset.key === 'title')?.text ?? null;
      const kind = asset.kind;
      apply((seq) => buildDraft(seq, { ...asset, kind }, { start: item.start, end: item.end }, { keep, threeBand, kit, titleStyle, nestId, volume, peak: { time: item.peak, weak: isWeakCandidate(item.score, best), markerId: uid('mk') } }));
      setSelection([nestId]);
      player.seek(0);
      setNote(levelNote);
    } finally {
      setBuilding(false);
    }
  };

  return (
    <section className="draft-finder">
      <span className="field-label">おまかせ下書き</span>
      <p className="muted small">
        長い録画の見どころを、そのまま下書き（切り出し・間を詰める・3 分割）にします。見どころは、別のページの <strong>ピーク探し</strong> で探して送ります。
      </p>
      <div className="draft-peak-link">
        <a href="./peak/index.html" target="_blank" rel="noopener">
          ピーク探しを開く（別のページ）
        </a>
        <label className="chip file-chip">
          候補リストを読む
          <input
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void readPeakFile(file);
              e.target.value = '';
            }}
          />
        </label>
      </div>
      {note && <p className="muted small">{note}</p>}
      {!peakList && (
        <p className="muted small">
          ピーク探しで同じ録画（{asset.name}）を調べて「ViViD Edit へ送る」を押すと、ここに候補が並びます。
          別の端末で調べたときは、保存された <code>*_peaks.json</code> を「候補リストを読む」で読んでください。
        </p>
      )}
      {peakList && items.length === 0 && <p className="muted small">届いたリストに候補がありません。</p>}
      {peakList && items.length > 0 && (
        <>
          <p className="draft-received">
            ピーク探しから届いた候補 {items.length} 件。
            <button type="button" className="link-button" onClick={() => setPeakList(null)}>
              使わない
            </button>
          </p>
          <Toggle label="間を詰める（ふつう）" checked={tempo} onChange={setTempo} />
          {asset.hasAudio !== false && <Toggle label="音量をそろえる" checked={level} onChange={setLevel} />}
          {asset.kind === 'video' && (
            <Toggle label={kit ? `3 分割に組む（自分の型「${kitTemplate?.name}」）` : '3 分割に組む'} checked={threeBand} onChange={setThreeBand} />
          )}
          {asset.kind === 'video' && (
            <video
              ref={videoRef}
              className="draft-preview"
              src={asset.url}
              playsInline
              controls
              hidden={!previewAt}
              onTimeUpdate={(e) => {
                if (previewAt && e.currentTarget.currentTime >= previewAt.end) e.currentTarget.pause();
              }}
            />
          )}
          <ol className="draft-list">
            {items.map((item, i) => (
              <li key={`${item.start}-${item.end}`} className={previewAt === item ? 'active' : ''}>
                <div className="draft-head">
                  <span className="draft-time">
                    {formatTime(item.start)} 〜 {formatTime(item.end)}
                  </span>
                  {isWeakCandidate(item.score, best) && (
                    <span className="draft-weak" title="ほかの候補より盛り上がりの信号が弱い候補です。下書きにしたら、山の印の所を見て確かめてください。">
                      弱め
                    </span>
                  )}
                </div>
                {item.reason && (
                  <div className="draft-reason">
                    <span className="draft-why">理由: {item.reason}</span>
                  </div>
                )}
                {confirming === i ? (
                  <div className="draft-actions">
                    <span className="muted small">いまのタイムラインを、この下書きに置き換えます（「戻す」で戻せます）。</span>
                    <button type="button" className="primary" disabled={building} onClick={() => void makeDraft(item)}>
                      置き換える
                    </button>
                    <button type="button" className="ghost" onClick={() => setConfirming(null)}>
                      やめる
                    </button>
                  </div>
                ) : (
                  <div className="draft-actions">
                    {asset.kind === 'video' && (
                      <button type="button" className="ghost" onClick={() => preview(item)}>
                        見る
                      </button>
                    )}
                    <button
                      type="button"
                      className="primary"
                      disabled={building || nestPath.length > 0}
                      onClick={() => (timelineEmpty ? void makeDraft(item) : setConfirming(i))}
                    >
                      {building ? '組んでいます…' : '下書きにする'}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ol>
          {nestPath.length > 0 && <p className="muted small">まとめたクリップの中では作れません。タイムラインの「外へ戻る」で戻ってください。</p>}
          <p className="muted small">見出しは「見出しを入れる」のまま入ります。書き出しの確かめリストで知らせるので、書き換えてください。</p>
        </>
      )}
    </section>
  );
}
