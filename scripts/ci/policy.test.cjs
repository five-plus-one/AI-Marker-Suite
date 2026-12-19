'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const C=require('./common.cjs');
const {infrastructureChange,needsFullPreview,browserMode,changedPaths}=require('./build.cjs');
const {targetedFixtures,orderFixtures,browserJobs}=require('./browser-policy.cjs');
test('only named branch pushes and manual runs may deploy',()=>{
  for(const target of ['dev','preview','stable','docs']) {
    const ref='refs/heads/'+(target==='docs'?'main':target);
    assert.equal(C.trustedBranch({eventName:'push',ref},target),true);
    assert.equal(C.trustedBranch({eventName:'workflow_dispatch',ref},target),true);
    for(const eventName of ['pull_request','pull_request_target','workflow_run']) assert.equal(C.trustedBranch({eventName,ref},target),false);
    assert.equal(C.trustedBranch({eventName:'push',ref:'refs/heads/codex/internal-delivery'},target),false);
  }
});
test('same-version delivery excludes all product files',()=>{
  for(const file of ['src/core/config.js','src/core/main.js','src/adapters/wuyue/adapter.js','build.js','package.json','package-lock.json','tests/runtime.test.js'])
    assert.equal(infrastructureChange('M',file),false);
  assert.equal(infrastructureChange('D','.github/workflows/build.yml'),true);
  assert.equal(infrastructureChange('M','.github/workflows/build.yml'),false);
  assert.equal(infrastructureChange('A','.forgejo/workflows/ci.yml'),true);
  assert.equal(infrastructureChange('A','scripts/ci/deploy.cjs'),true);
});
test('source identity uses full SHAs and explicit PR targets',()=>{
  assert.throws(()=>C.sha('short'));
  assert.throws(()=>C.sha('a'.repeat(39)+';'));
  assert.equal(C.sha('a'.repeat(40)),'a'.repeat(40));
  assert.equal(C.targetFor({name:'AI-Marker-Suite',eventName:'pull_request',event:{pull_request:{number:12,base:{ref:'dev'}}}}),'pr-12');
  assert.throws(()=>C.targetFor({name:'AI-Marker-Suite',eventName:'pull_request',event:{pull_request:{number:'../stable',base:{ref:'dev'}}}}));
});

test('publication and explicit full checks run the complete browser matrix', () => {
  const adapterFiles = ['src/adapters/ai2k12/adapter.js', 'src/core/config.js', 'build.js', 'package.json', 'tests/ai2k12-adapter.test.js'];
  const coreFiles = ['src/core/runtime.js', 'src/adapters/ai2k12/adapter.js'];
  assert.equal(needsFullPreview(adapterFiles), false);
  assert.equal(needsFullPreview(coreFiles), true);
  assert.equal(needsFullPreview(null), true);
  for (const branch of ['dev', 'preview', 'stable']) {
    const ref = 'refs/heads/' + branch;
    assert.equal(browserMode({eventName: 'pull_request', ref}, false, coreFiles), 'targeted');
    assert.equal(browserMode({eventName: 'pull_request', ref}, true, adapterFiles), 'full');
    assert.equal(browserMode({eventName: 'push', ref}, false, null), branch === 'dev' ? 'targeted' : 'full');
    assert.equal(browserMode({eventName: 'push', ref}, false, adapterFiles), branch === 'stable' ? 'full' : 'targeted');
    assert.equal(browserMode({eventName: 'push', ref}, false, coreFiles), branch === 'dev' ? 'targeted' : 'full');
    assert.equal(browserMode({eventName: 'workflow_dispatch', ref}, true, adapterFiles), 'full');
    assert.equal(browserMode({eventName: 'workflow_dispatch', ref}, false, null), branch === 'dev' ? 'targeted' : 'full');
  }
  assert.equal(browserMode({eventName: 'push', ref: 'refs/tags/v1.2.3.4'}, false, null, false), 'full');
  assert.equal(browserMode({eventName: 'push', ref: 'refs/tags/v1.2.3.4'}, false, null, true), 'targeted');
  assert.equal(browserMode({eventName: 'push', ref: 'refs/tags/v1.2.3.4'}, true, null, true), 'full');
});

test('push compares the previous tip and PR compares the merge base', () => {
  const base = 'a'.repeat(40), head = 'b'.repeat(40);
  const changes = 'src/core/runtime.js\0src/adapters/dongni/adapter.js\0';
  const ranges = [];
  const git = (_binary, args) => { ranges.push(args.at(-1)); return changes; };
  assert.deepEqual(changedPaths({eventName: 'push', event: {before: base}}, head, git),
    ['src/core/runtime.js', 'src/adapters/dongni/adapter.js']);
  const pull = {eventName: 'pull_request', event: {pull_request: {base: {sha: base}}}};
  assert.deepEqual(changedPaths(pull, head, git), ['src/core/runtime.js', 'src/adapters/dongni/adapter.js']);
  assert.deepEqual(ranges, [base + '..' + head, base + '...' + head]);
  assert.equal(changedPaths({eventName: 'push', event: {before: '0'.repeat(40)}}, head, git), null);
  const unavailable = Object.assign(Error('missing revision'), {status: 128});
  assert.equal(changedPaths(pull, head, () => { throw unavailable; }), null);
  assert.throws(() => changedPaths(pull, head, () => { throw Error('could not start Git'); }), /start Git/);
});

