/**
 * ピーク探し — 配信の録画の「撮れ高探し」から切り抜きリスト作りまで。PeakHub と同じ仕組み・同じ流れ。
 *
 *   録画とチャット・字幕を読む → 分析（4 指標のグラフとハイライトランキング） → 再生して確認
 *   → 開始・終了を記録して切り抜きリストへ → ViViD Edit へ送る
 *
 * PeakHub は区間をダウンロードして保存するが、ここでは区間の「時刻のリスト」を ViViD Edit へ渡す
 *（ViViD Edit 側で同じ録画を選ぶと、その区間が下書きになる）。つながりは src/model/peakList.ts だけ。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { PEAK_HANDOFF_KEY, makePeakList, peakListFilename } from '../../src/model/peakList';
import { parseTranscript, type Cue } from '../../src/model/transcript';
import { metricCurves, parseChat, rankPeaks, riseStart, scoreCurve, type ChatMessage, type Peak } from './model';
import { ChatPane, Graph, Settings, clock } from './parts';
import { durationOf } from './scan';
import { usePeakSettings } from './store';

/** 切り抜きリストの 1 件。 */
interface ClipEntry {
  id: number;
  title: string;
  start: number;
  end: number;
  /** ランキングから作ったときの理由。 */
  reason: string;
}

const CLIPS_KEY = 'vivid.peakClips';

