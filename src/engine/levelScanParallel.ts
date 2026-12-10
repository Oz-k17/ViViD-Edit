/**
 * 録画の「1 秒ごとの音の大きさ」を、下働き（levelScan.worker.ts）を何本も並べて速く数える。
 *
 * 録画を 5 分ずつに分け、空いた下働きから順に渡す（速い所と遅い所があっても、待ちが出にくい）。
 * 数え方は 1 本道のとき（levelScan.ts）と同じなので、結果も同じになる（区切りの境目の 1 サンプルぶんの差を除く）。
 *
 * 下働きが使えない（古いブラウザ・WebCodecs が無い・音の形式が起こせない）ときは、呼ぶ側が 1 本道に切り替える。
 */
import LevelWorker from './levelScan.worker.ts?worker&inline';
import { createLevelAccumulator, type LevelScan } from './levelScan';

export class ScanCancelled extends Error {}

/** 1 つの仕事の長さ（秒）。短いほど均等に配れるが、区切りごとに少し手間がかかる。 */
const JOB_SECONDS = 300;

/**
 * 並べる本数。芯の数より 2 本多くする（起こす途中でファイルの読み込みを待つ間があり、そのぶん多いほうが速い）。
 * 測った値（1 時間の録画・芯 4 つ）: 1 本道 14.7 秒・2 本 6.9 秒・4 本 4.5 秒・6 本 3.8 秒。2〜8 本に収める。
 */
export function workerCount(): number {
  const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2;
  return Math.max(2, Math.min(8, cores + 2));
}

/** 下働きを使えるか（WebCodecs と Worker）。 */
export function canScanInParallel(): boolean {
  return typeof Worker !== 'undefined' && typeof AudioDecoder !== 'undefined';
}

export async function scanBlobParallel(
  blob: Blob,
  duration: number,
  onProgress: (ratio: number) => void,
  cancelled: () => boolean,
  workers = workerCount(),
): Promise<{ scan: LevelScan; workers: number }> {
  const acc = createLevelAccumulator(duration);
  const seconds = acc.seconds;
  const jobs: { from: number; to: number }[] = [];
  for (let from = 0; from < seconds; from += JOB_SECONDS) jobs.push({ from, to: Math.min(seconds, from + JOB_SECONDS) });
  const count = Math.max(1, Math.min(workers, jobs.length));
  const done = new Map<number, number>();
  const report = () => {
    let covered = 0;
    for (const value of done.values()) covered += value;
    onProgress(Math.min(1, covered / Math.max(1, seconds)));
  };

  const pool: Worker[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      let next = 0;
      let finished = 0;
      let failed = false;
      const timer = setInterval(() => {
        if (cancelled() && !failed) {
          failed = true;
          clearInterval(timer);
          reject(new ScanCancelled());
        }
      }, 150);
      const give = (worker: Worker) => {
        if (failed) return;
        if (next >= jobs.length) return;
        const id = next++;
        worker.postMessage({ id, blob, seconds, ...jobs[id] });
      };
      for (let i = 0; i < count; i++) {
        const worker = new LevelWorker();
        pool.push(worker);
        worker.onmessage = (event: MessageEvent) => {
          const msg = event.data as { id: number; type: string; at?: number; message?: string; sum?: Float64Array; count?: Float64Array; high?: Float64Array };
          if (failed) return;
          const job = jobs[msg.id];
          if (msg.type === 'progress') {
            done.set(msg.id, (msg.at ?? job.from) - job.from);
            report();
          } else if (msg.type === 'done') {
            acc.addRaw({ sum: msg.sum!, count: msg.count!, high: msg.high! });
            done.set(msg.id, job.to - job.from);
            report();
            finished += 1;
            if (finished === jobs.length) {
              clearInterval(timer);
              resolve();
            } else give(worker);
          } else {
            failed = true;
            clearInterval(timer);
            reject(new Error(msg.message ?? '音を起こせませんでした'));
          }
        };
        worker.onerror = (event) => {
          if (failed) return;
          failed = true;
          clearInterval(timer);
          reject(new Error(event.message || '下働きが止まりました'));
        };
        give(worker);
      }
      if (jobs.length === 0) {
        clearInterval(timer);
        resolve();
      }
    });
  } finally {
    for (const worker of pool) worker.terminate();
  }
  return { scan: acc.finish(), workers: count };
}
