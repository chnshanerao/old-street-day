import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export async function createOfflineHtml() {
  const read = path => readFile(new URL(path, import.meta.url), 'utf8');
  const [html, css, engine, memoryEngine, scene, app] = await Promise.all([
    read('./index.html'), read('./src/styles.css'), read('./src/timing-engine.js'),
    read('./src/working-memory-engine.js'), read('./src/scene.js'), read('./src/app.js'),
  ]);
  const script = [engine, memoryEngine, scene, app]
    .map(source => source.replace(/^import [^\n]+ from '[^']+';\r?\n/gm, '').replace(/^export (?=(?:const|function|class)\b)/gm, ''))
    .join('\n');
  if (/^\s*(?:import|export)\s/m.test(script)) throw new Error('Unsupported module syntax in offline build');
  const safeScript = script.replace(/<\/script/gi, '<\\/script');
  return html
    .replace('  <link rel="stylesheet" href="/src/styles.css">', `<style>${css}</style>`)
    .replace('  <script type="module" src="/src/app.js"></script>', '')
    .replace('href="/" aria-label="老街的一天首页"', 'href="./index.html" aria-label="老街的一天首页"')
    .replace('</body>', `<script type="module">\n${safeScript}\n</script>\n</body>`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await mkdir(new URL('./dist/', import.meta.url), { recursive: true });
  await writeFile(new URL('./dist/index.html', import.meta.url), await createOfflineHtml());
  console.log('Offline engineering preview generated: dist/index.html');
}
