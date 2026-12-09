const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');

test('sleeping tab waits for Accounts, rereads cookies, and sends one renewal for concurrent calls', async () => {
  const window = new EventTarget();
  const frame = new EventTarget();
  let sent = 0;
  frame.contentWindow = { postMessage(message, target) {
    assert.equal(message.type, 'REFRESH_TOKEN');
    assert.equal(target, 'https://accounts.example.com');
    sent++;
  } };
  const document = { createElement: () => frame, body: { appendChild() {} }, cookie: '' };
  window.location = new URL('https://app.example.com');
  const context = { document, window, atob, URL, setTimeout, clearTimeout };
  vm.runInNewContext(fs.readFileSync(require.resolve('../session-connector'), 'utf8'), context);
  const read = window.createAccountsConnector('https://accounts.example.com/', 'frame');
  const token = seconds => 'header.' + Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + seconds })).toString('base64url') + '.sig';
  document.cookie = 'tcjwt=' + token(-1);
  const first = read();
  const second = read();
  assert.equal(first, second);
  frame.dispatchEvent(new Event('load'));
  assert.equal(sent, 1);
  const reply = (source, origin) => window.dispatchEvent(Object.assign(new Event('message'), {
    data: {type: 'SUCCESS'}, source, origin,
  }));
  reply({}, 'https://accounts.example.com');
  reply(frame.contentWindow, 'https://other.example.com');
  const fresh = token(86400);
  document.cookie = 'tcjwt=' + fresh;
  reply(frame.contentWindow, 'https://accounts.example.com');
  assert.equal(await first, fresh);
  assert.equal(await read(), fresh);
  assert.equal(sent, 1);
});
