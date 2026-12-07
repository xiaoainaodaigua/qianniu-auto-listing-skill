import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export const ERP321_ORIGIN = 'https://ww.erp321.com';
export const ERP321_ENTRY = `${ERP321_ORIGIN}/epaas`;
export const ERP321_LOGIN_PATH = '/login.aspx';
export const ERP321_NOTICE_304 = '注意：您的密码已经超过3个月未修改(304)，请您尽快修改密码！';
export const ERP321_DEFAULTS = Object.freeze({
  taskName: 'ERP321 login',
  entryUrl: ERP321_ENTRY,
});

const norm = s => String(s ?? '').trim();
function urlOf(value) {
  try { return new URL(value); } catch { return null; }
}
function publicUrl(value) {
  const u = urlOf(value);
  return u ? u.origin + u.pathname : '';
}

export function erpCredentialTarget(scope) {
  if (typeof scope !== 'string' || !scope.trim()) throw Error('Expected ERP scope missing');
  return 'QianniuSkill.Erp321:' + createHash('sha256').update(scope.trim(), 'utf8').digest('hex').slice(0, 32);
}

export async function readErpCredential(scope, {host, execute = execFile} = {}) {
  const executable = host || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  if (!path.win32.isAbsolute(executable) || !/(?:powershell|pwsh)\.exe$/i.test(executable)) {
    return {available: false, code: 'CREDENTIAL_HOST_INVALID'};
  }
  const args = [
    '-NoProfile', '-NonInteractive', '-File',
    fileURLToPath(new URL('./credentials.ps1', import.meta.url)),
    '-Action', 'ReadPipe', '-Target', erpCredentialTarget(scope),
  ];
  return new Promise(resolve => execute(executable, args, {windowsHide: true, timeout: 15000, maxBuffer: 16384, encoding: 'buffer'}, (error, stdout, stderr) => {
    let result;
    try {
      if (error) result = {available: false, code: 'CREDENTIAL_READ_FAILED'};
      else {
        const data = JSON.parse(stdout.toString('utf8').replace(/^\uFEFF/, ''));
        result = data.available === true && typeof data.username === 'string' && typeof data.password === 'string' && data.username && data.password
          ? {available: true, username: data.username, password: data.password}
          : {available: false, code: 'CREDENTIAL_NOT_ENROLLED'};
      }
    } catch {
      result = {available: false, code: 'CREDENTIAL_READ_FAILED'};
    } finally {
      if (Buffer.isBuffer(stdout)) stdout.fill(0);
      if (Buffer.isBuffer(stderr)) stderr.fill(0);
    }
    resolve(result);
  }));
}

export function classifyErpLogin({url, state} = {}) {
  const u = urlOf(url);
  const base = {url: publicUrl(url)};
  if (!u || u.origin !== ERP321_ORIGIN || u.username || u.password) {
    return {...base, status: 'needs_review', code: 'UNEXPECTED_PAGE'};
  }
  const s = state || {};
  if (s.challenge === true) return {...base, status: 'awaiting_user', code: 'VERIFICATION_REQUIRED'};
  if (s.forcedChange === true) return {...base, status: 'awaiting_user', code: 'PASSWORD_CHANGE_REQUIRED'};
  if (s.rejected === true) return {...base, status: 'awaiting_user', code: 'LOGIN_REJECTED'};
  if (s.notice304 === true) return {...base, status: 'notice_304', code: 'NOTICE_304_VISIBLE'};
  const isApp = u.pathname === '/epaas' || u.pathname.startsWith('/epaas/');
  if (isApp && s.ready === true && !s.hasPasswordInput) {
    return {...base, status: 'ready', code: 'ERP_SESSION_VERIFIED'};
  }
  if (u.pathname === ERP321_LOGIN_PATH && s.hasLoginForm === true) {
    return {...base, status: 'awaiting_user', code: 'ERP_LOGIN_REQUIRED'};
  }
  if (s.hasPasswordInput) {
    return {...base, status: 'awaiting_user', code: 'ERP_LOGIN_REQUIRED'};
  }
  return {...base, status: 'needs_review', code: 'ERP_WORKBENCH_NOT_CONFIRMED'};
}

