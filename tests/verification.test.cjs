const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const hasVerifiedEmail = require('../web-assets/js/email-verification');

function accounts(claims, search = '', cookieToken, hostname = 'accounts-auth0.topcoder-dev.com') {
  const writes = [], redirects = [], messages = [], errors = [];
  const location = { search, protocol: 'https:', host: hostname, hostname, assign: value => redirects.push(value), replace: value => redirects.push(value) };
  const jar = new Map(cookieToken ? [['tcjwt', cookieToken]] : []);
  const elements = { 'page-title-heading': {}, loading_message_p: { appendChild(link) { this.link = link; } } };
  const document = { getElementById: id => elements[id], createElement: () => ({}), getElementsByTagName: () => ({ item: () => ({ appendChild() {} }) }) };
  Object.defineProperty(document, 'cookie', { get: () => [...jar].map(pair => pair.join('=')).join('; '), set(value) { writes.push(value); const [name, data] = value.split(';')[0].split('='); jar.set(name, data); } });
  const context = vm.createContext({ window: { location, parent: { postMessage: message => messages.push(message.type) } }, location, document, hasVerifiedEmail, console: { log() {}, error: (...args) => errors.push(args) }, URL, clearInterval() {}, setInterval() {}, atob: value => Buffer.from(value, 'base64').toString('binary') });
  const source = fs.readFileSync(require.resolve('../web-assets/js/setupAuth0WithRedirect.js'), 'utf8')
    .replace('    init();', '    return { storeToken, receiveMessage, isLoggedIn, _init, setAuth(value) { auth0 = value; } };');
  vm.runInContext(source + '\nthis.api = authSetup();', context);
  const token = `header.${Buffer.from(JSON.stringify({ iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, ...claims })).toString('base64url')}.signature`;
  const auth = { getIdTokenClaims: async () => ({ ...claims, __raw: token }), getTokenSilently: async () => token };
  context.api.setAuth(auth);
  return { ...context.api, auth, token, elements, writes, redirects, messages, errors, refresh() { context.api.receiveMessage({ data: { type: 'REFRESH_TOKEN' }, origin: 'https://www.topcoder-dev.com', source: context.window.parent }); } };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

for (const value of [undefined, false, 'true', 1, null]) {
  test(`accounts rejects active member with invalid verification ${value}`, async () => {
    const page = accounts({ active: true, email_verified: value });
    page.storeToken();
    await flush();
    assert.ok(page.redirects[0].endsWith('/activation_required.html'));
    assert.ok(page.writes.every(value => value.includes('1970')));
  });
}

test('verified active member can establish cookies', async () => {
  const page = accounts({ active: true, emailVerified: true });
  page.storeToken();
  await flush();
  assert.ok(page.writes.some(value => value.startsWith(`tcjwt=${page.token}`)));
  assert.equal(page.redirects.length, 0);
});

test('cached unverified cookie cannot satisfy iframe refresh', async () => {
  const first = accounts({ active: true });
  const page = accounts({}, '', first.token);
  assert.equal(page.isLoggedIn(), false);
  page.refresh();
  await flush();
  assert.deepEqual(page.messages, ['FAILURE']);
  assert.ok(page.writes.some(value => value.startsWith('tcjwt=') && value.includes('1970')));
});

test('identity verification error opens activation page without starting login again', () => {
  const page = accounts({}, '?error=access_denied&error_description=EMAIL_VERIFICATION_REQUIRED&state=test');
  page._init(page.auth);
  assert.ok(page.redirects[0].endsWith('/activation_required.html'));
});

test('verification rejects attacker namespaces, conflicts, and machine flags in browsers', () => {
  for (const payload of [{ 'https://attacker.example/emailVerified': true }, { email_verified: false, emailVerified: true }, { isMachine: true }]) assert.equal(hasVerifiedEmail(payload), false);
  assert.equal(hasVerifiedEmail({ 'https://topcoder.com/emailVerified': true }), true);
});

test('connector rejects cached and refreshed tokens without verification', async () => {
  const payload = { handle: 'member', exp: Math.floor(Date.now() / 1000) + 300 };
  const source = fs.readFileSync(require.resolve('../src/connector-wrapper.js'), 'utf8').replace(/export (async )?function /g, '$1function ');
  const context = vm.createContext({ require(name) {
    if (name.includes('email-verification')) return hasVerifiedEmail;
    if (name.includes('session-connector')) return () => async () => 'token';
    if (name === './token') return { decodeToken: () => payload };
    throw new Error(name);
  }, console });
  vm.runInContext(source + '\nconfigureConnector({ connectorUrl: "https://accounts.example.com" }); this.getFreshToken = getFreshToken;', context);
  await assert.rejects(context.getFreshToken(), /EMAIL_VERIFICATION_REQUIRED/);
  payload.emailVerified = true;
  assert.equal(await context.getFreshToken(), 'token');
});

const issued = Math.floor(Date.now() / 1000) - 120;
const member = { active: true, email_verified: true, iat: issued };
const fresh = { ...member, exp: issued + 86400 };
const legacy = { ...member, exp: issued + 172800 };
const destination = 'https://engagements.topcoder-dev.com/work/23?a=1&b=a%26b#review';
const entry = '?recoverSession=1&retUrl=' + encodeURIComponent(destination);

test('recovery replaces the old cookies silently at the 24-hour boundary and restores the exact URL', async () => {
  const page = accounts(fresh, entry, accounts(legacy).token);
  page.auth.getTokenSilently = async options => assert.equal(options.ignoreCache, true);
  await page._init(page.auth);
  assert.equal(page.writes.filter(value => value.includes('1970')).length, 2);
  assert.ok(page.writes.some(value => value.startsWith('tcjwt=' + page.token)));
  assert.deepEqual(page.redirects, [destination]);
});

test('a stale silent result prompts once and a second stale result stops at Accounts', async () => {
  const page = accounts(legacy, entry + '&utm_source=wipro', accounts(legacy).token);
  const prompts = [];
  page.auth.loginWithRedirect = async options => prompts.push(options);
  await page._init(page.auth);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].prompt, 'login');
  assert.equal(prompts[0].utm_source, 'wipro');
  const callback = new URL(prompts[0].redirect_uri);
  assert.equal(callback.searchParams.get('appUrl'), destination);
  for (const [claims, accepted] of [[legacy, false], [fresh, true]]) {
    const returned = accounts(claims, callback.search + '&code=code&state=state');
    returned.auth.handleRedirectCallback = async () => ({});
    returned.auth.loginWithRedirect = async options => prompts.push(options);
    await returned._init(returned.auth);
    assert.equal(prompts.length, 1);
    assert.deepEqual(returned.redirects, accepted ? [destination] : []);
    if (!accepted) {
      assert.match(returned.elements['page-title-heading'].textContent, /could not be completed/);
      assert.equal(returned.writes.length, 0);
      const retry = new URL(returned.elements.loading_message_p.link.href);
      assert.equal(retry.searchParams.get('retUrl'), destination);
      assert.equal(retry.searchParams.get('recoverSession'), '1');
    }
  }
});

