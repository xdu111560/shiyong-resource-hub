'use strict';
// Scope the existing 2MB application limit to the avatar route only.
const fs = require('node:fs');
const cp = require('node:child_process');
const files = ['/etc/nginx/conf.d/shiyong.conf', '/etc/nginx/conf.d/shiyong-cyou.conf'];
const apply = process.argv.includes('--apply');
function patch(content) {
  const exact = content.match(/location\s*=\s*\/api\/visitor\/avatar\s*\{([^}]+)\}/);
  if (exact) {
    if (!/client_max_body_size\s+2m\s*;/.test(exact[1])) throw new Error('Existing avatar route has an unexpected limit');
    return content;
  }
  const block = /^([ \t]*)location\s+\/api\/\s*\{([\s\S]*?)^\1\}/m.exec(content);
  if (!block || !/proxy_pass\s+http:\/\/127\.0\.0\.1:4173;/.test(block[2])) throw new Error('Expected API proxy block not found');
  const indent = block[1];
  const specific = indent + '# Avatar uploads: same 2MB limit as the application.\n' + indent + 'location = /api/visitor/avatar {\n' + indent + '    client_max_body_size 2m;' + block[2] + indent + '}\n\n';
  return content.replace(block[0], specific + block[0]);
}
function main() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const plans = files.map((file) => {
    const resolved = fs.realpathSync(file);
    if (!resolved.startsWith('/etc/nginx/')) throw new Error('Unexpected nginx config path');
    const original = fs.readFileSync(resolved, 'utf8');
    return { file: resolved, original, next: patch(original), backup: resolved + '.before-avatar-' + stamp + '.bak' };
  }).filter((plan) => plan.original !== plan.next);
  if (!apply) { console.log(JSON.stringify({ apply, changedFiles: plans.map(p => p.file) })); return; }
  try {
    for (const plan of plans) fs.copyFileSync(plan.file, plan.backup);
    for (const plan of plans) fs.writeFileSync(plan.file, plan.next);
    cp.execFileSync('nginx', ['-t'], { stdio: 'pipe' });
    if (plans.length) cp.execFileSync('systemctl', ['reload', 'nginx'], { stdio: 'pipe' });
  } catch (error) {
    for (const plan of plans) if (fs.existsSync(plan.backup)) fs.copyFileSync(plan.backup, plan.file);
    throw error;
  }
  console.log(JSON.stringify({ apply, changedFiles: plans.map(p => p.file), backups: plans.map(p => p.backup), syntaxValid: true, reloaded: plans.length > 0 }));
}
if (require.main === module) main();
module.exports = { patch };
