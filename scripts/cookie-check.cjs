'use strict';
// Checks that cookies read from the browser (DevTools format) are accepted by Electron's
// session, as the "sign in with Edge/Chrome" flow needs. Run: npx electron scripts/cookie-check.cjs
const { app, session } = require('electron');
const B = require('../src/main/browser-login.cjs');

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const s = session.fromPartition('cookie-check');
  const cookies = [
    { name: 'sessionid', value: 'v', domain: '.instagram.com', path: '/', secure: true, httpOnly: true, session: false, expires: 1900000000, sameSite: 'Lax' },
    { name: 'ds_user_id', value: '42', domain: '.instagram.com', path: '/', secure: true, httpOnly: false, session: false, expires: 1900000000, sameSite: 'None' },
    { name: 'csrftoken', value: 't', domain: '.instagram.com', path: '/', secure: true, httpOnly: false, session: false, expires: 1900000000.5, sameSite: 'Strict' },
    { name: 'mid', value: 'm', domain: 'www.instagram.com', path: '/', secure: true, httpOnly: false, session: true, expires: -1 },
    { name: 'SAPISID', value: 'z', domain: '.google.com', path: '/', secure: true, httpOnly: false, session: false, expires: 1900000000 },
    { name: 'SAPISID', value: 'y', domain: '.youtube.com', path: '/', secure: true, httpOnly: false, session: false, expires: 1900000000 },
  ];
  let bad = 0;
  for (const c of cookies) {
    try {
      await s.cookies.set(B.toElectronCookie(c));
    } catch (e) {
      bad++;
      console.log(`FAIL set ${c.name}@${c.domain}: ${e.message}`);
    }
  }
  // What a request to the site would carry (host-only cookies included).
  const ig = (await s.cookies.get({ url: 'https://www.instagram.com/' })).map((c) => c.name).sort();
  const yt = (await s.cookies.get({ url: 'https://www.youtube.com/' })).map((c) => c.name);
  console.log('instagram.com:', ig.join(', '), '| youtube.com:', yt.join(', '));
  if (ig.join() !== 'csrftoken,ds_user_id,mid,sessionid' || yt.join() !== 'SAPISID') bad++;
  console.log(bad ? 'cookie-check FAILED' : 'cookie-check passed');
  app.exit(bad ? 1 : 0);
});