function download(text: string, filename: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

interface Recording {
  file: File;
  url: string;
  duration: number;
}

/** 時・分・秒の入力。ホイールと ↑↓ で 1 秒ずつ動かせる（PeakHub と同じ）。 */
function TimeInput({ value, max, onChange, label }: { value: number; max: number; onChange: (v: number) => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const latest = useRef({ value, max, onChange });
  latest.current = { value, max, onChange };
  const set = (v: number) => onChange(Math.min(max, Math.max(0, Math.round(v))));
  // ホイールで動かすあいだ、ページが一緒に動かないよう止める（React の onWheel では止められない）。
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const { value: v, max: m, onChange: change } = latest.current;
      change(Math.min(m, Math.max(0, Math.round(v + (e.deltaY < 0 ? 1 : -1)))));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);
  return (
    <input
      ref={ref}
      className="pk-time"
      aria-label={label}
      title="ホイールか ↑↓ で 1 秒ずつ"
      value={clock(value)}
      onChange={(e) => {
        const parts = e.target.value.split(':').map(Number);
        if (parts.some((p) => !Number.isFinite(p))) return;
        set(parts.reduce((acc, p) => acc * 60 + p, 0));
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp') set(value + 1);
        else if (e.key === 'ArrowDown') set(value - 1);
        else return;
        e.preventDefault();
      }}
    />
  );
}

export function App() {
  const settings = usePeakSettings();
  const [recording, setRecording] = useState<Recording | null>(null);
  const [chat, setChat] = useState<ChatMessage[] | null>(null);
  const [cues, setCues] = useState<Cue[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [now, setNow] = useState<number | null>(null);
  const [markIn, setMarkIn] = useState<number | null>(null);
  const [markOut, setMarkOut] = useState<number | null>(null);
  const [clips, setClips] = useState<ClipEntry[]>([]);
  const [sent, setSent] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const nextId = useRef(1);

  useEffect(
    () => () => {
      if (recording) URL.revokeObjectURL(recording.url);
    },
    [recording],
  );

  // 切り抜きリストは録画ごとに覚えておく（開き直しても消えないように）。
  const clipsKey = recording ? `${CLIPS_KEY}:${recording.file.name}|${Math.round(recording.duration)}` : null;
  useEffect(() => {
    if (!clipsKey) return;
    try {
      const saved = JSON.parse(localStorage.getItem(clipsKey) ?? '[]') as ClipEntry[];
      setClips(Array.isArray(saved) ? saved.filter((c) => typeof c.start === 'number' && typeof c.end === 'number') : []);
      nextId.current = Math.max(1, ...(Array.isArray(saved) ? saved.map((c) => c.id + 1) : [1]));
    } catch {
      setClips([]);
    }
  }, [clipsKey]);
  useEffect(() => {
    if (!clipsKey) return;
    try {
      localStorage.setItem(clipsKey, JSON.stringify(clips));
    } catch {
      /* 覚えられなくても、この回は使える */
    }
  }, [clips, clipsKey]);

  const length = recording?.duration ?? 0;
  const ready = !!recording && length > 0 && (!!chat || !!cues);
  const curves = useMemo(() => (ready ? metricCurves(chat ?? [], cues ?? [], length, settings) : null), [ready, chat, cues, length, settings]);
  const score = useMemo(() => (curves ? scoreCurve(curves, settings.weights) : null), [curves, settings.weights]);
  const peaks = useMemo<Peak[]>(() => (curves ? rankPeaks(curves, settings) : []), [curves, settings]);

  const pickRecording = async (file: File) => {
    const url = URL.createObjectURL(file);
    const duration = await durationOf(url);
    setRecording({ file, url, duration });
    setNote(duration > 0 ? null : '長さを読めませんでした。動画か音声のファイルを選んでください。');
    setMarkIn(null);
    setMarkOut(null);
    setSent(null);
  };

  const addFile = async (file: File, kind: 'chat' | 'subs') => {
    const text = await file.text();
    if (kind === 'chat') {
      const messages = parseChat(text);
      setChat(messages.length > 0 ? messages : null);
      setNote(messages.length > 0 ? `チャット ${messages.length} 件を読みました。` : 'チャットを読めませんでした（発言の時刻が見つかりません）。');
    } else {
      const parsed = parseTranscript(text);
      setCues(parsed.length > 0 ? parsed : null);
      setNote(parsed.length > 0 ? `字幕 ${parsed.length} 行を読みました。` : '字幕を読めませんでした。');
    }
  };

  const seek = (time: number) => {
    const el = videoRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, Math.min(length, time));
    void el.play().catch(() => undefined);
  };

  const addClip = (start: number, end: number, reason = '') => {
    const id = nextId.current++;
    setClips((prev) => [...prev, { id, title: '', start: Math.max(0, start), end: Math.min(length, end), reason }]);
  };

  const update = (id: number, patch: Partial<ClipEntry>) => setClips((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  const valid = clips.filter((c) => c.end > c.start);

  const list = () =>
    makePeakList(
      { name: recording!.file.name, duration: recording!.duration },
      valid.map((c, i) => ({ start: c.start, end: c.end, peak: c.start, reason: [c.title, c.reason].filter(Boolean).join('：'), score: valid.length - i })),
    );

  const sendToEditor = () => {
    const text = JSON.stringify(list());
    let stored = false;
    try {
      localStorage.setItem(PEAK_HANDOFF_KEY, text);
      stored = true;
    } catch {
      /* 置けなければ、ファイルだけで渡す */
    }
    download(text, peakListFilename(recording!.file.name));
    setSent(
      stored
        ? `${valid.length} 件を送りました。ViViD Edit の素材で同じ録画（${recording!.file.name}）を選ぶと、おまかせ下書きに並びます。` +
            '届かないとき（別の端末・別の置き場所で開いている）は、保存したファイルを ViViD Edit の「候補リストを読む」で読んでください。'
        : 'この端末の置き場に置けなかったので、ファイルだけ保存しました。ViViD Edit の「候補リストを読む」で読んでください。',
    );
  };

  return (
    <div className="pk-app">
      <header className="pk-head">
        <h1>ピーク探し</h1>
        <p className="muted">
          配信の録画の「撮れ高探し」から切り抜きリスト作りまで。チャットと字幕の反応を分析して盛り上がりの候補を出し、
          切り抜く区間を ViViD Edit へ渡します。ファイルはこのページの中で読むだけで、どこにも送りません。
        </p>
        <a className="pk-link" href="../index.html">
          ViViD Edit を開く
        </a>
      </header>

      <section className="pk-card">
        <h2>1. 読み込む</h2>
        <div className="pk-row">
          <label className="chip pk-file-chip">
            {recording ? '録画を選び直す' : '録画を選ぶ'}
            <input type="file" accept="video/*,audio/*" hidden onChange={(e) => e.target.files?.[0] && void pickRecording(e.target.files[0])} />
          </label>
          <label className="chip pk-file-chip">
            {chat ? 'チャットを入れ替える' : 'チャットを読む'}
            <input type="file" accept=".json,.jsonl,.txt,.log,application/json,text/plain" hidden onChange={(e) => e.target.files?.[0] && void addFile(e.target.files[0], 'chat')} />
          </label>
          <label className="chip pk-file-chip">
            {cues ? '字幕を入れ替える' : '字幕を読む'}
            <input type="file" accept=".vtt,.srt,.json,.txt,application/json,text/plain" hidden onChange={(e) => e.target.files?.[0] && void addFile(e.target.files[0], 'subs')} />
          </label>
        </div>
        <p className="muted small">
          {recording ? `${recording.file.name}・${clock(recording.duration)}` : '録画は下見と長さのために読みます（音や絵の解析はしません）。'}
          {chat && `・チャット ${chat.length} 件`}
          {cues && `・字幕 ${cues.length} 行`}
        </p>
        <p className="muted small">
          チャット: yt-dlp の <code>*.live_chat.json</code>・TwitchDownloader・chat-downloader の JSON・<code>[0:01:23] 名前: 本文</code> のテキスト。
          字幕: VTT・SRT・Whisper の JSON。チャットか字幕のどちらかがあれば分析できます。
        </p>
        {note && <p className="muted small">{note}</p>}
      </section>

      {recording && (
        <div className="pk-grid">
          <section className="pk-card">
            <h2>2. 確認する</h2>
            <video
              ref={videoRef}
              className="pk-video"
              src={recording.url}
              controls
              playsInline
              onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)}
              onLoadedMetadata={(e) => {
                // 開いたときの初めの音量と速さ（再生中に手で変えたものが優先）。
                e.currentTarget.volume = settings.volume / 100;
                e.currentTarget.playbackRate = settings.playbackRate;
                e.currentTarget.defaultPlaybackRate = settings.playbackRate;
              }}
            />
            <div className="pk-row">
              <button type="button" onClick={() => now !== null && setMarkIn(now)}>
                ✂ 開始位置を記録
              </button>
              <button type="button" onClick={() => now !== null && setMarkOut(now)}>
                ✂ 終了位置を記録
              </button>
              <span className="pk-marks">
                開始 {markIn !== null ? clock(markIn) : '—'}／終了 {markOut !== null ? clock(markOut) : '—'}
              </span>
              <button
                type="button"
                className="primary"
                disabled={markIn === null || markOut === null || markOut <= markIn}
                onClick={() => {
                  addClip(markIn!, markOut!);
                  setMarkIn(null);
                  setMarkOut(null);
                }}
              >
                ✂ クリップ作成
              </button>
            </div>
            {markIn !== null && markOut !== null && markOut <= markIn && <p className="pk-error small">終了時刻は開始時刻より後にしてください。</p>}
            {chat && <ChatPane messages={chat} now={now} seek={seek} />}
          </section>

          <section className="pk-card">
            <h2>ハイライトランキング</h2>
            {!ready ? (
              <p className="muted small">チャットか字幕を読むと、盛り上がりの候補が並びます。</p>
            ) : peaks.length === 0 ? (
              <p className="muted small">反応が見つかりませんでした。設定の重みがすべて 0 になっていないか確かめてください。</p>
            ) : (
              <ol className="pk-rank">
                {peaks.map((p, i) => (
                  <li key={p.time}>
                    <button type="button" className="pk-rank-main" title={`${settings.offsetSeconds} 秒前から再生`} onClick={() => seek(p.time - settings.offsetSeconds)}>
                      <span className="pk-rank-no">{i + 1}</span>
                      <span className="pk-rank-time">{clock(p.time)}</span>
                      <span className="pk-rank-why">{p.reason}</span>
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      title="ピークの前後を切り抜きリストに入れる（あとで開始・終了を直せます）"
                      onClick={() => addClip(p.time - settings.offsetSeconds, p.time - settings.offsetSeconds + 45, p.reason)}
                    >
                      ＋リストへ
                    </button>
                  </li>
                ))}
              </ol>
            )}
            <p className="muted small">
              ランキングは撮れ高の「候補」です。チャットや字幕の反応だけでは映像の中身までは分かりません。必ず再生して確かめてください。
            </p>
          </section>
        </div>
      )}

      {curves && score && (
        <section className="pk-card">
          <Graph curves={curves} peaks={peaks} now={now} onPick={(t) => seek(riseStart(score, t))} />
          <Settings />
        </section>
      )}
      {recording && !curves && (
        <section className="pk-card">
          <Settings />
        </section>
      )}

      {recording && (
        <section className="pk-card">
          <h2>3. 切り抜きリスト（{clips.length}）</h2>
          {clips.length === 0 ? (
            <p className="muted small">開始・終了を記録して「クリップ作成」、またはランキングの「＋リストへ」で足します。</p>
          ) : (
            <ol className="pk-clips">
              {clips.map((c, i) => (
                <li key={c.id} className={c.end > c.start ? '' : 'invalid'}>
                  <span className="pk-rank-no">{i + 1}</span>
                  <input className="pk-title" value={c.title} placeholder="タイトル：ここに名前を入力" onChange={(e) => update(c.id, { title: e.target.value })} />
                  <span className="pk-clip-times">
                    開始 <TimeInput label="開始" value={c.start} max={length} onChange={(start) => update(c.id, { start })} />
                    終了 <TimeInput label="終了" value={c.end} max={length} onChange={(end) => update(c.id, { end })} />
                  </span>
                  <span className="pk-clip-actions">
                    <button type="button" className="ghost" title="開始から再生" onClick={() => seek(c.start)}>
                      ▶
                    </button>
                    <button type="button" className="ghost" title="今の位置を開始に" onClick={() => now !== null && update(c.id, { start: now })}>
                      開始←今
                    </button>
                    <button type="button" className="ghost" title="今の位置を終了に" onClick={() => now !== null && update(c.id, { end: now })}>
                      終了←今
                    </button>
                    <button type="button" className="ghost" title="リストから消す" onClick={() => setClips((prev) => prev.filter((x) => x.id !== c.id))}>
                      ✕
                    </button>
                  </span>
                  {c.reason && <span className="pk-clip-why">{c.reason}</span>}
                </li>
              ))}
            </ol>
          )}
          <p className="muted small">時・分・秒の上でホイールを回すか、↑↓ キーで 1 秒ずつ動かせます。終了は開始より後にしてください。</p>
          <div className="pk-row">
            <button type="button" className="primary" disabled={valid.length === 0} onClick={sendToEditor}>
              {valid.length} 件を ViViD Edit へ送る
            </button>
            <button type="button" className="ghost" disabled={valid.length === 0} onClick={() => download(JSON.stringify(list()), peakListFilename(recording.file.name))}>
              ファイルに保存するだけ
            </button>
          </div>
          {sent && <p className="pk-sent">{sent}</p>}
        </section>
      )}
    </div>
  );
}
