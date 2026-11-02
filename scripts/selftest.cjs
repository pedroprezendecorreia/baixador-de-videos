'use strict';
// Opens the real program (installed or unpacked), lets it paste links, press "Baixar tudo" and
// download, then checks what it reports and what landed in the folder. Screenshots of each
// screen go to <out>/<name>/shots.
//
//   node scripts/selftest.cjs --exe <path to BaixadorDeVideos.exe> --name local \
//     --links "http://127.0.0.1:8766/lista.html|http://127.0.0.1:8766/clip1.mp4" \
//     --format best --expect-done 4 [--expect-error-links 1] [--limit 2] [--out selftest] [--user-data dir]
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
const outRoot = path.resolve(args.out || 'selftest');
const dir = path.join(outRoot, args.name);
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
const cfg = {
  links: args.links.split('|').join('\n'),
  folder: path.join(dir, 'Videos'),
  format: args.format || 'best',
  screenshots: path.join(dir, 'shots'),
  out: path.join(dir, 'result.json'),
  userData: path.resolve(args['user-data'] || path.join(outRoot, 'userdata')),
  limit: Number(args.limit || 0),
  timeoutSec: Number(args.timeout || 900),
  show: true,
};
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg, null, 2));

const extra = process.platform === 'win32' ? [] : ['--no-sandbox'];
const child = spawn(path.resolve(args.exe), [...extra, ...(args.app ? [path.resolve(args.app)] : [])], {
  env: { ...process.env, BAIXADOR_SELFTEST: path.join(dir, 'config.json') },
  stdio: 'inherit',
});
const started = Date.now();
child.on('exit', (code) => {
  const secs = ((Date.now() - started) / 1000).toFixed(0);
  let r;
  try {
    r = JSON.parse(fs.readFileSync(cfg.out, 'utf8'));
  } catch (e) {
    console.error(`[${args.name}] no result (exit ${code}): ${e.message}`);
    process.exit(1);
  }
  const files = fs.existsSync(cfg.folder) ? fs.readdirSync(cfg.folder, { recursive: true }) : [];
  console.log(`[${args.name}] ${secs}s phase=${r.phase} counts=${JSON.stringify(r.counts)} message=${r.message || ''}`);
  for (const l of r.listing || []) console.log(`  link ${l.status} ${l.found} ${l.label} ${l.error || ''}`);
  for (const g of r.groups || []) {
    console.log(`  group "${g.title}" -> ${g.folder}`);
    for (const it of g.items) console.log(`    ${it.status.padEnd(8)} ${it.title}${it.size ? ' (' + it.size + ' bytes)' : ''}${it.note ? ' : ' + it.note : ''}`);
  }
  console.log('  files: ' + files.join(' | '));
  if (r.phase !== 'done') console.log((r.log || []).slice(-40).join('\n'));
  const problems = [];
  if (r.phase !== 'done') problems.push('phase ' + r.phase);
  if (args['expect-done'] && r.counts.done !== Number(args['expect-done'])) problems.push(`done ${r.counts.done} != ${args['expect-done']}`);
  if (args['expect-error-links'] && (r.listing || []).filter((l) => l.status === 'error').length !== Number(args['expect-error-links'])) problems.push('error links');
  if (args['expect-ext']) {
    const bad = (r.groups || []).flatMap((g) => g.items).filter((it) => it.status === 'done' && !String(it.file).endsWith(args['expect-ext']));
    if (bad.length) problems.push('wrong extension: ' + bad.map((b) => b.file).join(', '));
  }
  for (const s of ['1-pronto', '4-fim']) if (!fs.existsSync(path.join(cfg.screenshots, s + '.png'))) problems.push('no screenshot ' + s);
  if (problems.length) {
    console.error(`[${args.name}] FAILED: ${problems.join('; ')}`);
    process.exit(1);
  }
  console.log(`[${args.name}] OK`);
});
