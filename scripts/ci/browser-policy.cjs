'use strict';
const fs = require('node:fs');
const os = require('node:os');

const coreSmoke = ['embedded-ui', 'workflow', 'bundle', 'startup', 'startup-registration',
  'startup-navigation', 'question-guard', 'browser-context-cookies', 'browser-context-local-storage'];
const sharedSmoke = ['diagnostic-export', 'api-endpoints', 'renderer', 'output-mode',
  'review-evidence', 'xinkao-cloud', 'ameqp-fast', 'mxlm', 'zhixue-homework', 'dongni-nice-scoreboard'];
const relatedPlatforms = {
  ruiya: ['yuejuantong', 'bfzks', 'mxlm', 'jtyjy', 'hsjjlk', 'onlyets-tenant'],
  huixue: ['huizhou'],
  jzsmartedu: ['dongtai'],
  'jiukexing-homework': ['jiukexing'],
  'qitian-new': ['qitian'],
  qiwang: ['marking-oss-xinkao'],
  xinkao: ['marking-oss-xinkao'],
  'xinkao-2': ['xinkao', 'marking-oss-xinkao']
};
const fixtureSources = {
  'qiguang-deployment': ['qiguang'],
  'zhixue-continuity': ['zhixue-continuity', 'zhixue-continuity-homework']
};
const belongsTo = (name, prefix) => name === prefix || name.startsWith(prefix + '-');

function targetedFixtures(fixtures, files, platforms) {
  const selected = new Set();
  const addExact = names => fixtures.filter(name => names.includes(name)).forEach(name => selected.add(name));
  function addFamilies(names) {
    const matches = fixtures.filter(name => names.some(prefix => belongsTo(name, prefix)));
    matches.forEach(name => selected.add(name));
    return matches.length > 0;
  }
  const addPlatform = name => addFamilies(Object.hasOwn(relatedPlatforms, name)
    ? [name, ...relatedPlatforms[name]] : [name]);
  let shared = files === null;
  addExact(coreSmoke);
  for (const file of files || []) {
    if (/^(?:docs\/|[^/]+\.md$)/.test(file)) continue;
    const adapter = /^src\/adapters\/([a-z0-9-]+)\//.exec(file)?.[1];
    const fixture = /^tests\/fixtures\/([a-z0-9-]+)\.[a-z0-9]+$/.exec(file)?.[1];
    const testName = /^tests\/([a-z0-9-]+)\.test\.js$/.exec(file)?.[1];
    if (adapter && addPlatform(adapter)) continue;
    if (fixture && addFamilies(Object.hasOwn(fixtureSources, fixture) ? fixtureSources[fixture] : [fixture])) continue;
    if (testName) {
      const platform = platforms.find(name => belongsTo(testName, name));
      if (addFamilies([testName]) || (platform && addPlatform(platform))) continue;
    }
    shared = true;
  }
  if (shared) addExact(sharedSmoke);
  return fixtures.filter(name => selected.has(name));
}

// Priorities are wall-time estimates. They only determine the order of the jobs.
const fixtureEstimates = {
  'api-endpoints': 57,
  startup: 38,
  'startup-registration': 44,
  'startup-navigation': 38,
  'dongni-multi-paper-retry': 63,
  'dongni-multi-paper-unattended': 29,
  'dongni-multi-paper': 125,
  'dongni-multi-paper-keyboard': 53,
  'dongni-multi-paper-spa': 83,
  'dongni-multi-paper-trial': 37,
  'dongni-multi-paper-conflict': 62,
  'dongni-multi-paper-slow-load': 98,
  'dongni-multi-paper-switch-normal': 94,
  'dongni-multi-paper-switch-trial': 33,
  'dongni-multi-paper-switch-unattended': 45,
  'dongni-multi-paper-recovery-unattended': 32,
  'dongni-multi-paper-recovery-normal': 67,
  'dongni-multi-paper-recovery-trial': 22,
  'dongni-multi-paper-recovery-exhausted': 70,
  zhixue: 98,
  'zhixue-multi-paper': 76,
  'zhixue-multi-paper-container': 76,
  'zhixue-continuity-exam': 70,
  'zhixue-continuity-homework': 45,
  'txdat-trial': 41,
  'ameqp-fast': 49,
  'ameqp-slow': 54,
  'ameqp-multi': 49,
  'ameqp-fill-palette': 49,
  'ameqp-fill-keyboard': 49,
  'ameqp-prefixed': 49,
  'ameqp-query': 49,
  'ameqp-unknown': 49,
  'ameqp-unknown-multi': 26,
  'qiguang-late-deployment': 28,
  'qiguang-zhenxue-late': 28
};
function fixtureCost(name) {
  if (Object.hasOwn(fixtureEstimates, name)) return fixtureEstimates[name];
  if (['dongni', 'qiguang', 'ameqp', 'zhixue', 'bolexue', 'txdat'].some(prefix => belongsTo(name, prefix))) return 15;
  return 5;
}
function orderFixtures(fixtures) {
  return [...fixtures].sort((a, b) => fixtureCost(b) - fixtureCost(a));
}

