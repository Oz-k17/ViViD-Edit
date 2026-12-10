/**
 * ピーク探し（src/peak/）の計算を、ブラウザ無しで確かめる。
 *
 *   npm run test:peak
 *
 * 本体の selftest（scripts/model-selftest.mjs）とは分けてある。このフォルダを消せば、これも一緒に消える。
 */
const P = await import('./model.ts');

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok, detail });
const eq = (name, got, want) =>
  check(name, JSON.stringify(got) === JSON.stringify(want), `得たもの ${JSON.stringify(got)} / 欲しいもの ${JSON.stringify(want)}`);

// ---- チャットを本文まで読む ----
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
  const cd = JSON.stringify([{ time_in_seconds: 5, author: { name: 'x' }, message: 'lol' }]);
  eq('chat-downloader: 時刻・名前・本文', P.parseChat(cd), [{ time: 5, author: 'x', text: 'lol' }]);
  eq('JSON Lines も読める', P.parseChat('{"time_in_seconds": 1, "message": "a"}\n{"time_in_seconds": 2, "message": "b"}').map((m) => m.text), ['a', 'b']);
  eq('テキスト: [時:分:秒] 名前: 本文', P.parseChat('[0:01:05] あお: こんにちは\n[1:02:03] 草\n関係ない行'), [
    { time: 65, author: 'あお', text: 'こんにちは' },
    { time: 3723, author: '', text: '草' },
  ]);
  eq('読めないものは空', P.parseChat('なにもない'), []);
}

// ---- 笑い・スタンプ・数えない言葉 ----
{
  const words = P.DEFAULT_LAUGH_WORDS;
  check('「草」は笑い', P.isLaugh('それは草', words));
  check('「ｗｗ」「www」は笑い', P.isLaugh('いいねｗｗ', words) && P.isLaugh('www', words));
  check('「w」1 つだけ・英単語の中の w は笑いにしない', !P.isLaugh('wow', words) && !P.isLaugh('new world', words));
  check('笑いの言葉が無い発言は笑いにしない', !P.isLaugh('こんばんは', words));
  check('スタンプだけの発言', P.isStampOnly(':kusa: :kusa:') && P.isStampOnly('😂😂') && !P.isStampOnly(':kusa: 草') && !P.isStampOnly(''));
  const msgs = [
    { time: 1, author: '', text: '草' },
    { time: 2, author: '', text: ':stamp:' },
    { time: 3, author: '', text: '宣伝です http://x' },
  ];
  eq('数えない言葉・スタンプだけの発言を外す', P.countedChat(msgs, { ngWords: ['http'], ignoreStampOnly: true }).map((m) => m.time), [1]);
  eq('スタンプを数える設定なら残す', P.countedChat(msgs, { ngWords: ['http'], ignoreStampOnly: false }).map((m) => m.time), [1, 2]);
}

// ---- 笑いの信号 ----
{
  const n = 600;
  const base = Array.from({ length: 40 }, (_, i) => ({ time: i * 15, author: '', text: 'こんにちは' }));
  const burst = Array.from({ length: 8 }, (_, i) => ({ time: 300 + i * 0.7, author: '', text: i % 2 ? '草' : 'ｗｗｗ' }));
  const settings = { ...P.DEFAULT_PEAK_SETTINGS };
  const laugh = P.laughSignal([...base, ...burst].sort((a, b) => a.time - b.time), n, settings);
  check('笑いが続いた所で、笑いの信号が立つ', laugh.key === 'laugh' && laugh.strength[303] >= 1 && laugh.strength[100] < 1, `${laugh.strength[303]} ${laugh.strength[100]}`);
  const ng = P.laughSignal([...base, ...burst], n, { ...settings, ngWords: ['草', 'ｗ'] });
  check('数えない言葉にした笑いは数えない', ng.strength[303] < 1);
  const chat = P.filteredChatSignal([...base, ...burst], n, settings);
  check('チャットの数え直しは、名前を chat のままにする', chat.key === 'chat' && chat.strength[303] >= 1);
}

// ---- 重み ----
{
  const sig = (key, v) => ({ key, strength: Float32Array.from([v, v]) });
  const out = P.weighSignals([sig('loud', 1), sig('chat', 1), sig('laugh', 1)], { loud: 0, chat: 2 });
  eq('重み 0 の信号は外し、ほかは重みを掛ける（無ければ 1）', out.map((s) => [s.key, s.strength[0]]), [['chat', 2], ['laugh', 1]]);
}

// ---- 設定 ----
{
  const s = P.sanitizeSettings({ weights: { loud: 5, chat: -1, x: 'a' }, count: 99, laughWords: ['a', 3], ngWords: 'x', ignoreStampOnly: 'yes' });
  eq('重みは 0〜2 に収める・数でないものは捨てる', s.weights, { loud: 2, chat: 0 });
  check('候補の数は 3〜15 に収める', s.count === 15 && P.sanitizeSettings({ count: 1 }).count === 3);
  eq('言葉の列は文字だけ', s.laughWords, ['a']);
  check('壊れた値は既定に戻す', s.ngWords.length === 0 && s.ignoreStampOnly === true && P.sanitizeSettings(null).count === 5);
  eq('言葉を改行・読点で分け、同じものは 1 つに', P.splitWords('草\nｗｗ、草,lol\n\n'), ['草', 'ｗｗ', 'lol']);
}

// ---- グラフ・始まり・検索 ----
{
  const n = 100;
  const a = new Float32Array(n);
  for (let i = 40; i < 50; i++) a[i] = 3;
  const curves = P.signalCurves([{ key: 'loud', strength: a }], 10);
  eq('グラフの線は区間の最大で、0〜1', Array.from(curves[0].values), [0, 0, 0, 0, 1, 0, 0, 0, 0, 0]);

  const rise = new Float32Array(n);
  for (let i = 30; i < 50; i++) rise[i] = 0.4 + (i - 30) * 0.13; // 30 秒からだんだん強くなって 49 秒で山
  const signals = [{ key: 'loud', strength: rise }];
  const start = P.riseStart(signals, 48);
  check('山の近くを押すと、盛り上がりの始まりへさかのぼる（8 秒まで）', start === 40, String(start));
  check('さかのぼりは 8 秒より手前へは行かない', P.riseStart(signals, 48, 15, 3) === 45);
  check('反応が無い所を押したら、そのまま', P.riseStart([{ key: 'loud', strength: new Float32Array(n) }], 20) === 20);

  const msgs = [
    { time: 10, author: 'あお', text: 'ナイス' },
    { time: 20, author: 'みどり', text: '草 ナイス' },
    { time: 30, author: 'あお', text: 'おつ' },
  ];
  eq('チャットを探す（空白で区切ると全部を含むもの）', P.searchChat(msgs, '草 ナイス').map((m) => m.time), [20]);
  eq('名前でも探せる', P.searchChat(msgs, 'あお').map((m) => m.time), [10, 30]);
  eq('空の検索は何も返さない', P.searchChat(msgs, '  '), []);
  eq('再生位置の近くの発言（前 20 秒〜後 2 秒）', P.chatAround(msgs, 30).map((m) => m.time), [10, 20, 30]);
  eq('再生位置より先の発言は出さない', P.chatAround(msgs, 15).map((m) => m.time), [10]);
}

let failed = 0;
for (const r of results) {
  if (!r.ok) failed += 1;
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${!r.ok && r.detail ? `  :: ${r.detail}` : ''}`);
}
console.log(`\n${results.length - failed} / ${results.length} 件が通りました。`);
process.exit(failed ? 1 : 0);
