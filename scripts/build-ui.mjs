// 승인 화면 번들 — dist/(Forge resource, bridge) · preview/(로컬 미리보기, 메모리 포트). esbuild 1회.
import { build } from 'esbuild';
import { cpSync, mkdirSync } from 'node:fs';
const ui = 'static/approval';
for (const [entry, out, html] of [['main.ts', 'dist', 'index.html'], ['preview.ts', 'preview', 'preview.html']]) {
  mkdirSync(`${ui}/${out}`, { recursive: true });
  await build({ entryPoints: [`${ui}/src/${entry}`], bundle: true, format: 'esm', target: 'es2022', minify: out === 'dist',
    outfile: `${ui}/${out}/${entry.replace('.ts', '.js')}`, logLevel: 'warning' });
  cpSync(`${ui}/styles.css`, `${ui}/${out}/styles.css`);
  cpSync(`${ui}/${html}`, `${ui}/${out}/index.html`);
}
console.log('ui built: dist/ preview/');
