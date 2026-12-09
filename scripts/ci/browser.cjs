'use strict';
const fs = require('node:fs');
const {fork, spawn} = require('node:child_process');
const {once} = require('node:events');
const assert = require('node:assert/strict');
const C = require('./common.cjs');
const {prepareBrowser} = require('./browser-ready.cjs');

const smokeFixtures = ['embedded-ui', 'workflow', 'bundle', 'startup', 'question-guard'];
const adapterFixtures = new Set([
  'ameqp', 'baishi', 'bolexue', 'dameijia', 'dcesa', 'dongni', 'eiduo', 'hanhan',
  'jzsmartedu', 'kaow', 'qiguang', 'qitian', 'qiwang', 'taowei', 'txdat', 'willclass',
  'xiangshangxue', 'xiaoleyouyue', 'xiaoxianai', 'xinjiaoyu', 'xkw-cloud', 'youfen',
  'yuandingbang', 'yunhen'
]);

function affectedAdapter(files) {
  const adapters = new Set(files.map(file => /^src\/adapters\/([a-z0-9-]+)\/[^/]+\.js$/.exec(file)?.[1]).filter(Boolean));
  if (adapters.size !== 1) return null;
  const [adapter] = adapters;
  if (!adapterFixtures.has(adapter)) return null;
  const adapterPath = new RegExp('^src/adapters/' + adapter + '/[^/]+\\.js$');
  const testPath = new RegExp('^tests/' + adapter + '(?:-[a-z0-9-]+)?\\.test\\.js$');
  return files.every(file => adapterPath.test(file) || testPath.test(file)) ? adapter : null;
}

function belongsTo(fixture, name) {
  return fixture === name || fixture.startsWith(name + '-');
}

function scopedFixtures(fixtures, adapter) {
  if (!adapterFixtures.has(adapter) || !smokeFixtures.every(fixture => fixtures.includes(fixture))) return fixtures;
  if (!fixtures.some(fixture => belongsTo(fixture, adapter))) return fixtures;
  return fixtures.filter(fixture => [adapter, ...smokeFixtures].some(name => belongsTo(fixture, name)));
}

function fixtureGroups(fixtures, includesDescendants) {
  const groups = includesDescendants
    ? fixtures.filter(name => !fixtures.some(parent => name.startsWith(parent + '-')))
    : fixtures;
  return groups;
}

function runBrowser(name) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/verify-browser.cjs', '--fixture=' + name], {
      env: C.projectEnv(), stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-4000); });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code !== 0) {
        reject(new Error('Browser group ' + name + ' failed (exit ' + code + ', signal ' + signal + '): ' + stderr));
        return;
      }
      try {
        const report = JSON.parse(stdout);
        assert.equal(report.passed, true);
        assert.ok(report.results.length > 0);
        resolve(report.results);
      } catch (error) {
        reject(new Error('Invalid browser report for ' + name, {cause: error}));
      }
    });
  });
}

function startBrowserWorker() {
  const child = fork('scripts/verify-browser.cjs', ['--ci-browser-worker'], {
    env: C.projectEnv(), stdio: ['ignore', 'ignore', 'pipe', 'ipc']
  });
  let stderr = '';
  child.stderr.on('data', data => { stderr = (stderr + data).slice(-4000); });
  const exited = new Promise(resolve => {
    child.once('exit', (code, signal) => resolve({code, signal}));
    child.once('error', error => resolve({error}));
  });
  function exitError({code, signal, error}) {
    return error ?? new Error('Chromium worker exited (code ' + code + ', signal ' + signal + '): ' + stderr);
  }
  return {
    async run(name) {
      const report = once(child, 'message');
      child.send(name);
      const [results] = await Promise.race([report, exited.then(outcome => {
        throw new Error('Browser group ' + name + ' failed: ' + exitError(outcome).message);
      })]);
      assert.ok(Array.isArray(results) && results.length > 0, 'Browser group ' + name + ' must report its cases');
      return results;
    },
    async close() {
      if (child.connected) child.disconnect();
      const outcome = await exited;
      if (outcome.code !== 0) throw exitError(outcome);
    }
  };
}

async function runGroups(groups, useWorker) {
  const results = [];
  let next = 0, failure;
  async function worker() {
    const browser = useWorker ? startBrowserWorker() : null;
    try {
      while (next < groups.length && !failure) {
        const name = groups[next++];
        const started = performance.now();
        const cases = await (browser ? browser.run(name) : runBrowser(name));
        results.push(...cases);
        console.log('Browser group ' + name + ': ' + cases.length + ' cases passed in ' +
          ((performance.now() - started) / 1000).toFixed(1) + 's');
      }
    } catch (error) {
      failure ??= error;
    } finally {
      try { await browser?.close(); } catch (error) { failure ??= error; }
    }
  }
  await Promise.all([worker(), worker()]);
  if (failure) throw failure;
  return results;
}

async function main() {
  const source = prepareBrowser('scripts/verify-browser.cjs');
  const literal = source.match(/const fixtures = (\[[\s\S]*?\])\s*\.filter/)?.[1];
  assert.ok(literal, 'Browser fixture matrix is required');
  assert.match(literal.replace(/'[a-z0-9-]+'/g, ''), /^[\s,\[\]]+$/);
  const fixtures = [...literal.matchAll(/'([a-z0-9-]+)'/g)].map(match => match[1]);
  assert.ok(fixtures.length > 0, 'Browser fixture matrix must have cases');
  assert.equal(new Set(fixtures).size, fixtures.length, 'Fixture names must be unique');

  const adapter = process.argv.find(arg => arg.startsWith('--adapter='))?.slice('--adapter='.length);
  const selected = scopedFixtures(fixtures, adapter);
  const scope = selected === fixtures ? 'full' : 'adapter';
  const groups = fixtureGroups(selected, source.includes('fixture.startsWith(selected'));
  console.log('Browser acceptance scope: ' + (scope === 'full' ? 'full matrix' : adapter) + ' (' +
    selected.length + '/' + fixtures.length + ' fixtures)');
  const results = await runGroups(groups, source.includes("'--ci-browser-worker'"));
  assert.deepEqual([...new Set(results.map(row => row.fixture))].sort(), [...selected].sort(),
    'All selected fixtures must be covered');
  const keys = results.map(row => JSON.stringify([row.fixture, row.width, row.theme, row.touch]));
  assert.equal(new Set(keys).size, keys.length, 'Browser cases must not overlap');
  assert.ok(results.every(row => row.passed === true));
  fs.mkdirSync('ci-output', {recursive: true});
  fs.writeFileSync('ci-output/browser-results.json', JSON.stringify({
    passed: true, scope, fixtures: selected.length, totalFixtures: fixtures.length, results
  }));
  console.log('Browser acceptance passed: ' + selected.length + ' fixtures, ' + results.length + ' cases');
}

if (require.main === module) C.cli(main);
module.exports = {affectedAdapter, scopedFixtures};
