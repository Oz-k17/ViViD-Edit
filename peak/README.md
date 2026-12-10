# ピーク探し（peak/）

長い録画（配信のアーカイブなど）から見どころ（ピーク）の候補を探し、選んだ候補を ViViD Edit へ渡す、**ViViD Edit とは別のページのアプリ**です。
探し方は、ViViD Edit の「おまかせ下書き」にあったもの（`src/model/candidates.ts`）をそのまま移したものです。

配布物では `peak/index.html`（パソコン版の ZIP の `ViViD-Edit/peak/index.html`、iPad アプリの中の同じ場所）です。
ViViD Edit の「おまかせ下書き」にある「ピーク探しを開く（別のページ）」からも開けます。

## 使い方

1. 録画のファイルを選び、候補の長さ（30 / 45 / 60 秒）を決めて **見どころを探す**
2. （なくても探せる）チャットのファイル・文字起こしのファイルを足す。文字起こしが使える所（NAS など）では、軽いモデルで全編を起こして足すこともできる
3. 候補を **見る** で確かめ、**良い / 違う** を付ける（6 件たまると好みの信号を重く見る）
4. 送りたい候補にチェックを付けて **ViViD Edit へ送る**。ViViD Edit で同じ録画を選ぶと、おまかせ下書きに並ぶ
   - 別の端末へは、保存した `<録画の名前>_peaks.json` を ViViD Edit の「候補リストを読む」で読む

## 探し方

音が大きくなった・声が高まった・チャットが盛り上がった・盛り上がる言葉、のうち **2 つ以上が約 30 秒以内に重なった所だけ** を候補にします
（くわしくは ViViD Edit の README の「おまかせ下書き」）。

## 速さ

録画の音を起こす（デコードする）のがいちばん重いので、録画を 5 分ずつに分けて、下働き（`src/engine/levelScan.worker.ts`）を何本も並べて起こします
（本数は端末の芯の数 + 2、2〜8 本）。下働きが使えないとき（WebCodecs が無い・音の形式が起こせない）は、1 本道に切り替えます。
数え方（`src/engine/levelScan.ts`）も、秒ごと・チャンネルごとにまとめて数えるようにして速くしました。

測った値（1 時間の録画・芯 4 つの機械・Chromium）:

| | 時間 |
| --- | --- |
| これまで（1 本道） | 18.2 秒 |
| 1 本道（数え方だけ速くしたもの） | 14.7 秒 |
| 下働き 6 本（いまの既定） | 3.8 秒 |

並べても結果は変わりません（区切りの境目の 1 サンプルぶんの差を除く）。ViViD Edit の「まとめたクリップで見どころを探す」も、同じ下働きを使います。

## ViViD Edit とのつながり

つながりは **候補リストの形（`src/model/peakList.ts`）だけ** です。

- 同じ端末・同じ置き場所で開いているとき: localStorage の `vivid.peakHandoff` に置く
- それ以外: `<録画の名前>_peaks.json` をファイルで渡す
- 同じ録画かどうかは、名前と長さ（2 秒以内の差）で見分ける

このアプリが本体の `src/` から借りているのは、探し方（`model/candidates.ts`・`model/highlights.ts`）、音の数え方（`engine/levelScan*.ts`）、
候補リストの形（`model/peakList.ts`）、文字起こし（`engine/transcribe.ts`・`model/transcript.ts`）です。

## 開発

```bash
npm run peak            # 開発サーバ
npm run peak:typecheck
npm run peak:build      # peak/dist へ。npm run bundle で docs/peak と iPad アプリへ配る
```

探し方のテストは本体の `npm run test:model` に入っています。
