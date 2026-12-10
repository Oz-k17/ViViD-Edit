/**
 * ピーク探し（peak/）の計算を、ブラウザ無しで確かめる。
 *
 *   npm run test:peak
 *
 * 本体の selftest（scripts/model-selftest.mjs）とは分けてある。
 */
const P = await import('./model.ts');

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok, detail });
const eq = (name, got, want) =>
  check(name, JSON.stringify(got) === JSON.stringify(want), `得たもの ${JSON.stringify(got)} / 欲しいもの ${JSON.stringify(want)}`);
const S = P.DEFAULT_PEAK_SETTINGS;
/** 計算の確かめ用の設定（既定の言葉に左右されないよう、言葉と数を決めておく）。 */
const T = {
  ...S,
  weights: { chat: 1, laugh: 1, talk: 1, reaction: 1 },
  windowSeconds: 20,
  mergeSeconds: 60,
  count: 10,
  laughWords: ['草', 'ｗｗｗ'],
  ngWords: [],
  reactionWords: ['えっ', '[笑い]'],
};

// ---- チャットを読む ----
{
  const twitch = JSON.stringify({
    comments: [
      { content_offset_seconds: 12.5, commenter: { display_name: 'あお' }, message: { body: '草' } },
      { content_offset_seconds: 3, commenter: { display_name: 'みどり' }, message: { fragments: [{ text: 'ナイス' }, { text: '！' }] } },
    ],
  });
  eq('TwitchDownloader: 時刻・名前・本文', P.parseChat(twitch), [
    { time: 3, author: 'みどり', text: 'ナイス！' },
    { time: 12.5, author: 'あお', text: '草' },
  ]);
  eq('chat-downloader', P.parseChat(JSON.stringify([{ time_in_seconds: 5, author: { name: 'x' }, message: 'lol' }])), [{ time: 5, author: 'x', text: 'lol' }]);
  const ytLine = (ms, name, runs) =>
    JSON.stringify({
      replayChatItemAction: {
        videoOffsetTimeMsec: String(ms),
        actions: [{ addChatItemAction: { item: { liveChatTextMessageRenderer: { message: { runs }, authorName: { simpleText: name } } } } }],
      },
    });
  const yt = [ytLine(65000, 'あお', [{ text: 'それは' }, { text: '草' }]), ytLine(70500, 'みどり', [{ emoji: { shortcuts: [':_kusa:'] } }]), '{"replayChatItemAction":{"videoOffsetTimeMsec":"80000","actions":[{"addChatItemAction":{"item":{"liveChatViewerEngagementMessageRenderer":{}}}}]}}'].join('\n');
  eq('yt-dlp の live_chat.json（スタンプは :名前: に。発言でない行は飛ばす）', P.parseChat(yt), [
    { time: 65, author: 'あお', text: 'それは草' },
    { time: 70.5, author: 'みどり', text: ':_kusa:' },
  ]);
  eq('テキスト: [時:分:秒] 名前: 本文', P.parseChat('[0:01:05] あお: こんにちは\n[1:02:03] 草\n関係ない行'), [
    { time: 65, author: 'あお', text: 'こんにちは' },
    { time: 3723, author: '', text: '草' },
  ]);
  eq('読めないものは空', P.parseChat('なにもない'), []);
}

// ---- 笑い・スタンプ・NG ワード ----
{
  check('「草」「ｗｗ」は笑い', P.isLaugh('それは草', S.laughWords) && P.isLaugh('いいねｗｗ', S.laughWords));
  check('笑いは、キーワードを含むかどうか（PeakHub と同じ）', P.isLaugh('すごいｗ', S.laughWords) && P.isLaugh('8888888', S.laughWords) && !P.isLaugh('wow', S.laughWords) && !P.isLaugh('こんばんは', S.laughWords));
  check('NG ワードも含むかどうか（「こん」は「こんな」も外す。PeakHub の既定のまま）', P.countedChat([{ time: 1, author: '', text: 'こんなの草' }], S).length === 0);
  check('スタンプだけの発言', P.isStampOnly(':kusa: :kusa:') && P.isStampOnly('😂😂') && !P.isStampOnly(':kusa: 草') && !P.isStampOnly(''));
  const msgs = [
    { time: 1, author: '', text: '草' },
    { time: 2, author: '', text: ':stamp:' },
    { time: 3, author: '', text: '宣伝です http://x' },
  ];
  eq('NG ワード・スタンプだけの発言を解析から外す', P.countedChat(msgs, { ngWords: ['http'], ignoreStampOnly: true }).map((m) => m.time), [1]);
  eq('スタンプを数える設定なら残す', P.countedChat(msgs, { ngWords: ['http'], ignoreStampOnly: false }).map((m) => m.time), [1, 2]);
}

