import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { resolve, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { execPath, env } from 'node:process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');
const staleRoots = ['.clinerules', 'sonar.md', 'implementation_plan.md',
  'CHANGELOG.md', 'CONTRIBUTING.md', 'main.py',
  // docs/ was archived upstream; Enduring-Tenacity-Forge tracks its build plan,
  // engine protocol and architecture notes there deliberately.
  'scripts/buildFromSeed.ts', 'scripts/calibrate.cjs', 'scripts/fetchBulkPool.ts',
  'scripts/known_decks.json', 'scripts/playtestDeck.ts'];
function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = resolve(dir, entry.name);
    assert.equal(entry.isSymbolicLink(), false, `No symlink in payload: ${path}`);
    return entry.isDirectory() ? files(path) : [path];
  });
}

test('local agent workspace is ignored and no planning/history remains tracked', () => {
  const ignored = execFileSync('git', ['check-ignore', '--no-index', '--',
    '.hermes/plans/future.md', '.hermes/archive/example.txt'], { cwd: root, encoding: 'utf8' });
  assert.equal(ignored.trim().split(/\r?\n/).length, 2);
  for (const path of staleRoots) {
    assert.equal(existsSync(resolve(root, path)), false, `Archive ${path}`);
  }
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0').filter(Boolean);
  assert.equal(tracked.some(path => path.startsWith('.hermes/')), false);
  for (const stale of staleRoots) {
    assert.equal(tracked.some(path => path === stale || path.startsWith(stale + '/')), false,
      `Untrack ${stale}`);
  }
});

test('only supported maintenance tooling and direct dependencies remain', () => {
  assert.deepEqual(readdirSync(resolve(root, 'scripts')).sort(), [
    'DeckBuilderLauncher.psm1', 'Setup-EnduringTenacity.ps1', 'Start-DeckBuilder.ps1',
    'benchmark-generation.ts', 'benchmark-promotion.ts', 'buildForgeEditionMap.ts',
    'calibrate-evaluator.ts', 'cardIndex.ts', 'championship.ts', 'combos.ts',
    'consensus-build.ts', 'fixtures', 'forge-ai-hints.ts', 'generate.ts', 'harvestCombos.ts',
    'refreshMetaSnapshot.ts', 'regress.ts', 'score-deck.ts', 'validate-fitness.ts',
  ]);
  assert.deepEqual(readdirSync(resolve(root, 'scripts/fixtures')), ['generation.ts']);
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  for (const name of ['js-yaml', '@types/js-yaml']) {
    assert.equal(Object.hasOwn(pkg.devDependencies, name), false, `Remove unused direct dependency ${name}`);
  }
  assert.equal(pkg.scripts['refresh-meta'], 'tsx scripts/refreshMetaSnapshot.ts');
  assert.equal(pkg.scripts['engine:forge-editions'], 'tsx scripts/buildForgeEditionMap.ts');
  assert.equal(pkg.scripts['refresh-gauntlet'], 'tsx scripts/refreshMetaSnapshot.ts --gauntlet-only');
  assert.equal(pkg.scripts.generate, 'tsx scripts/generate.ts');
  assert.equal(pkg.scripts.championship, 'tsx scripts/championship.ts');
  assert.equal(pkg.scripts['benchmark:generation'], 'tsx scripts/benchmark-generation.ts');
  assert.equal(pkg.scripts['benchmark:promotion'], 'tsx scripts/benchmark-promotion.ts');
});

test('one-shot setup pins every download and ships the engine bridge', () => {
  const cmd = readFileSync(resolve(root, 'Setup and Play.cmd'), 'utf8');
  assert.match(cmd, /Setup-EnduringTenacity\.ps1/);
  assert.match(cmd, /\r\n/, 'Setup and Play.cmd must use CRLF line endings');
  const ps = readFileSync(resolve(root, 'scripts/Setup-EnduringTenacity.ps1'), 'utf8');
  const shas = ps.match(/\b[0-9a-f]{64}\b/g) ?? [];
  assert.ok(shas.length >= 4, 'Every runtime download needs a pinned SHA-256');
  assert.match(ps, /forge-bridge\.jar/);
  assert.ok(readdirSync(resolve(root, 'bridges/forge-bridge/dist')).includes('forge-bridge.jar'));
});