export async function observeErpPage(page) {
  return page.evaluate((noticeText) => {
    const visible = el => !!el && el.getClientRects().length > 0 &&
      getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none';
    const normText = v => String(v ?? '').trim();
    const bodyText = document.body?.innerText || '';
    const passInputs = [...document.querySelectorAll('input[type="password"]')].filter(visible);
    const forcedChange = [...document.querySelectorAll('input[type="password"][autocomplete="new-password"]')].some(visible) ||
      /修改密码|重置密码|新密码/.test(bodyText) && passInputs.length >= 2;
    const challenge =
      /安全验证|身份验证|滑块|滑动验证|请完成验证|人机验证|短信验证|手机验证|图形验证码|扫码(?:验证|确认)|(?:请输入|填写|获取)(?:手机|短信)?验证码/.test(bodyText) ||
      [...document.querySelectorAll('input[autocomplete="one-time-code"],input[placeholder],input[aria-label]')].filter(visible)
        .some(e => /验证码/.test(e.getAttribute('placeholder') || e.getAttribute('aria-label') || ''));
    const rejected = /密码错误|账号或密码(?:错误|不正确)|用户名或密码(?:错误|不正确)|登录失败|账号存在异常|账户被冻结/.test(bodyText);

    const loginId = document.getElementById('login_id');
    const password = document.getElementById('password');
    const submit = [...document.querySelectorAll('button,[role="button"],input[type="button"]')]
      .find(e => visible(e) && e.classList?.contains('ant-btn-block') && /^(?:登录|立即登录)$/.test(normText(e.textContent)));
    const hasLoginForm = !!(loginId && password && submit && visible(loginId) && visible(password));

    const agreeLabel = [...document.querySelectorAll('label')].find(x => visible(x) && normText(x.textContent).startsWith('我已阅读并同意'));
    const agreeBox = agreeLabel ? agreeLabel.querySelector('input[type="checkbox"]') : null;
    const hasAgreementCheckbox = !!agreeBox;
    const agreementChecked = !!(agreeBox && agreeBox.checked);

    let notice304 = false;
    for (const dlg of document.querySelectorAll('div.ant-modal[role="dialog"][aria-modal="true"]')) {
      if (!visible(dlg)) continue;
      const title = normText(dlg.querySelector('.ant-modal-title')?.textContent);
      const body = normText(dlg.querySelector('.ant-modal-body')?.textContent);
      const okBtn = [...dlg.querySelectorAll('.ant-modal-footer button')].find(b => visible(b) && normText(b.textContent).replace(/\s+/g, '') === '确定');
      if (title === '提示' && body === noticeText && okBtn) {
        notice304 = true;
        break;
      }
    }

    const ready = /库存|工作台/.test(bodyText) && passInputs.length === 0;
    return {
      url: location.href,
      hasPasswordInput: passInputs.length > 0,
      hasLoginForm,
      hasAgreementCheckbox,
      agreementChecked,
      notice304,
      challenge,
      forcedChange,
      rejected,
      ready,
    };
  }, ERP321_NOTICE_304);
}

const credentialCodes = new Set(['CREDENTIAL_HOST_INVALID', 'CREDENTIAL_READ_FAILED', 'CREDENTIAL_NOT_ENROLLED']);
const stopCodes = new Set(['VERIFICATION_REQUIRED', 'LOGIN_REJECTED', 'PASSWORD_CHANGE_REQUIRED']);

