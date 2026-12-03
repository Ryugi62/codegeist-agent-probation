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
