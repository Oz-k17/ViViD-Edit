/**
 * チャットのファイルを読んだ結果を、1 つだけ覚えておく。
 * 3 時間の配信なら数万件あり、信号を作るたび・描くたびに読み直すと重い。
 */
import { parseChat, type ChatMessage } from './model';

let lastText: string | null = null;
let lastMessages: ChatMessage[] = [];

export function messagesOf(text: string | null): ChatMessage[] {
  if (!text) return [];
  if (text !== lastText) {
    lastText = text;
    lastMessages = parseChat(text);
  }
  return lastMessages;
}
