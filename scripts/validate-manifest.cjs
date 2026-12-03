// Forge 공식 manifest 검증기(@forge/manifest) — `forge lint`는 로그인이 필요해 계정 전 대체 검사로 쓴다.
require('@forge/manifest').validate(false, `${process.cwd()}/manifest.yml`).then((r) => {
  for (const e of r.errors ?? []) console.error(`manifest: ${e.message}`);
  console.log(`manifest valid: ${r.success}`);
  process.exit(r.success ? 0 : 1);
});
