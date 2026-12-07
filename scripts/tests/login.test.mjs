import test from 'node:test';
import assert from 'node:assert/strict';
import {
  credentialTarget,
  observePasswordSurface,
  loginChallengeObserved,
  attemptPasswordLogin,
} from '../password-login.mjs';
import {classifyLogin, validateOptions} from '../login.mjs';

test('credentialTarget hashes store deterministically with QianniuSkill.Qianniu prefix', () => {
  const t1 = credentialTarget('Demo Store');
  const t2 = credentialTarget('  Demo Store  ');
  assert.equal(t1, t2);
  assert.match(t1, /^QianniuSkill\.Qianniu:[a-f0-9]{32}$/);
  assert.throws(() => credentialTarget('   '), /Expected store missing/);
});

test('validateOptions enforces action, spaceId, and expectedStore', () => {
  const opts = validateOptions({action: 'Start', expectedStore: 'Demo Store', autoCredentials: true});
  assert.equal(opts.action, 'Start');
  assert.equal(opts.expectedStore, 'Demo Store');
  assert.equal(opts.autoCredentials, true);
  assert.throws(() => validateOptions({action: 'Resume', spaceId: 0, expectedStore: 'Demo Store'}));
  assert.throws(() => validateOptions({action: 'Start', expectedStore: ''}));
});

test('classifyLogin detects verification, rejection, login required, and verified workbench', () => {
  const ch = classifyLogin({
    url: 'https://loginmyseller.taobao.com/',
    snapshot: 'text "请完成安全验证"',
    expectedStore: 'Demo Store',
  });
  assert.equal(ch.code, 'VERIFICATION_REQUIRED');

  const rej = classifyLogin({
    url: 'https://loginmyseller.taobao.com/',
    snapshot: 'text "密码错误，请重新输入"',
    expectedStore: 'Demo Store',
  });
  assert.equal(rej.code, 'LOGIN_REJECTED');

  const req = classifyLogin({
    url: 'https://loginmyseller.taobao.com/',
    snapshot: 'text "密码登录"',
    expectedStore: 'Demo Store',
  });
  assert.equal(req.code, 'LOGIN_REQUIRED');

  const ready = classifyLogin({
    url: 'https://myseller.taobao.com/home.htm/SellManage/in_stock',
    snapshot: 'text "店铺名称：Demo Store"\nlink "商品管理"',
    expectedStore: 'Demo Store',
  });
  assert.equal(ready.status, 'ready');
  assert.equal(ready.code, 'SESSION_VERIFIED');
});

test('observePasswordSurface extracts isolated login iframe controls', () => {
  const snap = [
    'iframe [ref=1, url=https://login.taobao.com/member/login.jhtml]',
    '  textbox "账号" [ref=2, loc=css:input[name="fm-login-id"]]',
    '  textbox "密码" [ref=3, loc=css:input[name="fm-login-password"]]',
    '  button "登录" [ref=4, loc=role:button[name="登录"]]',
  ].join('\n');
  const surface = observePasswordSurface('https://loginmyseller.taobao.com/', snap);
  assert.equal(surface.trustedTop, true);
  assert.equal(surface.loginFrame, true);
  assert.deepEqual(surface.form, {
    key: 'https://loginmyseller.taobao.com/\nhttps://login.taobao.com/member/login.jhtml',
    username: '@2',
    password: '@3',
    submit: '@4',
  });
});

test('loginChallengeObserved detects OTP fields and challenge text', () => {
  assert.equal(loginChallengeObserved('请拖动滑块完成验证', ''), true);
  assert.equal(loginChallengeObserved('正常密码登录', '  textbox "短信验证码" [ref=9]'), true);
  assert.equal(loginChallengeObserved('欢迎登录', '  textbox "账号" [ref=1]'), false);
});

test('attemptPasswordLogin fills once, reaches workbench, and handles missing credentials', async () => {
  const loginSnap = [
    'text "密码登录"',
    'iframe [ref=1, url=https://login.taobao.com/member/login.jhtml]',
    '  textbox "账号" [ref=2, loc=css:input[name="fm-login-id"]]',
    '  textbox "密码" [ref=3, loc=css:input[name="fm-login-password"]]',
    '  button "登录" [ref=4, loc=role:button[name="登录"]]',
  ].join('\n');
  const readySnap = 'text "店铺名称：Demo Store"\nlink "商品管理"';

  const missing = await attemptPasswordLogin({
    url: async () => 'https://loginmyseller.taobao.com/',
    snapshot: async () => loginSnap,
  }, {
    url: 'https://loginmyseller.taobao.com/',
    snapshot: loginSnap,
    expectedStore: 'Demo Store',
    classify: classifyLogin,
    reader: async () => ({available: false, code: 'CREDENTIAL_NOT_ENROLLED'}),
    pause: async () => {},
  });
  assert.equal(missing.code, 'CREDENTIAL_NOT_ENROLLED');
  assert.equal(missing.loginAttempted, false);

  let submitted = false;
  const fills = [];
  const ok = await attemptPasswordLogin({
    url: async () => submitted ? 'https://myseller.taobao.com/home.htm/SellManage/in_stock' : 'https://loginmyseller.taobao.com/',
    snapshot: async () => submitted ? readySnap : loginSnap,
    fill: async (sel, val) => { fills.push([sel, val]); },
    click: async () => { submitted = true; },
  }, {
    url: 'https://loginmyseller.taobao.com/',
    snapshot: loginSnap,
    expectedStore: 'Demo Store',
    classify: classifyLogin,
    reader: async () => ({available: true, username: 'demo-user', password: 'demo-password'}),
    pause: async () => {},
  });
  assert.equal(ok.status, 'ready');
  assert.equal(ok.loginAttempted, true);
  assert.equal(fills.length, 2);
});
