'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const OUTPUT = path.resolve('ci-output');
function invariant(value, message) { if (!value) throw new Error(message); }
function context(env = process.env, event) {
  if (env.CI_CONTEXT_PATH && event === undefined) return json(env.CI_CONTEXT_PATH);
  const value = key => env['FORGEJO_' + key] || env['GITHUB_' + key] || '';
  event ??= JSON.parse(fs.readFileSync(value('EVENT_PATH'), 'utf8'));
  const repository = value('REPOSITORY');
  invariant(/^[\w.-]+\/AI-Marker-Suite(?:-Docs)?$/.test(repository), 'Unexpected repository');
  return {event, repository, name: repository.split('/')[1], eventName: value('EVENT_NAME'),
    ref: value('REF'), sha: value('SHA'), server: value('SERVER_URL'),
    api: value('API_URL'), run: value('RUN_ID')};
}
function sha(value) { invariant(/^[a-f0-9]{40}$/.test(value || ''), 'Expected a full commit SHA'); return value; }
function targetFor(ctx) {
  if (ctx.eventName === 'pull_request') {
    const pr = ctx.event.pull_request;
    invariant(pr && ['dev','preview','stable','docs-dev','main'].includes(pr.base.ref), 'Unexpected PR base');
    if (ctx.name === 'AI-Marker-Suite-Docs') return 'docs';
    if (pr.base.ref === 'dev') {
      invariant(Number.isSafeInteger(Number(pr.number ?? ctx.event.number)) && Number(pr.number ?? ctx.event.number) > 0, 'Invalid PR number');
      return 'pr-' + (pr.number ?? ctx.event.number);
    }
    return pr.base.ref;
  }
  const branch = ctx.ref.replace(/^refs\/heads\//, '');
  return ctx.name === 'AI-Marker-Suite-Docs' ? 'docs' : (['dev','preview','stable'].includes(branch) ? branch : 'dev');
}
function trustedBranch(ctx, target) {
  return ['push','workflow_dispatch'].includes(ctx.eventName) &&
    ctx.ref === 'refs/heads/' + (target === 'docs' ? 'main' : target) &&
    ['dev','preview','stable','docs'].includes(target);
}
function projectEnv(input = process.env) {
  return Object.fromEntries(Object.entries(input).filter(([key]) =>
    !/(TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTHORIZATION|DEPLOY|PRIVATE_KEY)/i.test(key) &&
    !/^(GIT_CONFIG|SSH_AUTH_SOCK|ACTIONS_|(?:GITHUB|FORGEJO)_(ENV|PATH|OUTPUT|STATE)$)/.test(key)));
}
function run(command, args, options = {}) {
  const {env, ...rest} = options;
  return execFileSync(command, args, {stdio:'inherit', ...rest, env:projectEnv({...process.env,...env})});
}
function auditWithRetry(execute, wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)) {
  for (let attempt = 0; ; attempt++) {
    try {
      return execute();
    } catch (error) {
      const detail = String(error.stderr || '');
      if (attempt >= 2 || !/\b(ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|ECONNREFUSED)\b/.test(detail)) throw error;
      console.warn('npm audit network error, retrying (' + (attempt + 1) + '/2)');
      wait(5000 * (attempt + 1));
    }
  }
}
function npm(args) {
  const execute = options => process.platform === 'win32'
    ? run('cmd.exe', ['/d','/s','/c', 'npm ' + args.join(' ')], options)
    : run('npm', args, options);
  if (args[0] !== 'audit') return execute();
  return auditWithRetry(() => {
    try {
      return execute({stdio:['ignore','inherit','pipe']});
    } catch (error) {
      if (error.stderr) process.stderr.write(error.stderr);
      throw error;
    }
  });
}
function json(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function writeJson(file, value) { fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n'); }
function digest(buffer) { return createHash('sha256').update(buffer).digest('hex'); }
function packageDelivery(source, metadata, extra = {}) {
  metadata = {...metadata, testedSourceCommit:sha(metadata.commit),
    infrastructureCommit:sha(process.env.CI_INFRASTRUCTURE_COMMIT || metadata.commit)};
  fs.mkdirSync(OUTPUT, {recursive:true});
  invariant(!fs.existsSync(path.join(source, '.delivery.json')), 'Delivery metadata already exists');
  const walk = dir => { for (const entry of fs.readdirSync(dir, {withFileTypes:true})) {
    invariant(!entry.isSymbolicLink(), 'Symlinks are not delivery files');
    if (entry.isDirectory()) walk(path.join(dir,entry.name));
    else invariant(entry.isFile(), 'Only regular delivery files are accepted');
  }};
  walk(source);
  writeJson(path.join(source, '.delivery.json'), metadata);
  writeJson(path.join(OUTPUT, 'delivery.json'), metadata);
  const archive = path.join(OUTPUT, 'delivery.tar.gz');
  run('tar', ['-czf', archive, '-C', source, '.']);
  writeJson(path.join(OUTPUT, 'provenance.json'), {
    ...extra, ...metadata, archiveSha256:digest(fs.readFileSync(archive))
  });
}
function readDelivery() {
  const metadata = json(path.join(OUTPUT,'delivery.json'));
  const archive = path.join(OUTPUT,'delivery.tar.gz');
  invariant(fs.lstatSync(archive).isFile(), 'Expected a regular archive');
  const body = fs.readFileSync(archive);
  invariant(body.length > 0 && body.length < 100 * 1024 * 1024, 'Unexpected delivery size');
  const provenance = json(path.join(OUTPUT,'provenance.json'));
  invariant(provenance.archiveSha256 === digest(body), 'Delivery checksum differs');
  const members = execFileSync('tar',['-tzf',archive],{encoding:'utf8'}).trim().split(/\r?\n/);
  const clean = members.map(file => file.replace(/^\.\//,''));
  invariant(clean.every(file => !file.startsWith('/') && !file.includes('\\') &&
    !file.split('/').includes('..')), 'Unsafe archive member');
  invariant(clean.filter(file => file === '.delivery.json').length === 1, 'Expected one delivery metadata file');
  const embedded = JSON.parse(execFileSync('tar',['-xOf',archive,members[clean.indexOf('.delivery.json')]],{encoding:'utf8'}));
  invariant(JSON.stringify(embedded) === JSON.stringify(metadata), 'Embedded metadata differs');
  sha(metadata.commit);
  return {metadata, body, provenance};
}
const transientCodes = new Set(['ECONNRESET','ETIMEDOUT','EAI_AGAIN','ENOTFOUND','EPIPE',
  'UND_ERR_SOCKET','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT']);
async function fetchAndRead(url, options, read, wait = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  const retryable = (options.method || 'GET') === 'GET' && !options.body && !options.signal;
  const delays = [2000, 5000];
  for (let attempt = 0; ; attempt++) {
    const more = retryable && attempt < delays.length;
    try {
      const response = await fetch(url, {redirect:'error', signal:AbortSignal.timeout(60000), ...options});
      if (!more || ![502,503,504].includes(response.status)) return await read(response);
      await response.body?.cancel();
    } catch (error) {
      const code = error.cause?.code || error.code;
      const transient = transientCodes.has(code) || error.name === 'TimeoutError' ||
        (!code && error instanceof TypeError && error.message === 'fetch failed');
      if (!more || !transient) throw error;
    }
    console.warn('Retrying Forgejo GET in ' + delays[attempt] + ' ms');
    await wait(delays[attempt]);
  }
}
async function api(ctx, route, options = {}) {
  const base = new URL(ctx.api || ctx.server + '/api/v1');
  invariant(base.protocol === 'https:', 'Forgejo API requires HTTPS');
  invariant(base.origin === new URL(ctx.server).origin, 'Unexpected Forgejo API origin');
  const token = process.env.FORGEJO_TOKEN || process.env.GITHUB_TOKEN;
  invariant(token, 'Workflow API token is required');
  const url = new URL(base.href.replace(/\/$/,'') + route);
  return fetchAndRead(url, {...options, headers:{Authorization:'token ' + token, ...options.headers}}, response => {
    if (options.allow404 && response.status === 404) return null;
    invariant(response.ok, 'Forgejo API request failed (' + response.status + ')');
    if (response.status === 204) return null;
    return response.json();
  });
}
function apiJson(ctx, route, method, data) {
  return api(ctx,route,{method, headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
}
async function currentBranch(ctx, target, commit) {
  invariant(trustedBranch(ctx,target), 'Deployment requires a trusted branch push or manual run');
  const branch = target === 'docs' ? 'main' : target;
  const data = await api(ctx,'/repos/' + ctx.repository + '/branches/' + branch);
  invariant((data.commit.id || data.commit.sha) === commit, 'A newer branch revision is available');
}
function cli(main) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = {fs,path,OUTPUT,invariant,context,sha,targetFor,trustedBranch,projectEnv,run,npm,auditWithRetry,json,writeJson,digest,
  packageDelivery,readDelivery,fetchAndRead,api,apiJson,currentBranch,cli};
