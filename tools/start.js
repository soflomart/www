// Ведёт по шагам: кошелёк, пополнение, проба, отправка. Запуск: START.bat или node tools/start.js
// Ключ остаётся в файле wallet.json в этой папке. По сети он никуда не уходит: уходят только подписи.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { Rpc, unb58 } from '../site/chain.js';
import { ROOT, makeModel, release, releaseAddress, count } from './layout.js';
import { loadKey, keyOf } from './tx.js';

const cluster = process.env.SROK_CLUSTER || 'mainnet', PUBLIC = { mainnet: 'https://api.mainnet.solana.com', devnet: 'https://api.devnet.solana.com', local: 'http://127.0.0.1:8899' }[cluster];
const file = path.join(ROOT, 'wallet.json'), rpcFile = path.join(ROOT, 'state', 'rpc.txt'), site = path.join(ROOT, 'site', 'chain.json');
const say = (s = '') => console.log(s), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const head = (n, s) => say(`\n========================================\n  ШАГ ${n}. ${s}\n========================================\n`);

function ask(q, hidden) {
  return new Promise((ok) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let mute = false;
    const write = rl._writeToOutput.bind(rl);
    rl._writeToOutput = (s) => { if (!mute) write(s); };
    rl.on('SIGINT', () => { rl.close(); say('\nОстановлено.'); process.exit(1); });
    rl.question(q, (a) => { rl.close(); if (hidden) say(); ok(a.trim()); });
    mute = !!hidden;
  });
}
const save = (b) => fs.writeFileSync(file, JSON.stringify([...b]), { mode: 0o600, flag: 'wx' });

async function wallet() {
  if (fs.existsSync(file)) { const k = loadKey(file); say('Кошелёк уже есть, беру его.'); return k; }
  say('  1  Создать новый кошелёк (лучше так: твой основной кошелёк не участвует)');
  say('  2  Вставить приватный ключ своего кошелька\n');
  for (;;) {
    const a = (await ask('Набери 1 или 2 и нажми Enter: ')) || '1';
    if (a === '1') {
      const { privateKey, publicKey } = generateKeyPairSync('ed25519');
      save(Buffer.concat([privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32), publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)]));
      say('\nГотово. Ключ лежит в файле wallet.json в этой папке. Сделай его копию и никому не показывай.');
      return loadKey(file);
    }
    if (a !== '2') continue;
    say('\nВставь приватный ключ и нажми Enter. На экране он не появится, это нормально.');
    const s = await ask('Ключ: ', true);
    if (s.split(/\s+/).length >= 12 && !s.startsWith('[')) { say('Это похоже на seed-фразу. Её вводить нельзя нигде. Нужен приватный ключ одного кошелька.\n'); continue; }
    try {
      const b = Buffer.from(s.startsWith('[') ? JSON.parse(s) : unb58(s));
      if (b.length !== 64) throw new Error();
      keyOf(b); save(b);
      say('Ключ подошёл. Он сохранён в файле wallet.json в этой папке.');
      return loadKey(file);
    } catch { say('Это не приватный ключ Solana. Проверь, что он скопирован целиком.\n'); }
  }
}

