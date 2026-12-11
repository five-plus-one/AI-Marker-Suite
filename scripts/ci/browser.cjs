'use strict';
const fs = require('node:fs');
const {fork, spawn} = require('node:child_process');
const assert = require('node:assert/strict');
const C = require('./common.cjs');
const {prepareBrowser} = require('./browser-ready.cjs');
const {belongsTo, targetedFixtures, orderFixtures, detectBrowserJobs} = require('./browser-policy.cjs');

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

function startBrowserWorker(exact) {
  const args = exact ? ['--ci-browser-worker', '--ci-browser-exact'] : ['--ci-browser-worker'];
  const child = fork('scripts/verify-browser.cjs', args, {
    env: C.projectEnv(), stdio: ['ignore', 'ignore', 'pipe', 'ipc']
  });
  const pending = new Map();
  let stderr = '', nextId = 0, terminalError;
  child.stderr.on('data', data => { stderr = (stderr + data).slice(-4000); });
  const exited = new Promise(resolve => {
    child.once('exit', (code, signal) => resolve({code, signal}));
    child.once('error', error => resolve({error}));
  });
  function exitError({code, signal, error}) {
    return error ?? new Error('Chromium worker exited (code ' + code + ', signal ' + signal + '): ' + stderr);
  }
  exited.then(outcome => {
    terminalError = exitError(outcome);
    for (const {reject} of pending.values()) reject(terminalError);
    pending.clear();
  });
  child.on('message', reply => {
    const id = exact ? reply.id : pending.keys().next().value;
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    if (exact && reply.error) request.reject(Error('Browser fixture ' + request.name + ': ' + reply.error));
    else request.resolve(exact ? reply.results : reply);
  });
  return {
    async run(name) {
      if (terminalError) throw terminalError;
      const id = nextId++;
      const results = await new Promise((resolve, reject) => {
        pending.set(id, {name, resolve, reject});
        child.send(exact ? {id, fixture: name} : name, error => {
          if (!error) return;
          pending.delete(id);
          reject(error);
        });
      });
      assert.ok(Array.isArray(results) && results.length > 0, 'Browser group ' + name + ' must report its cases');
      if (exact) assert.ok(results.every(row => row.fixture === name), 'Browser fixture ' + name + ' returned a different fixture');
      return results;
    },
    async close() {
      if (child.connected) child.disconnect();
      const outcome = await exited;
      if (outcome.code !== 0) throw exitError(outcome);
    }
  };
}

async function runGroups(groups, useWorker, exact, initialCapacity) {
  const results = [];
  const timings = {};
  const maximum = initialCapacity.maximum;
  const workers = useWorker ? Array.from({length: exact ? 1 : maximum},
    () => startBrowserWorker(exact)) : [];
  const active = new Map();
  let next = 0, failure, peakJobs = 0, capacity = initialCapacity;
  async function runFixture(name, browser) {
    try {
      const started = performance.now();
      const cases = await (browser ? browser.run(name) : runBrowser(name));
      results.push(...cases);
      const seconds = Number(((performance.now() - started) / 1000).toFixed(1));
      timings[name] = {cases: cases.length, seconds};
      console.log('Browser group ' + name + ': ' + cases.length + ' cases passed in ' + seconds + 's');
    } catch (error) {
      failure ??= error;
    }
  }
  try {
    while (active.size || (next < groups.length && !failure)) {
      for (let lane = 0; lane < capacity.jobs && active.size < capacity.jobs && next < groups.length && !failure; lane++) {
        if (active.has(lane)) continue;
        const browser = useWorker ? workers[lane % workers.length] : null;
        const task = runFixture(groups[next++], browser).finally(() => active.delete(lane));
        active.set(lane, task);
      }
      peakJobs = Math.max(peakJobs, active.size);
      if (!active.size) break;
      let timer;
      const resample = new Promise(resolve => { timer = setTimeout(resolve, 5000); });
      try { await Promise.race([...active.values(), resample]); }
      finally { clearTimeout(timer); }
      const updated = detectBrowserJobs(maximum, capacity.jobs);
      if (updated.jobs !== capacity.jobs) {
        console.log('Browser concurrency adjusted: ' + capacity.jobs + ' → ' + updated.jobs +
          ' (' + Math.round(updated.availableMemory / 1024 ** 2) + ' MiB available on the runner)');
      }
      capacity = updated;
    }
  } catch (error) {
    failure ??= error;
    await Promise.all(active.values());
  }
  const closed = await Promise.allSettled(workers.map(browser => browser.close()));
  failure ??= closed.find(result => result.status === 'rejected')?.reason;
  if (failure) throw failure;
  return {results, timings, jobs: peakJobs};
}

