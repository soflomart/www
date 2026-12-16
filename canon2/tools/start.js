// Отправляет второй набор текстов кошельком, которым записана модель. Запуск: START.bat
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { ROOT } from './layout.js';
// texts.json is the same set of files in one, for a copy without the folder canon
const one = path.join(ROOT, 'texts.json'), dir = path.join(ROOT, 'canon');
if (fs.existsSync(one)) { fs.mkdirSync(dir, { recursive: true }); for (const [f, t] of Object.entries(JSON.parse(fs.readFileSync(one, 'utf8')))) fs.writeFileSync(path.join(dir, path.basename(f)), t); }
const cluster = process.env.SROK_CLUSTER || 'mainnet', key = process.env.SROK_KEY || [path.join(ROOT, 'wallet.json'), path.join(ROOT, '..', 'wallet.json')].find((f) => fs.existsSync(f));
const run = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'tools', 'send.js'), '--cluster', cluster, '--key', key, '--rps', '3', ...a], { stdio: 'inherit', cwd: ROOT }).status;
console.log('\nSROK: второй набор текстов\n');
if (!key) { console.log('Не нашёл wallet.json в папке srok.'); process.exit(1); }
if (run() !== 0) process.exit(1);
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const a = await rl.question('Отправить эти тексты в ' + cluster + '? Отменить потом нельзя. Набери да и нажми Enter: ');
rl.close();
if (!/^(да|yes|y|д)$/i.test(a.trim())) { console.log('Ничего не отправлено.'); process.exit(0); }
for (let n = 0; n < 60; n++) {
  const st = run('--go', '--yes');
  if (st === 0) { console.log('\nГОТОВО. Тексты записаны. Можешь закрыть окно, сайт обновит Claude.'); process.exit(0); }
  if (st !== 3) break;
  console.log('\nСвязь прервалась. Ничего не нажимай, через 30 секунд продолжу.');
  await new Promise((r) => setTimeout(r, 30000));
}
console.log('\nОстановилось, всё сделанное сохранено. Скопируй Claude текст ошибки.');