test('payload gate rejects non-hashed debug assets', () => {
  const runGate = () => {
    const childEnv = { ...env };
    // An inherited node:test context makes nested --test skip all files with exit 0.
    delete childEnv.NODE_TEST_CONTEXT;
    return spawnSync(execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=^production payload',
      fileURLToPath(import.meta.url)], { cwd: root, env: childEnv, encoding: 'utf8', timeout: 10_000 });
  };
  const positive = runGate();
  assert.ifError(positive.error);
  assert.equal(positive.status, 0, positive.stdout + positive.stderr);
  assert.match(positive.stdout, /^# pass 1$/m);
  assert.match(positive.stdout, /^ok \d+ - production payload contains only runtime assets and the license$/m);
  const marker = resolve(dist, 'assets/debug.js');
  writeFileSync(marker, 'export {};\n', { flag: 'wx' });
  try {
    const negative = runGate();
    assert.ifError(negative.error);
    assert.notEqual(negative.status, 0, 'Non-hashed debug.js must fail the payload gate');
    assert.match(negative.stdout + negative.stderr, /Unexpected deployment file: assets\/debug\.js/);
  } finally {
    unlinkSync(marker);
  }
});

test('production payload contains only runtime assets and the license', () => {
  assert.ok(existsSync(dist), 'Run npm run build first');
  const required = ['index.html', 'manifest.webmanifest', 'sw.js', 'LICENSE',
    'icons/icon-192.png', 'icons/icon-512.png'];
  // Self-hosted brand assets: favicons, the header mark, and the two OFL fonts with their licenses.
  const brandAssets = ['favicon.ico', 'icons/icon-16.png', 'icons/icon-32.png', 'icons/icon-48.png',
    'icons/icon-180.png', 'icons/mark-96.png', 'fonts/Inter.ttf', 'fonts/Cinzel.ttf',
    'fonts/OFL-Inter.txt', 'fonts/OFL-Cinzel.txt'];
  const names = files(dist).map(path => relative(dist, path).replaceAll('\\', '/'));
  for (const path of required) assert.ok(names.includes(path), `Missing ${path}`);
  for (const path of names) {
    assert.ok(required.includes(path) || brandAssets.includes(path) || /^assets\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\.(js|css)$/.test(path),
      `Unexpected deployment file: ${path}`);
  }
  assert.ok(names.some(path => /^assets\/.+\.js$/.test(path)), 'Missing compiled JavaScript');
  assert.ok(names.some(path => /^assets\/.+\.css$/.test(path)), 'Missing compiled CSS');
  assert.deepEqual(readFileSync(resolve(dist, 'LICENSE')), readFileSync(resolve(root, 'LICENSE')));
  const manifest = JSON.parse(readFileSync(resolve(dist, 'manifest.webmanifest'), 'utf8'));
  for (const size of [192, 512]) {
    const entry = manifest.icons.find(icon => icon.sizes === `${size}x${size}`);
    assert.ok(entry, `Missing manifest entry ${size}`);
    assert.equal(entry.src, `/icons/icon-${size}.png`);
    const png = readFileSync(resolve(dist, entry.src.slice(1)));
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
  const html = readFileSync(resolve(dist, 'index.html'), 'utf8');
  for (const match of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
    const url = match[1];
    if (/^(?:https?:|data:)/.test(url)) continue;
    const target = resolve(dist, url.replace(/^\//, '').split(/[?#]/)[0]);
    assert.ok(target.startsWith(dist + '/') || target.startsWith(dist + '\\'));
    assert.ok(existsSync(target), `Broken entrypoint reference: ${url}`);
  }
});
