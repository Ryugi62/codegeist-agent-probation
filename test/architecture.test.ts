import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const LAYERS = ['domain', 'application', 'adapters', 'infrastructure'] as const;
const root = new URL('../src/', import.meta.url).pathname;
const importsOf = (layer: string) => readdirSync(join(root, layer)).filter(f => f.endsWith('.ts')).flatMap(f =>
  [...readFileSync(join(root, layer, f), 'utf8').matchAll(/from\s+'([^']+)'/g)].map(m => ({ file: `${layer}/${f}`, spec: m[1] })));

test('구조: 역방향 import 0 · domain·application·adapters에 @forge import 0', () => {
  const bad: string[] = [];
  LAYERS.forEach((layer, i) => {
    for (const { file, spec } of importsOf(layer)) {
      const target = LAYERS.findIndex(l => spec.includes(`/${l}/`) || spec.startsWith(`../${l}`));
      if (target > i) bad.push(`${file} → ${spec}`);
      if (layer !== 'infrastructure' && spec.startsWith('@forge')) bad.push(`${file} → ${spec}`);
      if (layer === 'domain' && !spec.startsWith('.')) bad.push(`${file} → ${spec}`);
    }
  });
  assert.deepEqual(bad, []);
});

test('manifest: 모든 handler index.<이름>이 src/index.ts에서 export된다', () => {
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  const handlers = [...manifest.matchAll(/handler:\s*index\.(\w+)/g)].map(m => m[1]);
  const index = readFileSync(join(root, 'index.ts'), 'utf8');
  const exported = new Set([...index.matchAll(/export\s*\{([^}]+)\}/g)].flatMap(m => m[1].split(',').map(s => s.trim())));
  assert.ok(handlers.length >= 4);
  assert.deepEqual(handlers.filter(h => !exported.has(h)), []);
});

// 89c5736 회귀: 미리보기(static/approval/src)는 tsc 밖이라 makeHandlers 인자 변경을 놓쳤다(e2e 6건 실패).
// 모든 호출처는 승인 권한(access)과 에이전트 등록부(registry)를 넘겨야 한다 — 빠지면 승인 권한 검사가 우회된다.
test('makeHandlers 호출처는 전부 access·registry 3인자 (미리보기 포함)', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const files = ['src/infrastructure', 'static/approval/src'].flatMap(d => readdirSync(d).filter(f => f.endsWith('.ts')).map(f => join(d, f)));
  const bad = files.filter(f => /makeHandlers\(\s*\w+\s*\)/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(bad, []);
});
