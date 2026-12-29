/**
 * チャットで編集を頼む: Claude に頼みとタイムラインを渡し、操作の計画（JSON）を受け取る（model/chatEdit.ts）。
 *
 * 使う人の API キーを、この端末の中（localStorage）だけに置き、ブラウザから直接 Anthropic へ送る
 * （NAS やほかのサーバーを通さない）。SDK は使うときだけ読み込む（アプリの最初の読み込みを重くしない）。
 */

import { PLAN_SCHEMA, PLAN_SYSTEM, parsePlan, type ChatPlan } from '../model/chatEdit';

const KEY_STORE = 'vivid.anthropicKey';
export const CHAT_MODEL = 'claude-opus-5-5';

export function savedApiKey(): string {
  try {
    return localStorage.getItem(KEY_STORE) ?? '';
  } catch {
    return '';
  }
}

export function saveApiKey(key: string): void {
  try {
    if (key) localStorage.setItem(KEY_STORE, key);
    else localStorage.removeItem(KEY_STORE);
  } catch {
    /* 覚えられなくても、このときは使える */
  }
}

/** 決まった形（JSON スキーマ）で返事をもらう。失敗は、分かる言葉で投げる。 */
export async function askJson(
  apiKey: string,
  ask: { system: string; schema: unknown; content: string; effort: 'low' | 'medium' | 'high' },
): Promise<string> {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  // 使う人が自分で入れたキーを、その人の端末から使うので、ブラウザからの呼び出しを許す。
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  try {
    const response = await client.beta.messages.create({
      model: CHAT_MODEL,
      max_tokens: 16000,
      output_config: { effort: ask.effort, format: { type: 'json_schema', schema: ask.schema as { [key: string]: unknown } } },
      // 安全のための判定で断られたときは、サーバー側で別のモデルに任せる。
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: ask.system,
      messages: [{ role: 'user', content: ask.content }],
    });
    if (response.stop_reason === 'refusal') throw new Error('この頼みは受け付けられませんでした。言い方を変えてみてください');
    if (response.stop_reason === 'max_tokens') throw new Error('返事が長すぎて途中で切れました。頼みを小さく分けてください');
    return response.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) throw new Error('API キーが正しくありません（設定し直してください）');
    if (error instanceof Anthropic.PermissionDeniedError) throw new Error('この API キーでは、このモデルを使えません');
    if (error instanceof Anthropic.RateLimitError) throw new Error('混み合っています。少し待ってから、もう一度送ってください');
    if (error instanceof Anthropic.APIConnectionError) throw new Error('Anthropic につながりませんでした（ネットにつながっているか確かめてください）');
    if (error instanceof Anthropic.APIError) throw new Error(`頼みを送れませんでした（${error.status ?? ''} ${error.message}）`);
    throw error;
  }
}

/** 頼みを計画にする。決まった操作に直すだけなので、考える量は少なめ（速く・安く）。 */
export async function requestPlan(apiKey: string, request: string, timeline: string): Promise<ChatPlan> {
  return parsePlan(await askJson(apiKey, { system: PLAN_SYSTEM, schema: PLAN_SCHEMA, content: `タイムライン:\n${timeline}\n\n頼み: ${request}`, effort: 'low' }));
}
