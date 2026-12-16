// Chengeeker, 2026-12-16. GPL-2.0. See ../LICENSE.
const fs = require('node:fs/promises');
const path = require('node:path');

// Copy only these five public resources. Never publish the repository or build tree as assets.
const resources = ['admin/index.html', 'login/index.html', 'noADMIN/index.html', 'noKV/index.html', 'cdn-cgi/trace'];

async function preparePanel(root = path.resolve(__dirname, '..')) {
  const output = path.join(root, 'panel', 'assets');
  await fs.mkdir(output, {recursive: true});
  if ((await fs.lstat(output)).isSymbolicLink()) throw new Error('Unexpected assets symlink');
  const directories = resources.map(file => path.dirname(file));
  for (const entry of await fs.readdir(output, {withFileTypes: true})) {
    if (!entry.isDirectory() || !directories.includes(entry.name)) throw new Error('Unexpected asset ' + entry.name);
    for (const child of await fs.readdir(path.join(output, entry.name), {withFileTypes: true})) {
      const name = entry.name + '/' + child.name;
      if (!child.isFile() || !resources.includes(name)) throw new Error('Unexpected asset ' + name);
    }
  }
  for (const file of resources) {
    const dest = path.join(output, file);
    await fs.mkdir(path.dirname(dest), {recursive: true});
    const src = path.join(root, file);
    if (!(await fs.lstat(src)).isFile()) throw new Error('Invalid resource ' + file);
    if (file !== 'admin/index.html') {
      await fs.copyFile(src, dest);
      continue;
    }
    // Keep the existing one-file download available without suggesting it updates both services.
    const html = await fs.readFile(src, 'utf8');
    const copy = '复制最新Worker.js源码 到剪贴板';
    if (!html.includes(copy)) throw new Error('Review the panel source download control');
    await fs.writeFile(dest, html.replace(copy, '复制兼容单文件 Worker 源码'));
  }
}

module.exports = {preparePanel};
if (require.main === module) preparePanel().catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});