async function main() {
  const source = prepareBrowser('scripts/verify-browser.cjs');
  const literal = source.match(/const fixtures = (\[[\s\S]*?\])\s*\.filter/)?.[1];
  assert.ok(literal, 'Browser fixture matrix is required');
  assert.match(literal.replace(/'[a-z0-9-]+'/g, ''), /^[\s,\[\]]+$/);
  const fixtures = [...literal.matchAll(/'([a-z0-9-]+)'/g)].map(match => match[1]);
  assert.ok(fixtures.length > 0, 'Browser fixture matrix must have cases');
  assert.equal(new Set(fixtures).size, fixtures.length, 'Fixture names must be unique');

  const useWorker = source.includes("'--ci-browser-worker'");
  const exact = source.includes("'--ci-browser-exact'");
  const prefixes = !exact && source.includes('fixture.startsWith(selected');
  const targeted = process.argv.includes('--changed-paths');
  const adapter = process.argv.find(arg => arg.startsWith('--adapter='))?.slice('--adapter='.length);
  const platformPaths = fs.readdirSync('src/adapters', {withFileTypes: true})
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort((a, b) => b.length - a.length);
  const paths = targeted ? JSON.parse(fs.readFileSync(0, 'utf8'))
    : adapter && fixtures.some(fixture => belongsTo(fixture, adapter)) ? ['src/adapters/' + adapter + '/adapter.js'] : undefined;
  assert.ok(paths === undefined || paths === null || (Array.isArray(paths) && paths.every(file => typeof file === 'string')));
  let selected = paths === undefined ? fixtures : targetedFixtures(fixtures, paths, platformPaths);
  if (prefixes) selected = fixtures.filter(name => selected.some(parent => belongsTo(name, parent)));
  const groups = prefixes ? selected.filter(name => !selected.some(parent => name !== parent && belongsTo(name, parent))) : selected;
  const scope = paths === undefined ? 'full' : 'targeted';
  const requested = Number(process.env.CI_BROWSER_JOBS ?? 5);
  assert.ok(Number.isSafeInteger(requested) && requested >= 1 && requested <= 5, 'CI_BROWSER_JOBS must be 1 through 5');
  assert.ok(groups.length > 0, 'Browser acceptance must schedule cases');
  const capacity = detectBrowserJobs(Math.min(requested, groups.length, exact ? 5 : 2));
  console.log('Browser acceptance scope: ' + (scope === 'full' ? 'full matrix' : 'targeted') + ' (' +
    selected.length + '/' + fixtures.length + ' fixtures; ' + capacity.jobs + ' initial contexts, up to ' +
    capacity.maximum + '; ' +
    capacity.cpus + ' CPUs; ' + Math.round(capacity.availableMemory / 1024 ** 2) + ' MiB available)');
  const {results, timings, jobs} = await runGroups(orderFixtures(groups), useWorker, exact, capacity);
  assert.deepEqual([...new Set(results.map(row => row.fixture))].sort(), [...selected].sort(),
    'All selected fixtures must be covered');
  const keys = results.map(row => JSON.stringify([row.fixture, row.width, row.theme, row.touch]));
  assert.equal(new Set(keys).size, keys.length, 'Browser cases must not overlap');
  assert.ok(results.every(row => row.passed === true));
  fs.mkdirSync('ci-output', {recursive: true});
  fs.writeFileSync('ci-output/browser-results.json', JSON.stringify({
    passed: true, scope, fixtures: selected.length, totalFixtures: fixtures.length, jobs, timings, results
  }));
  console.log('Browser acceptance passed: ' + selected.length + ' fixtures, ' + results.length +
    ' cases, peak ' + jobs + ' concurrent contexts');
}

if (require.main === module) C.cli(main);
