import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { classicScript, singleFileOutput } from '../vite-shared';

/**
 * ピーク探しのアプリのビルド設定。
 *
 * ViViD Edit とは別のページ（docs/peak/）として配る。ファイルを直接開いても動くよう、本体やラボと同じく 1 ファイルにまとめる。
 * 計算の一部（信号の数え方・候補リストの形）を本体の src/ から借りるので、開発サーバにはリポジトリの根を許しておく。
 */
export default defineConfig({
  plugins: [react(), classicScript()],
  base: './',
  server: { fs: { allow: ['..'] } },
  build: {
    modulePreload: false,
    rollupOptions: { output: singleFileOutput },
  },
});
