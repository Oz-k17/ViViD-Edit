/**
 * 「1 秒ごとの音の大きさ」と「高い成分の割合」を、起こした音から少しずつ積み上げる。
 *
 * 長い録画は、2 分ずつ起こしては積み上げ、起こした音はすぐ手放す（丸ごと起こすとメモリが足りない）。
 * 音をどこから読むか（素材の置き場・ファイル）は呼ぶ側が決める。ここは数えるだけ。
 *
 * 本体（engine/highlightScan.ts）と、ピーク探し（peak/）の両方が使う。
 */

/** 1 秒ごとの音の大きさ（dBFS）と、高い成分の割合（dB）。 */
export interface LevelScan {
  levels: Float32Array;
  /**
   * 高い成分の割合（dB）。隣り合う値の差（高い音ほど大きく出る）の大きさを、音そのものの大きさで割ったもの。
   * 叫び・笑いのように声を張ると上がる。声の高まりの目安に使う（model/candidates.ts）。
   */
  bright: Float32Array;
}

/** 起こした音の断片を、秒ごとに積み上げていく入れ物。 */
export function createLevelAccumulator(seconds: number) {
  const n = Math.max(0, Math.floor(seconds));
  const sum = new Float64Array(n);
  const count = new Float64Array(n);
  const high = new Float64Array(n);
  return {
    seconds: n,
    /**
     * 起こした音を足す。`start` はその音の頭が録画の何秒目か。[from, to) の秒だけを数える
     *（断片は頼んだ範囲より少しはみ出すことがある。はみ出した分は、隣の区切りで数える）。
     */
    add(channels: Float32Array[], sampleRate: number, start: number, from = 0, to = n) {
      if (channels.length === 0) return;
      const length = channels[0].length;
      const k = channels.length;
      const secondAt = (i: number) => Math.floor(start + i / sampleRate);
      // 1 サンプルずつ「何秒目か」を計算すると遅いので、同じ秒に入るサンプルの範囲 [i, j) をまとめて数える。
      // 中は、チャンネルごとに続けて読む（メモリを順に読むほうが速い）。
      let i = 0;
      while (i < length) {
        const second = secondAt(i);
        let j = Math.min(length, Math.max(i + 1, Math.ceil((second + 1 - start) * sampleRate)));
        // 割り算の丸めで 1 つずれることがあるので、境目を確かめて直す。
        while (j > i + 1 && secondAt(j - 1) > second) j--;
        while (j < length && secondAt(j) === second) j++;
        if (second >= from && second < to && second >= 0 && second < n) {
          let s = 0;
          let d = 0;
          for (const ch of channels) {
            // 隣との差は、断片の頭（i = 0）では 0 とする（前の断片の値は持っていないため）。
            let prev = i > 0 ? ch[i - 1] : ch[i];
            for (let x = i; x < j; x++) {
              const v = ch[x];
              s += v * v;
              const diff = v - prev;
              d += diff * diff;
              prev = v;
            }
          }
          sum[second] += s / k;
          high[second] += d / k;
          count[second] += j - i;
        }
        i = j;
      }
    },
    /** 積み上げた中身（ほかの入れ物へ移すため。並べて数えたものを 1 つにまとめるのに使う）。 */
    raw() {
      return { sum, count, high };
    },
    /** ほかの入れ物で数えた中身を足す（同じ秒数のもの）。 */
    addRaw(part: { sum: Float64Array; count: Float64Array; high: Float64Array }) {
      const len = Math.min(n, part.sum.length);
      for (let i = 0; i < len; i++) {
        sum[i] += part.sum[i];
        count[i] += part.count[i];
        high[i] += part.high[i];
      }
    },
    finish(): LevelScan {
      const levels = new Float32Array(n);
      const bright = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const rms = count[i] > 0 ? Math.sqrt(sum[i] / count[i]) : 0;
        levels[i] = rms > 0 ? Math.max(-100, 20 * Math.log10(rms)) : -100;
        bright[i] = sum[i] > 0 && high[i] > 0 ? Math.max(-100, 10 * Math.log10(high[i] / sum[i])) : -100;
      }
      return { levels, bright };
    },
  };
}