export async function attemptErpPasswordLogin(page, {
  scope,
  reader = s => readErpCredential(s),
  pause = ms => new Promise(r => setTimeout(r, ms)),
  now = Date.now,
  maxResultMs = 10000,
  maxObservations = 15,
} = {}) {
  const base = {loginAttempted: false, notice304Acked: false, credentialSource: 'windows-credential-manager', secretPersistedInFiles: false};
  let credential;
  try {
    let raw = await observeErpPage(page);
    let state = classifyErpLogin({url: raw.url, state: raw});
    if (state.status === 'ready') return {...state, ...base};
    if (stopCodes.has(state.code)) return {...state, ...base};
    if (state.code === 'NOTICE_304_VISIBLE') {
      await page.evaluate((noticeText) => {
        for (const dlg of document.querySelectorAll('div.ant-modal[role="dialog"][aria-modal="true"]')) {
          const title = String(dlg.querySelector('.ant-modal-title')?.textContent ?? '').trim();
          const body = String(dlg.querySelector('.ant-modal-body')?.textContent ?? '').trim();
          if (title === '提示' && body === noticeText) {
            const btn = [...dlg.querySelectorAll('.ant-modal-footer button')].find(b => String(b.textContent ?? '').replace(/\s+/g, '') === '确定');
            if (btn) btn.click();
          }
        }
      }, ERP321_NOTICE_304);
      base.notice304Acked = true;
      await pause(400);
      raw = await observeErpPage(page);
      state = classifyErpLogin({url: raw.url, state: raw});
      if (state.status === 'ready') return {...state, ...base};
    }
    if (state.code !== 'ERP_LOGIN_REQUIRED' || !raw.hasLoginForm) {
      return {...base, status: 'needs_review', code: 'ERP_LOGIN_FORM_NOT_READY', url: publicUrl(raw.url)};
    }

    credential = await reader(scope);
    if (!credential?.available) {
      return {...base, status: 'awaiting_user', code: credentialCodes.has(credential?.code) ? credential.code : 'CREDENTIAL_NOT_ENROLLED', url: publicUrl(raw.url)};
    }
    if (typeof credential.username !== 'string' || !credential.username || typeof credential.password !== 'string' || !credential.password) {
      return {...base, status: 'awaiting_user', code: 'CREDENTIAL_INCOMPLETE', url: publicUrl(raw.url)};
    }

    const filled = await page.evaluate(({u, p}) => {
      const visible = el => !!el && el.getClientRects().length > 0 &&
        getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none';
      const normText = v => String(v ?? '').trim();
      const agreeLabel = [...document.querySelectorAll('label')].find(x => visible(x) && normText(x.textContent).startsWith('我已阅读并同意'));
      const agreeBox = agreeLabel ? agreeLabel.querySelector('input[type="checkbox"]') : null;
      if (agreeBox && !agreeBox.checked) agreeBox.click();

      const loginId = document.getElementById('login_id');
      const password = document.getElementById('password');
      const submit = [...document.querySelectorAll('button,[role="button"],input[type="button"]')]
        .find(e => visible(e) && e.classList?.contains('ant-btn-block') && /^(?:登录|立即登录)$/.test(normText(e.textContent)));
      if (!loginId || !password || !submit) return false;

      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (typeof setter !== 'function') return false;
      for (const [el, val] of [[loginId, u], [password, p]]) {
        setter.call(el, val);
        el.dispatchEvent(new Event('input', {bubbles: true, composed: true}));
        el.dispatchEvent(new Event('change', {bubbles: true}));
      }
      submit.click();
      return true;
    }, {u: credential.username, p: credential.password});

    credential.username = '';
    credential.password = '';
    credential = null;
    if (!filled) return {...base, status: 'needs_review', code: 'ERP_LOGIN_FORM_CHANGED', url: publicUrl(raw.url)};
    base.loginAttempted = true;

    const deadline = now() + maxResultMs;
    for (let i = 0; i < maxObservations && now() < deadline; i++) {
      await pause(500);
      raw = await observeErpPage(page);
      state = classifyErpLogin({url: raw.url, state: raw});
      if (state.code === 'NOTICE_304_VISIBLE' && !base.notice304Acked) {
        await page.evaluate((noticeText) => {
          for (const dlg of document.querySelectorAll('div.ant-modal[role="dialog"][aria-modal="true"]')) {
            const title = String(dlg.querySelector('.ant-modal-title')?.textContent ?? '').trim();
            const body = String(dlg.querySelector('.ant-modal-body')?.textContent ?? '').trim();
            if (title === '提示' && body === noticeText) {
              const btn = [...dlg.querySelectorAll('.ant-modal-footer button')].find(b => String(b.textContent ?? '').replace(/\s+/g, '') === '确定');
              if (btn) btn.click();
            }
          }
        }, ERP321_NOTICE_304);
        base.notice304Acked = true;
        continue;
      }
      if (state.status === 'ready' || stopCodes.has(state.code)) {
        return {...state, ...base};
      }
    }
    return {...base, status: 'awaiting_user', code: 'ERP_LOGIN_RESULT_UNCONFIRMED', url: publicUrl(raw?.url || '')};
  } catch {
    return {...base, status: 'error', code: 'ERP_LOGIN_ACTION_FAILED'};
  } finally {
    if (credential) {
      credential.username = '';
      credential.password = '';
    }
  }
}

export function validateErpLoginOptions(options = {}) {
  const action = norm(options.action || 'Start');
  if (!['Start', 'Resume', 'Check'].includes(action)) throw Error('ERP 登录动作仅支持 Start、Resume、Check');
  const spaceId = Number(options.spaceId || 0);
  if (!Number.isSafeInteger(spaceId) || spaceId < 0) throw Error('任务窗口编号无效');
  if (action !== 'Start' && !spaceId) throw Error('Check/Resume 需要已有窗口或检查点');
  const expectedScope = norm(options.expectedScope);
  if (!expectedScope || expectedScope.length > 120 || /[\r\n]/.test(expectedScope)) throw Error('ERP 作用域名称无效');
  return {
    action,
    spaceId,
    expectedScope,
    expectedTaskName: norm(options.expectedTaskName),
    explicitSpace: options.explicitSpace === true,
    autoCredentials: options.autoCredentials === true,
    priorPasswordAttempt: options.priorPasswordAttempt === true,
  };
}