test('silent login failure prompts, and an activation error takes precedence', async () => {
  const page = accounts(fresh, entry);
  let prompts = 0;
  page.auth.loginWithRedirect = async () => { prompts++; };
  page.auth.getTokenSilently = async () => { throw new Error('login_required'); };
  await page._init(page.auth);
  assert.equal(prompts, 1);
  page.auth.getTokenSilently = async () => { throw new Error('EMAIL_VERIFICATION_REQUIRED'); };
  await page._init(page.auth);
  assert.equal(prompts, 1);
  assert.ok(page.redirects[0].endsWith('/activation_required.html'));
});

test('a callback error stops and an untrusted return URL cannot start recovery', async () => {
  const page = accounts(fresh, '?recoverSession=1&appUrl=' + encodeURIComponent(destination) + '&error=access_denied&state=s');
  page.auth.handleRedirectCallback = async () => { throw new Error('cancelled'); };
  await page._init(page.auth);
  assert.match(page.elements['page-title-heading'].textContent, /could not be completed/);
  const other = accounts(fresh, '?recoverSession=1&retUrl=https%3A%2F%2Fexample.org');
  await other._init(other.auth);
  assert.match(other.elements['page-title-heading'].textContent, /could not be completed/);
  assert.deepEqual(other.redirects, []);
});

