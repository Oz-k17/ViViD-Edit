/**
 * ピーク探し — 配信の録画から見どころ（ピーク）を探し、候補のリストを ViViD Edit へ渡すアプリ。
 *
 * ViViD Edit とは別のページ。つながりは「候補リスト」（src/model/peakList.ts）だけで、
 * 同じ端末なら置き場（localStorage）経由ですぐ届き、ほかの端末へはファイルで渡す。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  applyRatings,
  findCandidates,
  loudSignal,
  rate,
  ratingAssetKey,
  registerSignalLabel,
  voiceSignal,
  wordsSignal,
  type RatedCandidate,
  type Rating,
  type Signal,
} from '../../src/model/candidates';
import { findHighlights } from '../../src/model/highlights';
import type { LevelScan } from '../../src/engine/levelScan';
import { PEAK_HANDOFF_KEY, makePeakList, peakListFilename } from '../../src/model/peakList';
import { parseTranscript } from '../../src/model/transcript';
import { LAUGH_KEY, filteredChatSignal, laughSignal, parseChat, weighSignals, type ChatMessage } from './model';
import { ChatPane, Graph, Tuning, clock } from './parts';
import { ScanCancelled, durationOf, scanFile } from './scan';
import { usePeakSettings } from './store';

registerSignalLabel(LAUGH_KEY, 'チャットで笑い');

const LENGTHS = [30, 45, 60];
const RATINGS_KEY = 'vivid.peakRatings';

function loadRatings(): Rating[] {
  try {
    const data = JSON.parse(localStorage.getItem(RATINGS_KEY) ?? '[]') as unknown;
    return Array.isArray(data) ? (data as Rating[]).filter((r) => r && typeof r.asset === 'string' && Array.isArray(r.signals)) : [];
  } catch {
    return [];
  }
}

function saveRatings(ratings: Rating[]) {
  try {
    localStorage.setItem(RATINGS_KEY, JSON.stringify(ratings.slice(-300)));
  } catch {
    /* 覚えられなければ、この回だけ */
  }
}

/** ファイルとして保存する（ダウンロード）。 */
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