async function server() {
  let was = '';
  try { was = fs.readFileSync(rpcFile, 'utf8').trim(); } catch { /* ещё не было */ }
  for (;;) {
    const url = was || (await ask('RPC-адрес (если его нет, просто нажми Enter): ')) || PUBLIC;
    was = '';
    if (!/^https?:\/\//.test(url)) { say('Адрес должен начинаться с https://\n'); continue; }
    try {
      await new Rpc(url, { tries: 3 }).call('getSlot');
      fs.mkdirSync(path.dirname(rpcFile), { recursive: true });
      fs.writeFileSync(rpcFile, url);
      say('Связь с сетью есть.');
      return url;
    } catch (e) { say(`Сервер не отвечает (${e.message}). Возьми бесплатный RPC-адрес у провайдера, например Helius или QuickNode, и вставь его сюда.\n`); }
  }
}

const send = (url, ...more) => spawnSync(process.execPath, [path.join(ROOT, 'tools', 'send.js'), '--cluster', cluster, '--key', file, '--rpc', url, '--rps', url === PUBLIC ? '3.6' : '8', ...more], { stdio: 'inherit', cwd: ROOT }).status;

async function main() {
  say('\nSROK: запись модели в Solana (' + cluster + ')\nОстановить в любой момент: Ctrl+C. Запустишь снова, и всё продолжится с того же места.');
  head(1, 'КОШЕЛЁК');
  const key = await wallet();
  head(2, 'СВЯЗЬ С СЕТЬЮ');
  const url = await server(), rpc = new Rpc(url, { rps: 2 });
  head(3, 'ПОПОЛНЕНИЕ');
  say('Готовлю файлы модели. В первый раз скачается 93 МБ.');
  await makeModel(() => {});
  const rel = release(), addr = releaseAddress(key.address, rel.model);
  const state = path.join(ROOT, 'state', cluster + '.' + key.address + '.jsonl');
  const paid = fs.existsSync(state) ? fs.readFileSync(state, 'utf8').split('\n').filter((l) => l.includes('"ok"')).length : 0;
  const all = rel.pieces.reduce((s, p) => s + count(p.bytes), 0) + 40, want = Math.max(0, all - paid) * 5000 + 2000000;
  fs.writeFileSync(path.join(ROOT, 'for-claude.txt'), `network: ${cluster}\naddress: ${key.address}\nrelease: ${addr}\n`);
  say(`\nАдрес кошелька:\n\n    ${key.address}\n`);
  const bal = async () => (await rpc.call('getBalance', [key.address, { commitment: 'confirmed' }])).value;
  let have = await bal();
  if (have < want) {
    say(`На нём ${(have / 1e9).toFixed(4)} SOL. Переведи на этот адрес ${(Math.ceil((want - have) / 1e7) / 100 + 0.01).toFixed(2)} SOL. Я жду, окно не закрывай.`);
    while (have < want) { await sleep(8000); have = await bal().catch(() => have); }
  }
  say(`Денег хватает: ${(have / 1e9).toFixed(4)} SOL.`);
  say('\nВ папке появился файл for-claude.txt. Скинь его Claude, чтобы на сайте включился живой трекер. Ключа в нём нет.');
  head(4, 'ПРОБА');
  if (paid >= 2) say('Проба уже пройдена раньше, пропускаю.');
  else say('Отправлю 2 транзакции (0,00001 SOL) и прочитаю их обратно.' + (cluster === 'mainnet' ? ' Когда спросит, набери MAINNET.' : ''));
  if (paid < 2 && send(url, '--try') !== 0) { say('\nПроба не прошла, остальное не отправлено. Скопируй Claude текст ошибки.'); return; }
  head(5, 'ОТПРАВКА ВСЕЙ МОДЕЛИ');
  say('Расход около 0,095 SOL, отменить потом нельзя. Компьютер не должен уснуть.');
  if (!/^(да|yes|y|д)$/i.test(await ask(paid > 2 ? `Уже записано ${paid}. Продолжать? Набери да и нажми Enter: ` : 'Проба прошла. Отправлять всё? Набери да и нажми Enter: '))) { say('Хорошо, остальное не отправлено. Запусти снова, когда решишь.'); return; }
  for (let n = 1; ; n++) {
    const st = send(url, '--go', '--yes');
    if (st === 0) break;
    if (st !== 3 || n >= 200) { say('\nОтправка остановилась, всё сделанное сохранено. Скопируй Claude текст ошибки.'); return; }
    say('\nСвязь прервалась. Ничего не нажимай: через 30 секунд продолжу сам с того же места.');
    await sleep(30000);
  }
  const c = JSON.parse(fs.readFileSync(site, 'utf8'));
  say(`\nГОТОВО. Вся модель записана в Solana.\n\nПодпись манифеста: ${c.manifest}\n\nОсталось обновить сайт: скинь Claude файл chain.json из папки site.`);
}
main().catch((e) => { say('\nОшибка: ' + e.message + '\nЗапусти ещё раз. Если повторится, скопируй этот текст Claude.'); process.exitCode = 1; });