// ---- 1 秒ごとに数える ----
{
  const chat = [
    { time: 2.2, author: '', text: '草' },
    { time: 2.8, author: '', text: 'こんにちは' },
    { time: 4, author: '', text: 'http 宣伝' },
  ];
  const cues = [{ start: 5, end: 7, text: 'えっ うそでしょ', speaker: null }];
  const raw = P.perSecond(chat, cues, 10, { ...T, ngWords: ['http'] });
  eq('チャット件数（NG を除く）', Array.from(raw.chat), [0, 0, 2, 0, 0, 0, 0, 0, 0, 0]);
  eq('チャット笑い', Array.from(raw.laugh), [0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
  check('字幕トーク密度は、行の文字を行の出ている秒へ均す（7 文字を 2 秒に 3.5 ずつ）', Math.abs(raw.talk[5] - 3.5) < 1e-6 && Math.abs(raw.talk[6] - 3.5) < 1e-6 && raw.talk[7] === 0, Array.from(raw.talk).join(','));
  eq('字幕リアクション（反応の言葉を含む行の頭の秒）', Array.from(raw.reaction), [0, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
}

// ---- 移動集計・正規化 ----
{
  eq('移動集計（前後あわせて 3 秒の合計）', Array.from(P.movingSum(Float32Array.from([0, 0, 3, 0, 0]), 3)), [0, 3, 3, 3, 0]);
  eq('移動集計（幅 1 はそのまま）', Array.from(P.movingSum(Float32Array.from([1, 2, 3]), 1)), [1, 2, 3]);
  eq('いちばん大きい所を 1 に', Array.from(P.normalize(Float32Array.from([0, 2, 4]))), [0, 0.5, 1]);
  eq('全部 0 なら 0 のまま', Array.from(P.normalize(new Float32Array(3))), [0, 0, 0]);
}

// ---- ランキング ----
{
  const n = 600;
  const chat = [];
  for (let i = 0; i < 40; i++) chat.push({ time: i * 15, author: '', text: 'こんにちは' });
  for (let i = 0; i < 20; i++) chat.push({ time: 300 + i * 0.5, author: '', text: i % 2 ? '草' : 'ｗｗｗ' }); // 300 秒: 笑いの山
  for (let i = 0; i < 12; i++) chat.push({ time: 100 + i * 0.5, author: '', text: 'おお' }); // 100 秒: 件数だけの山
  chat.sort((a, b) => a.time - b.time);
  const curves = P.metricCurves(chat, [], n, T);
  const peaks = P.rankPeaks(curves, T);
  check('いちばん上は、件数と笑いが重なった 300 秒あたり', peaks.length >= 2 && peaks[0].time >= 295 && peaks[0].time <= 315, JSON.stringify(peaks.map((p) => p.time)));
  check('理由に指標の名前と割合', peaks[0].reason.includes('チャット件数') && peaks[0].reason.includes('チャット笑い'), peaks[0].reason);
  check('2 番目は件数だけの 100 秒あたり', peaks[1].time >= 95 && peaks[1].time <= 115 && !peaks[1].reason.includes('笑い'), JSON.stringify(peaks[1]));
  const merged = P.rankPeaks(curves, { ...T, mergeSeconds: 300 });
  check('ピーク統合秒数より近い山は 1 つにまとめる', merged.every((p, i) => merged.every((q, j) => i === j || Math.abs(p.time - q.time) >= 300)), JSON.stringify(merged.map((p) => p.time)));
  eq('ランキング表示数だけ出す', P.rankPeaks(curves, { ...T, count: 1 }).length, 1);
  const noLaugh = P.rankPeaks(curves, { ...T, weights: { ...T.weights, laugh: 0 } });
  check('重み 0 の指標は評価から外す（理由にも出ない）', noLaugh.every((p) => !p.reason.includes('笑い')));
  eq('重みが全部 0 なら何も出ない', P.rankPeaks(curves, { ...T, weights: { chat: 0, laugh: 0, talk: 0, reaction: 0 } }), []);
}

// ---- 移動集計の幅より短い盛り上がり ----
{
  const chat = Array.from({ length: 16 }, (_, i) => ({ time: 150 + i * 0.5, author: '', text: '草' }));
  const curves = P.metricCurves(chat, [], 600, { ...T, windowSeconds: 60 });
  const top = P.rankPeaks(curves, { ...T, windowSeconds: 60 })[0];
  check('幅 60 秒でも、山は盛り上がりの真ん中（150〜158 秒）に置く', top.time >= 150 && top.time <= 158, String(top.time));
}

// ---- グラフを押した所の始まり ----
{
  const score = new Float32Array(100);
  for (let i = 30; i <= 50; i++) score[i] = (i - 30) / 20; // 30 秒からだんだん強くなって 50 秒で山
  const start = P.riseStart(score, 50);
  check('山を押すと、山の 6 割の所まで手前へ（42 秒）', start === 42, String(start));
  check('最大 8 秒手前まで', P.riseStart(score, 50, 10, 3) === 47);
  check('反応の無い所を押したら、そのまま', P.riseStart(new Float32Array(100), 20) === 20);
  check('押した所より先へは行かない', P.riseStart(score, 35) <= 35);
}

// ---- 設定 ----
{
  const s = P.sanitizeSettings({ weights: { chat: 9, laugh: -1, talk: 'a' }, windowSeconds: 1, mergeSeconds: 9999, count: 0, laughWords: ['a', 3], ignoreStampOnly: 'x' });
  eq('重みは 0〜3・数でないものは既定', s.weights, { chat: 3, laugh: 0, talk: 0.5, reaction: 2 });
  check('秒数と件数は範囲に収める', s.windowSeconds === 5 && s.mergeSeconds === 600 && s.count === 1);
  eq('言葉の列は文字だけ', s.laughWords, ['a']);
  check('壊れた値は既定に戻す', s.ignoreStampOnly === true && P.sanitizeSettings(null).count === S.count);
  eq('言葉を改行・読点で分け、同じものは 1 つに', P.splitWords('草\nｗｗ、草,lol\n\n'), ['草', 'ｗｗ', 'lol']);
}

// ---- PeakHub の設定 ----
{
  const peakhub = {
    chatKeywords: ['草', 'ｗ'],
    ngWords: ['こん'],
    subtitleKeywords: ['[笑い]'],
    weights: [1, 3, 0.5, 2],
    rankCount: 15,
    mergeSeconds: 180,
    seekOffset: 13,
    volume: 80,
    speed: 1.5,
    quality: '1080',
    graphWindowSeconds: 60,
    excludeMemberStamps: false,
    settingsSchemaVersion: 510,
  };
  const s = P.fromPeakHubSettings(JSON.stringify(peakhub), T);
  eq('重みは「チャット件数・チャット笑い・字幕トーク密度・字幕リアクション」の順', s.weights, { chat: 1, laugh: 3, talk: 0.5, reaction: 2 });
  check('件数・統合・オフセット・移動集計幅', s.count === 15 && s.mergeSeconds === 180 && s.offsetSeconds === 13 && s.windowSeconds === 60);
  check('言葉の列（笑い・NG・字幕リアクション）', s.laughWords.join() === '草,ｗ' && s.ngWords.join() === 'こん' && s.reactionWords.join() === '[笑い]');
  check('スタンプ・音量・速さ', s.ignoreStampOnly === false && s.volume === 80 && s.playbackRate === 1.5);
  const partial = P.fromPeakHubSettings({ rankCount: 5 }, T);
  check('無い項目は、いまの設定のまま', partial.count === 5 && partial.mergeSeconds === T.mergeSeconds && partial.laughWords === T.laughWords || (partial.count === 5 && partial.laughWords.join() === T.laughWords.join()));
  check('PeakHub の設定でないファイルは読まない', P.fromPeakHubSettings('{"foo":1}', T) === null && P.fromPeakHubSettings('{壊れた', T) === null);
  // settings.json の chatKeywords は 37 件だが、「👏」が 2 回入っているので 1 つにしてある。
  check('既定値は PeakHub ver510 の settings.json と同じ', S.count === 15 && S.mergeSeconds === 180 && S.offsetSeconds === 13 && S.windowSeconds === 60 && S.weights.laugh === 3 && S.laughWords.length === 36 && S.ngWords.length === 24 && S.reactionWords.length === 6 && S.playbackRate === 1.5);
}

// ---- チャットの検索・再生位置 ----
{
  const msgs = [
    { time: 10, author: 'あお', text: 'ナイス' },
    { time: 20, author: 'みどり', text: '草 ナイス' },
    { time: 30, author: 'あお', text: 'おつ' },
  ];
  eq('探す（空白で区切ると全部を含むもの）', P.searchChat(msgs, '草 ナイス').map((m) => m.time), [20]);
  eq('名前でも探せる', P.searchChat(msgs, 'あお').map((m) => m.time), [10, 30]);
  eq('再生位置の近くの発言（前 20 秒〜後 2 秒）', P.chatAround(msgs, 30).map((m) => m.time), [10, 20, 30]);
}

let failed = 0;
for (const r of results) {
  if (!r.ok) failed += 1;
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${!r.ok && r.detail ? `  :: ${r.detail}` : ''}`);
}
console.log(`\n${results.length - failed} / ${results.length} 件が通りました。`);
process.exit(failed ? 1 : 0);