export function App() {
  const settings = usePeakSettings();
  const [recording, setRecording] = useState<Recording | null>(null);
  const [scan, setScan] = useState<LevelScan | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [length, setLength] = useState(45);
  const [chat, setChat] = useState<ChatMessage[] | null>(null);
  const [cues, setCues] = useState<{ start: number; text: string }[] | null>(null);
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [loudOnly, setLoudOnly] = useState(false);
  const [ratings, setRatings] = useState<Rating[]>(loadRatings);
  const [now, setNow] = useState<number | null>(null);
  const [playingUntil, setPlayingUntil] = useState<number | null>(null);
  /** 送らない候補（開始の秒で覚える）。既定は全部送る。 */
  const [skipped, setSkipped] = useState<Set<number>>(new Set());
  const [sent, setSent] = useState<string | null>(null);
  const cancelRef = useRef(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(
    () => () => {
      if (recording) URL.revokeObjectURL(recording.url);
    },
    [recording],
  );

  const assetKey = recording ? ratingAssetKey({ name: recording.file.name, duration: recording.duration }) : '';
  const seconds = scan?.levels.length ?? 0;

  const signals = useMemo<Signal[]>(() => {
    if (!scan) return [];
    const list: Signal[] = [loudSignal(scan.levels), voiceSignal(scan.bright, scan.levels)];
    if (chat && chat.length > 0) list.push(filteredChatSignal(chat, seconds, settings), laughSignal(chat, seconds, settings));
    if (cues) list.push(wordsSignal(cues, seconds));
    return weighSignals(list, settings.weights);
  }, [scan, chat, cues, seconds, settings]);

  const candidates = useMemo<RatedCandidate[] | null>(() => {
    if (!scan) return null;
    const found = findCandidates(scan.levels, signals, { length, count: settings.count });
    if (found.length > 0 || !loudOnly) return applyRatings(found, ratings, assetKey);
    const loud = findHighlights(scan.levels, { length, count: settings.count }).map((h) => ({ ...h, signals: ['loud'], reason: '音が大きくなった（1 つだけ）' }));
    return applyRatings(loud, ratings, assetKey);
  }, [scan, signals, length, settings.count, loudOnly, ratings, assetKey]);

  const available = useMemo(() => {
    const keys = ['loud', 'voice'];
    if (chat) keys.push('chat', LAUGH_KEY);
    if (cues) keys.push('words');
    for (const [key, w] of Object.entries(settings.weights)) if (w === 0 && !keys.includes(key)) keys.push(key);
    return keys;
  }, [chat, cues, settings.weights]);

  const pickRecording = async (file: File) => {
    cancelRef.current = true;
    const url = URL.createObjectURL(file);
    const duration = await durationOf(url);
    setRecording({ file, url, duration });
    setScan(null);
    setError(duration > 0 ? null : '長さを読めませんでした。動画か音声のファイルを選んでください。');
    setSkipped(new Set());
    setSent(null);
    setLoudOnly(false);
  };

  const runScan = async () => {
    if (!recording) return;
    cancelRef.current = false;
    setError(null);
    setProgress(0);
    try {
      setScan(await scanFile(recording.file, recording.duration, setProgress, () => cancelRef.current));
    } catch (e) {
      if (!(e instanceof ScanCancelled)) setError(`音を読めませんでした: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setProgress(null);
    }
  };

  const addFile = async (file: File, kind: 'chat' | 'words') => {
    const text = await file.text();
    if (kind === 'chat') {
      const messages = parseChat(text);
      setChat(messages.length > 0 ? messages : null);
      setFileNote(messages.length > 0 ? `チャット ${messages.length} 件を読みました。` : 'チャットのファイルを読めませんでした（発言の時刻が見つかりません）。');
    } else {
      const parsed = parseTranscript(text).map((c) => ({ start: c.start, text: c.text }));
      setCues(parsed.length > 0 ? parsed : null);
      setFileNote(parsed.length > 0 ? `文字起こし ${parsed.length} 行を読みました。` : '文字起こしのファイルを読めませんでした。');
    }
  };

  const seek = (time: number, until?: number) => {
    const el = videoRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, time);
    setPlayingUntil(until ?? null);
    void el.play().catch(() => undefined);
  };

  const setRating = (c: RatedCandidate, good: boolean) => {
    const next = rate(ratings, { asset: assetKey, start: c.start, end: c.end, good, signals: c.signals, at: Date.now() });
    setRatings(next);
    saveRatings(next);
  };

  const chosen = (candidates ?? []).filter((c) => !skipped.has(c.start));
  const list = () =>
    makePeakList(
      { name: recording!.file.name, duration: recording!.duration },
      chosen.map((c) => ({ start: c.start, end: c.end, peak: c.peak, reason: c.reason, score: c.score })),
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
        ? `${chosen.length} 件を送りました。ViViD Edit で同じ録画（${recording!.file.name}）を選ぶと、おまかせ下書きに出ます。` +
            '届かないとき（別の端末・別の置き場所で開いている）は、保存したファイルを ViViD Edit の「候補リストを読む」で読んでください。'
        : `この端末の置き場に置けなかったので、ファイルだけ保存しました。ViViD Edit の「候補リストを読む」で読んでください。`,
    );
  };

  return (
    <div className="pk-app">
      <header className="pk-head">
        <h1>ピーク探し</h1>
        <p className="muted">
          配信の録画から見どころ（ピーク）を探して、候補のリストを ViViD Edit へ渡します。録画はこのページの中で読むだけで、どこにも送りません。
        </p>
        <a className="pk-link" href="../index.html">
          ViViD Edit を開く
        </a>
      </header>

      <main className="pk-main">
        <section className="pk-card">
          <h2>1. 録画を選ぶ</h2>
          <label className="pk-file">
            <span>{recording ? '別の録画を選ぶ' : '録画のファイルを選ぶ'}</span>
            <input type="file" accept="video/*,audio/*" onChange={(e) => e.target.files?.[0] && void pickRecording(e.target.files[0])} />
          </label>
          {recording && (
            <p className="muted small">
              {recording.file.name}・{clock(recording.duration)}
            </p>
          )}
          {recording && (
            <video
              ref={videoRef}
              className="pk-video"
              src={recording.url}
              controls
              playsInline
              onTimeUpdate={(e) => {
                const t = e.currentTarget.currentTime;
                setNow(t);
                if (playingUntil !== null && t >= playingUntil) {
                  e.currentTarget.pause();
                  setPlayingUntil(null);
                }
              }}
            />
          )}
          {recording && !scan && progress === null && recording.duration > 0 && (
            <>
              <div className="pk-row">
                <span className="small">候補の長さ</span>
                {LENGTHS.map((l) => (
                  <button key={l} type="button" className={l === length ? 'chip active' : 'chip'} onClick={() => setLength(l)}>
                    {l} 秒
                  </button>
                ))}
              </div>
              <button type="button" className="primary wide" onClick={() => void runScan()}>
                見どころを探す
              </button>
            </>
          )}
          {progress !== null && (
            <div className="pk-progress">
              <progress value={progress} max={1} />
              <span className="muted small">音を調べています… {Math.round(progress * 100)}%</span>
              <button type="button" className="ghost" onClick={() => (cancelRef.current = true)}>
                中止
              </button>
            </div>
          )}
          {error && <p className="pk-error">{error}</p>}
        </section>

        {scan && (
          <section className="pk-card">
            <h2>2. 反応を見る</h2>
            <div className="pk-row">
              <span className="small">候補の長さ</span>
              {LENGTHS.map((l) => (
                <button key={l} type="button" className={l === length ? 'chip active' : 'chip'} onClick={() => setLength(l)}>
                  {l} 秒
                </button>
              ))}
            </div>
            <div className="pk-row">
              <label className="chip pk-file-chip">
                {chat ? 'チャットを入れ替える' : 'チャットのファイルを足す'}
                <input type="file" accept=".json,.jsonl,.txt,.log,application/json,text/plain" hidden onChange={(e) => e.target.files?.[0] && void addFile(e.target.files[0], 'chat')} />
              </label>
              <label className="chip pk-file-chip">
                {cues ? '文字起こしを入れ替える' : '文字起こしのファイルを足す'}
                <input type="file" accept=".json,.srt,.vtt,.txt,application/json,text/plain" hidden onChange={(e) => e.target.files?.[0] && void addFile(e.target.files[0], 'words')} />
              </label>
            </div>
            {fileNote && <p className="muted small">{fileNote}</p>}
            <Graph seconds={seconds} signals={signals} candidates={candidates ?? []} now={now} seek={(t) => seek(t, t + 60)} />
            {chat && <ChatPane messages={chat} now={now} seek={(t) => seek(t, t + 60)} />}
            <Tuning available={available} />
          </section>
        )}

        {scan && candidates && (
          <section className="pk-card">
            <h2>3. 候補を選んで ViViD Edit へ送る</h2>
            {candidates.length === 0 ? (
              <div>
                <p className="muted small">2 つ以上の信号が重なる所は見つかりませんでした。弱い所で数を埋めることはしません。</p>
                {!loudOnly && (
                  <button type="button" className="ghost" onClick={() => setLoudOnly(true)}>
                    音の大きさだけで探す（信号 1 つ）
                  </button>
                )}
              </div>
            ) : (
              <ol className="pk-list">
                {candidates.map((c, i) => (
                  <li key={`${c.start}-${c.end}`} className={skipped.has(c.start) ? 'skipped' : ''}>
                    <label className="pk-pick">
                      <input
                        type="checkbox"
                        checked={!skipped.has(c.start)}
                        onChange={(e) =>
                          setSkipped((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.delete(c.start);
                            else next.add(c.start);
                            return next;
                          })
                        }
                      />
                      <strong>
                        {i + 1}. {clock(c.start)} 〜 {clock(c.end)}
                      </strong>
                    </label>
                    <span className="pk-why">理由: {c.reason}</span>
                    <span className="pk-actions">
                      <button type="button" className="ghost" onClick={() => seek(c.start, c.end)}>
                        見る
                      </button>
                      <button type="button" className={c.rated === 'good' ? 'chip active' : 'chip'} aria-pressed={c.rated === 'good'} onClick={() => setRating(c, true)}>
                        良い
                      </button>
                      <button type="button" className={c.rated === 'bad' ? 'chip active bad' : 'chip'} aria-pressed={c.rated === 'bad'} onClick={() => setRating(c, false)}>
                        違う
                      </button>
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {candidates.length > 0 && (
              <>
                <button type="button" className="primary wide" disabled={chosen.length === 0} onClick={sendToEditor}>
                  選んだ {chosen.length} 件を ViViD Edit へ送る
                </button>
                <button type="button" className="ghost" disabled={chosen.length === 0} onClick={() => download(JSON.stringify(list()), peakListFilename(recording!.file.name))}>
                  ファイルに保存するだけ
                </button>
              </>
            )}
            {sent && <p className="pk-sent">{sent}</p>}
            <p className="muted small">
              評価 {ratings.length} 件。6 件たまると、良いと言った候補に多かった信号を重く見て並べます。
            </p>
          </section>
        )}
      </main>
    </div>
  );
}