export async function runErp321Login(api, options = {}) {
  const opts = validateErpLoginOptions(options);
  const nowIso = () => new Date().toISOString();
  const began = Date.now();
  let task, page, entry, created = false;
  const make = details => ({
    schemaVersion: 1,
    service: 'erp321',
    checkedAt: nowIso(),
    spaceId: task?.spaceId || entry?.id || opts.spaceId || null,
    taskName: task?.name || entry?.name || ERP321_DEFAULTS.taskName,
    expectedScope: opts.expectedScope,
    credentialsStoredInFiles: false,
    loginAttempted: false,
    browserElapsedMs: Date.now() - began,
    ...details,
  });

  try {
    const spaces = await api.listTaskSpaces();
    if (opts.spaceId) {
      entry = spaces.find(s => s.id === opts.spaceId);
      if (!entry) return make({status: 'needs_review', code: 'SPACE_MISSING', handoff: false});
      if (!opts.explicitSpace && opts.expectedTaskName && entry.name !== opts.expectedTaskName) {
        return make({status: 'needs_review', code: 'CHECKPOINT_SPACE_CHANGED', handoff: false});
      }
    } else {
      const matches = spaces.filter(s => s.name === ERP321_DEFAULTS.taskName);
      if (matches.length > 1) return make({status: 'needs_review', code: 'SPACE_AMBIGUOUS', handoff: false});
      entry = matches[0];
    }

    if (entry?.ownership === 'agentDelegatedToUser' && opts.action !== 'Resume') {
      return make({status: 'awaiting_user', code: 'USER_CONTROL_PENDING', handoff: true});
    }
    if (entry && !['user', 'agent', 'agentDelegatedToUser'].includes(entry.ownership)) {
      return make({status: 'needs_review', code: 'SPACE_CONTROL_UNAVAILABLE', handoff: false});
    }

    if (!entry) { task = await api.taskSpace(ERP321_DEFAULTS.taskName); created = true; }
    else if (entry.ownership === 'agentDelegatedToUser') task = await api.takeOverTaskSpace(entry.id);
    else if (entry.ownership === 'user') task = await api.claimTaskSpace(entry.id);
    else task = await api.taskSpace(entry.id);

    if (created) page = task.page('p1');
    else {
      const tabs = await task.tabs();
      const candidates = tabs.filter(x => {
        const u = urlOf(x.url);
        return u?.origin === ERP321_ORIGIN;
      });
      if (candidates.length) {
        const x = candidates[0];
        page = x.label ? task.page(x.label) : await task.adopt(x.page);
      } else if (opts.action === 'Check') {
        return make({status: 'needs_review', code: 'LOGIN_TAB_MISSING', handoff: false});
      } else {
        page = await task.newPage();
      }
    }

    if (opts.action !== 'Check') {
      await page.goto(ERP321_ENTRY, {waitUntil: 'domcontentloaded', timeout: 15000});
      await page.waitForFunction(() => document.readyState !== 'loading' &&
        (/库存|工作台|登录|验证/.test(document.body?.innerText || '') || !!document.querySelector('input[type="password"]')),
        undefined, {timeout: 10000});
    }

    let raw = await observeErpPage(page);
    let result = classifyErpLogin({url: raw.url, state: raw});
    const alreadyAttempted = opts.priorPasswordAttempt && entry?.id === opts.spaceId;
    if (result.code === 'ERP_LOGIN_REQUIRED' && opts.autoCredentials && !alreadyAttempted && opts.action !== 'Check') {
      const reader = options.credentialReader || (s => readErpCredential(s, {host: options.credentialHost}));
      result = await attemptErpPasswordLogin(page, {scope: opts.expectedScope, reader});
    }

    if (result.status === 'error') return make({...result, page: page.label, handoff: false});
    if (result.status === 'ready') return make({...result, page: page.label, handoff: false});
    await task.handOff();
    return make({...result, page: page.label, handoff: true});
  } catch {
    return make({status: 'error', code: 'BROWSER_ACTION_FAILED', handoff: false, diagnostic: 'ERP browser operation stopped; preserve session'});
  }
}

export async function finishErp321Login(api, {spaceId, taskName}) {
  const entries = await api.listTaskSpaces();
  const entry = entries.find(e => e.id === spaceId);
  if (!entry || entry.name !== taskName || entry.ownership !== 'agent') {
    throw Error('窗口状态已变，保留当前控制状态');
  }
  const task = await api.taskSpace(spaceId);
  const keep = [];
  for (const x of await task.tabs()) {
    const p = x.label ? task.page(x.label) : await task.adopt(x.page);
    keep.push(p.label);
  }
  await task.finish({keep});
  return {finished: true, spaceId};
}

export async function cli(api, options = {}) {
  let scope = options.expectedScope;
  if (!scope) {
    const profileUrl = options.profileFile ? new URL(options.profileFile) : new URL('../config/store-profile.json', import.meta.url);
    const profile = JSON.parse(fs.readFileSync(profileUrl, 'utf8'));
    scope = profile?.erp?.warehouse;
  }
  return runErp321Login(api, {...options, expectedScope: scope, autoCredentials: options.autoCredentials !== false});
}