test('dev iframe renews an overlong cookie and refuses an incompatible replacement', async () => {
  const old = accounts(legacy).token;
  for (const [claims, expected] of [[fresh, 'SUCCESS'], [legacy, 'FAILURE']]) {
    const page = accounts(claims, '', old);
    assert.equal(page.isLoggedIn(), false);
    page.auth.getTokenSilently = async options => assert.equal(options.ignoreCache, true);
    page.refresh();
    await flush();
    assert.deepEqual(page.messages, [expected]);
  }
  assert.equal(accounts(legacy, '', old, 'accounts-auth0.topcoder.com').isLoggedIn(), false);
  assert.equal(accounts(fresh, '', accounts(fresh).token, 'accounts-auth0.topcoder.com').isLoggedIn(), true);
});

for (const hostname of ['accounts-auth0.topcoder.com', 'accounts-auth0.topcoder-dev.com']) {
  test('renews after both one-day cookies expire on ' + hostname, async () => {
    const page = accounts({ ...fresh, 'https://topcoder.com/tcsso': 'new-sso' }, '', undefined, hostname);
    let exchanges = 0;
    page.auth.getTokenSilently = async options => { exchanges++; assert.equal(options.ignoreCache, true); };
    page.refresh();
    page.refresh();
    await flush();
    assert.equal(exchanges, 1);
    assert.deepEqual(page.messages, ['SUCCESS', 'SUCCESS']);
    for (const [key, value] of [['tcjwt', page.token], ['tcsso', 'new-sso']]) {
      const cookie = page.writes.find(line => line.startsWith(key + '=' + value + ';'));
      assert.ok(cookie.includes('expires=' + new Date(fresh.exp * 1000).toUTCString()));
      assert.match(cookie, /Secure; SameSite=Lax; path=\//);
    }
  });
}
test('a rejected grant leaves cookies untouched and reports failure', async () => {
  const page = accounts(fresh);
  page.auth.getTokenSilently = async () => { throw Object.assign(new Error('revoked'), { error: 'invalid_grant' }); };
  page.refresh();
  await flush();
  assert.deepEqual(page.messages, ['FAILURE']);
  assert.deepEqual(page.writes, []);
});

test('failed interactive callback reports a safe reason and offers a fresh login', async () => {
  const page = accounts(fresh, '?appUrl=' + encodeURIComponent(destination) + '&code=private-code&state=private-state');
  page.auth.isAuthenticated = async () => false;
  page.auth.handleRedirectCallback = async () => { throw Object.assign(new Error('Invalid state'), { details: 'private-details' }); };
  page._init(page.auth);
  await flush();
  assert.match(page.elements['page-title-heading'].textContent, /could not be completed/);
  assert.deepEqual(JSON.parse(JSON.stringify(page.errors)), [
    ['[tc-auth-lib] handleRedirectCallback() error', { reason: 'invalid_state', hasCode: true, hasState: true }]
  ]);
  const retry = new URL(page.elements.loading_message_p.link.href);
  assert.deepEqual([...retry.searchParams], [['retUrl', destination]]);
  assert.equal(page.writes.length, 0);
});

test('production recovery returns to the exact production URL and rejects dev destinations', async () => {
  const url = 'https://work.topcoder.com/tasks?project=42#details';
  const prod = 'accounts-auth0.topcoder.com';
  const page = accounts(fresh, '?recoverSession=1&retUrl=' + encodeURIComponent(url), accounts(legacy).token, prod);
  await page._init(page.auth);
  assert.deepEqual(page.redirects, [url]);
  const crossEnvironment = accounts(fresh, entry, undefined, prod);
  await crossEnvironment._init(crossEnvironment.auth);
  assert.deepEqual(crossEnvironment.redirects, []);
  assert.match(crossEnvironment.elements['page-title-heading'].textContent, /could not be completed/);
});
