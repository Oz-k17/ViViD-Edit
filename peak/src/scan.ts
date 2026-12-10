/**
 * 録画の長さ（秒）。動画の要素に読ませる（いちばん確か）。読めなければ 0。
 * PeakHub と同じく、ピーク探しは録画の音や絵は解析しない（チャットと字幕だけで探す）。録画は、下見と長さのためだけに読む。
 */
export function durationOf(url: string): Promise<number> {
  return new Promise((resolve) => {
    const el = document.createElement('video');
    el.preload = 'metadata';
    el.onloadedmetadata = () => resolve(Number.isFinite(el.duration) ? el.duration : 0);
    el.onerror = () => resolve(0);
    el.src = url;
  });
}
