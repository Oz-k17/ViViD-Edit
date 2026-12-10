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
      for (let i = 0; i < length; i++) {
        const second = Math.floor(start + i / sampleRate);
        if (second < from || second >= to || second >= n) continue;
        let s = 0;
        let d = 0;
        for (const ch of channels) {
          s += ch[i] * ch[i];
          const diff = i > 0 ? ch[i] - ch[i - 1] : 0;
          d += diff * diff;
        }
        sum[second] += s / channels.length;
        high[second] += d / channels.length;
        count[second] += 1;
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
