/**
 * ピーク探し（PeakHub の考え方を取り込んだもの）。
 *
 * おまかせ下書きに、差し込み口（components/editor/draftExtensions.ts）から足す:
 * - チャットの本文を読んで「笑い」の信号を足し、数えない言葉・スタンプだけの発言をチャットの数から外す
 * - 信号ごとの重みと、候補の数
 * - 反応グラフ・再生に合わせて流れるチャット・チャットの検索
 *
 * 切り離すときは README.md を見る（このフォルダを消して、main.tsx の読み込みの 1 行を消す）。
 */
import { registerDraftExtension } from '../components/editor/draftExtensions';
import { registerSignalLabel } from '../model/candidates';
import { messagesOf } from './chatCache';
import { LAUGH_KEY, filteredChatSignal, laughSignal, weighSignals } from './model';
import { PeakPanel } from './PeakPanel';
import { peakStore } from './store';
import './peak.css';

registerSignalLabel(LAUGH_KEY, 'チャットで笑い');

registerDraftExtension({
  id: 'peak',
  transformSignals: (signals, context) => {
    const settings = peakStore.get();
    let out = signals;
    const messages = messagesOf(context.chatText);
    if (messages.length > 0 && context.seconds > 0) {
      // 本体のチャットの信号は全部の発言を数えている。数えない発言を外したものに置き換え、笑いを足す。
      out = out.filter((s) => s.key !== 'chat');
      out.push(filteredChatSignal(messages, context.seconds, settings), laughSignal(messages, context.seconds, settings));
    }
    return weighSignals(out, settings.weights);
  },
  candidateCount: () => peakStore.get().count,
  Panel: PeakPanel,
  subscribe: peakStore.subscribe,
});
