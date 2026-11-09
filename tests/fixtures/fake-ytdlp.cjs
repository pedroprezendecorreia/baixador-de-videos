#!/usr/bin/env node
'use strict';
// A stand-in for yt-dlp in the tests: "downloads" each link of the batch file by writing a small
// file, and answers YouTube's robot check for one video while a marker file exists.
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const batch = args[args.indexOf('--batch-file') + 1];
const out = args[args.indexOf('-o') + 1];
const state = process.env.FAKE_YTDLP_STATE;
const links = fs.readFileSync(batch, 'utf8').split('\n').filter(Boolean);
const log = path.join(state, 'calls.txt');
fs.appendFileSync(log, links.map((l) => l.split('v=')[1]).join(',') + '\n');
(async () => {
for (const link of links) {
  // Like the real one, a short pause between videos (so being stopped lands in between).
  await new Promise((r) => setTimeout(r, 300));
  const id = link.split('v=')[1];
  const always = fs.existsSync(path.join(state, 'bot-always-' + id));
  if (always || fs.existsSync(path.join(state, 'bot-' + id))) {
    if (!always) fs.rmSync(path.join(state, 'bot-' + id));
    console.log(`ERROR: [youtube] ${id}: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.`);
    // The real yt-dlp would go on (--ignore-errors) and fail the next ones too.
    continue;
  }
  const file = out.replace('%(title).150B', 'Video ' + id).replace('%(id)s', id).replace('%(ext)s', 'mp4');
  console.log(`BXSTART ${id} NA 18`);
  fs.writeFileSync(file, 'x'.repeat(1000));
  console.log(`BXDONE ${id} NA ${JSON.stringify(file)}`);
}
})();