const mib = 1024 ** 2;
function browserJobs({cpus, memoryLimit, availableMemory, jobHeadroom, requested, previousJobs}) {
  const limit = memoryLimit || Infinity;
  const available = availableMemory ?? Infinity;
  const headroom = jobHeadroom ?? Infinity;
  // Running contexts already consume memory. Keep a separate reserve before adding more.
  const eighthHostReserve = (previousJobs >= 8 ? 2000 : 2300) * mib;
  const eighthJobReserve = (previousJobs >= 8 ? 600 : 750) * mib;
  const sixthHostReserve = (previousJobs >= 6 ? 1600 : 1900) * mib;
  const sixthJobReserve = (previousJobs >= 6 ? 450 : 560) * mib;
  const fifthHostReserve = (previousJobs === 5 ? 1200 : 1500) * mib;
  const fifthJobReserve = (previousJobs === 5 ? 320 : 415) * mib;
  let memorySlots = 8;
  if (limit < 2304 * mib || available < eighthHostReserve || headroom < eighthJobReserve) memorySlots = 6;
  if (limit < 1792 * mib || available < sixthHostReserve || headroom < sixthJobReserve) memorySlots = 5;
  if (limit < 1536 * mib || available < fifthHostReserve || headroom < fifthJobReserve) memorySlots = 4;
  if (limit < 1408 * mib || available < 950 * mib || headroom < 250 * mib) memorySlots = 3;
  if (limit < 1152 * mib || available < 600 * mib || headroom < 140 * mib) memorySlots = 2;
  if (limit < 768 * mib) memorySlots = 1;
  const cpuSlots = cpus >= 4 ? cpus + 1 : cpus;
  return Math.max(1, Math.min(cpuSlots, memorySlots, requested));
}
function readLinuxFile(file) {
  try { return fs.readFileSync(file, 'utf8').trim(); }
  catch (error) {
    if (!['ENOENT', 'EACCES'].includes(error.code)) throw error;
    return '';
  }
}
function detectBrowserJobs(requested = 5, previousJobs) {
  let cpus = os.availableParallelism();
  let availableMemory = os.freemem();
  const memoryLimit = process.constrainedMemory();
  let jobHeadroom;
  if (process.platform === 'linux') {
    const [quota, period] = readLinuxFile('/sys/fs/cgroup/cpu.max').split(' ').map(Number);
    const legacyQuota = Number(readLinuxFile('/sys/fs/cgroup/cpu/cpu.cfs_quota_us'));
    const legacyPeriod = Number(readLinuxFile('/sys/fs/cgroup/cpu/cpu.cfs_period_us'));
    const ratio = quota > 0 && period > 0 ? quota / period : legacyQuota / legacyPeriod;
    if (ratio > 0 && Number.isFinite(ratio)) cpus = Math.min(cpus, Math.max(1, Math.floor(ratio)));
    const availableKb = /^MemAvailable:\s+(\d+) kB$/m.exec(readLinuxFile('/proc/meminfo'))?.[1];
    if (availableKb) availableMemory = Number(availableKb) * 1024;
    const current = Number(readLinuxFile('/sys/fs/cgroup/memory.current') ||
      readLinuxFile('/sys/fs/cgroup/memory/memory.usage_in_bytes'));
    const memoryStats = readLinuxFile('/sys/fs/cgroup/memory.stat') || readLinuxFile('/sys/fs/cgroup/memory/memory.stat');
    const inactiveFiles = Number(/^(?:total_)?inactive_file (\d+)$/m.exec(memoryStats)?.[1] || 0);
    if (memoryLimit && current) jobHeadroom = Math.max(0, memoryLimit - Math.max(0, current - inactiveFiles));
  }
  const jobs = browserJobs({cpus, memoryLimit, availableMemory, jobHeadroom, requested, previousJobs});
  const maximum = browserJobs({cpus, memoryLimit, requested});
  return {jobs, maximum, cpus, memoryLimit, availableMemory, jobHeadroom};
}

module.exports = {belongsTo, targetedFixtures, orderFixtures, browserJobs, detectBrowserJobs};
