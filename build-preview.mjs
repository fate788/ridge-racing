import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const path = name => new URL(name, import.meta.url);
const dest = resolve(process.argv[2] ?? 'dist');
await mkdir(join(dest, 'shared'), { recursive: true });

const htmlFile = path('web/index.html');
const html = (await readFile(htmlFile, 'utf8'))
  .replace('<head>', '<head>\n  <meta name="race-mode" content="practice">')
  .replace('href="/styles.css"', 'href="./styles.css"')
  .replace('src="/app.mjs"', 'src="./app.js"')
  .replace('两人同场跑一圈，依次通过检查点，先冲线获胜。', '单人挑战松脊赛道，顺序过点并跑完一圈。')
  .replace('最多 2 人', '单人练习')
  .replace('比赛大厅', '练习准备');
await writeFile(join(dest, 'index.html'), html);
await copyFile(path('web/styles.css'), join(dest, 'styles.css'));
await copyFile(path('shared/race.mjs'), join(dest, 'shared/race.js'));
for (const name of ['app', 'renderer']) {
  const code = (await readFile(path('web/' + name + '.mjs'), 'utf8'))
    .replaceAll('../shared/race.mjs', './shared/race.js')
    .replaceAll('/shared/race.mjs', './shared/race.js')
    .replaceAll('./renderer.mjs', './renderer.js');
  await writeFile(join(dest, name + '.js'), code);
}