test('targeted checks retain common coverage and include each changed platform', () => {
  const common = ['embedded-ui', 'workflow', 'bundle', 'startup', 'startup-registration',
    'startup-navigation', 'question-guard', 'browser-context-cookies', 'browser-context-local-storage'];
  const dongni = ['dongni-scoreboard', 'dongni-multi-paper', 'dongni-multi-paper-keyboard'];
  const representative = ['api-endpoints', 'mxlm', 'xinkao-cloud', 'zhixue-homework', 'dongni-nice-scoreboard'];
  const fixtures = [...common, ...dongni, 'eiduo', 'qiwang', 'marking-oss-xinkao', ...representative];
  const platforms = ['dongni', 'eiduo', 'qiwang'];
  assert.deepEqual(targetedFixtures(fixtures, ['src/adapters/dongni/adapter.js',
    'src/adapters/eiduo/deep/change.js'], platforms),
    fixtures.filter(name => !['qiwang', 'marking-oss-xinkao', 'api-endpoints', 'mxlm', 'xinkao-cloud', 'zhixue-homework'].includes(name)));
  assert.deepEqual(targetedFixtures(fixtures, ['tests/fixtures/dongni-multi-paper.html'], platforms),
    [...common, ...dongni.slice(1)]);
  assert.deepEqual(targetedFixtures(fixtures, ['src/adapters/qiwang/adapter.js'], platforms),
    [...common, 'qiwang', 'marking-oss-xinkao']);
  for (const paths of [null, ['src/core/runtime.js'], ['src/adapters/unknown/adapter.js'], ['scripts/verify-browser.cjs']]) {
    assert.deepEqual(targetedFixtures(fixtures, paths, platforms), [...common, ...representative]);
  }
  assert.deepEqual(targetedFixtures(fixtures, ['src/core/runtime.js', 'src/adapters/eiduo/adapter.js'], platforms),
    [...common, 'eiduo', ...representative]);
  assert.deepEqual(targetedFixtures(fixtures, ['docs/process.md'], platforms), common);
});

test('browser scheduling prioritizes slow fixtures and stays inside CPU and memory budgets', () => {
  const fixtures = ['qiguang', 'dongni-multi-paper-keyboard', 'renderer', 'dongni-multi-paper-retry'];
  assert.deepEqual(orderFixtures(fixtures), [fixtures[3], fixtures[1], fixtures[0], fixtures[2]]);
  const full = {cpus: 8, requested: 4, memoryLimit: 1536 * 1024 ** 2, availableMemory: 1500 * 1024 ** 2};
  assert.equal(browserJobs(full), 4);
  assert.equal(browserJobs({...full, availableMemory: 800 * 1024 ** 2}), 3);
  assert.equal(browserJobs({...full, availableMemory: 500 * 1024 ** 2}), 2);
  assert.equal(browserJobs({...full, jobHeadroom: 200 * 1024 ** 2}), 3);
  assert.equal(browserJobs({...full, jobHeadroom: 100 * 1024 ** 2}), 2);
  assert.equal(browserJobs({...full, cpus: 4, requested: 5}), 5);
  assert.equal(browserJobs({...full, cpus: 4, requested: 5, jobHeadroom: 350 * 1024 ** 2}), 4);
  const reducedReserve = {...full, cpus: 4, requested: 5, jobHeadroom: 350 * 1024 ** 2, availableMemory: 1300 * 1024 ** 2};
  assert.equal(browserJobs({...reducedReserve, previousJobs: 4}), 4);
  assert.equal(browserJobs({...reducedReserve, previousJobs: 5}), 5);
  assert.equal(browserJobs({...reducedReserve, previousJobs: 5, availableMemory: 1100 * 1024 ** 2}), 4);
  assert.equal(browserJobs({...full, memoryLimit: 512 * 1024 ** 2}), 1);
  assert.equal(browserJobs({...full, cpus: 2}), 2);
  assert.equal(browserJobs({...full, requested: 1}), 1);
  const highMem = {cpus: 8, requested: 8, memoryLimit: 4096 * 1024 ** 2, availableMemory: 3000 * 1024 ** 2, jobHeadroom: 1000 * 1024 ** 2};
  assert.equal(browserJobs(highMem), 8);
  assert.equal(browserJobs({...highMem, availableMemory: 2000 * 1024 ** 2, jobHeadroom: 600 * 1024 ** 2}), 6);
});
