import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ERP321_ENTRY,
  ERP321_ORIGIN,
  erpCredentialTarget,
  classifyErpLogin,
  validateErpLoginOptions,
  attemptErpPasswordLogin,
} from '../erp321-login.mjs';

test('erpCredentialTarget hashes scope deterministically with QianniuSkill.Erp321 prefix', () => {
  const t1 = erpCredentialTarget('Main Warehouse');
  const t2 = erpCredentialTarget('  Main Warehouse  ');
  assert.equal(t1, t2);
  assert.match(t1, /^QianniuSkill\.Erp321:[a-f0-9]{32}$/);
  assert.throws(() => erpCredentialTarget(''), /Expected ERP scope missing/);
});

test('validateErpLoginOptions enforces action, spaceId, and expectedScope', () => {
  const opts = validateErpLoginOptions({action: 'Start', expectedScope: 'Main Warehouse', autoCredentials: true});
  assert.equal(opts.action, 'Start');
  assert.equal(opts.expectedScope, 'Main Warehouse');
  assert.throws(() => validateErpLoginOptions({action: 'Check', spaceId: 0, expectedScope: 'Main Warehouse'}));
  assert.throws(() => validateErpLoginOptions({action: 'Start', expectedScope: ''}));
});

test('classifyErpLogin classifies all ERP321 states accurately', () => {
  assert.equal(classifyErpLogin({url: 'https://evil.example/login.aspx', state: {}}).code, 'UNEXPECTED_PAGE');
  assert.equal(classifyErpLogin({url: `${ERP321_ORIGIN}/login.aspx`, state: {challenge: true}}).code, 'VERIFICATION_REQUIRED');
  assert.equal(classifyErpLogin({url: `${ERP321_ORIGIN}/login.aspx`, state: {forcedChange: true}}).code, 'PASSWORD_CHANGE_REQUIRED');
  assert.equal(classifyErpLogin({url: `${ERP321_ORIGIN}/login.aspx`, state: {rejected: true}}).code, 'LOGIN_REJECTED');
  assert.equal(classifyErpLogin({url: ERP321_ENTRY, state: {notice304: true}}).code, 'NOTICE_304_VISIBLE');
  assert.equal(classifyErpLogin({url: `${ERP321_ORIGIN}/login.aspx`, state: {hasLoginForm: true}}).code, 'ERP_LOGIN_REQUIRED');
  const ready = classifyErpLogin({url: ERP321_ENTRY, state: {ready: true, hasPasswordInput: false}});
  assert.equal(ready.status, 'ready');
  assert.equal(ready.code, 'ERP_SESSION_VERIFIED');
});

test('attemptErpPasswordLogin fills once, acknowledges 304 notice, and stops on missing credentials', async () => {
  const makeMockPage = (states) => {
    let idx = 0;
    return {
      async evaluate(fn, arg) {
        // Observe calls pass ERP321_NOTICE_304 string; fill calls pass {u, p}; 304 click passes notice string
        if (arg && typeof arg === 'object' && 'u' in arg) {
          return true;
        }
        if (typeof arg === 'string' && !fn.toString().includes('hasLoginForm') && fn.toString().includes('ant-modal-footer button')) {
          return undefined;
        }
        const cur = states[Math.min(idx, states.length - 1)];
        idx += 1;
        return cur;
      },
    };
  };

  const missingPage = makeMockPage([
    {url: `${ERP321_ORIGIN}/login.aspx`, hasLoginForm: true, hasPasswordInput: true},
  ]);
  const missing = await attemptErpPasswordLogin(missingPage, {
    scope: 'Main Warehouse',
    reader: async () => ({available: false, code: 'CREDENTIAL_NOT_ENROLLED'}),
    pause: async () => {},
  });
  assert.equal(missing.code, 'CREDENTIAL_NOT_ENROLLED');
  assert.equal(missing.loginAttempted, false);

  const flowPage = makeMockPage([
    {url: `${ERP321_ORIGIN}/login.aspx`, hasLoginForm: true, hasPasswordInput: true},
    {url: ERP321_ENTRY, notice304: true, hasPasswordInput: false},
    {url: ERP321_ENTRY, ready: true, notice304: false, hasPasswordInput: false},
  ]);
  const ok = await attemptErpPasswordLogin(flowPage, {
    scope: 'Main Warehouse',
    reader: async () => ({available: true, username: 'erp-user', password: 'erp-password'}),
    pause: async () => {},
  });
  assert.equal(ok.status, 'ready');
  assert.equal(ok.loginAttempted, true);
  assert.equal(ok.notice304Acked, true);
});
