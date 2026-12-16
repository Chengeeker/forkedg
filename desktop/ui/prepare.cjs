// GPL-2.0. Run in packaging CI after npm ci in desktop/. No runtime network access is needed.
const fs = require('node:fs/promises');
const path = require('node:path');

async function prepare(dependencies = path.join(__dirname, '..', 'node_modules'), destination = path.join(__dirname, 'vendor')) {
  const {vendorFiles} = await import('../ui.mjs');
  const qr = path.join(dependencies, '@keeex', 'qrcodejs-kx');
  const leaflet = path.join(dependencies, 'leaflet');
  for (const [root, version, name] of [[qr, '1.0.2', 'qrcode'], [leaflet, '1.9.4', 'leaflet']]) {
    const manifest = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
    if (manifest.version !== version) throw new Error('Unexpected ' + name + ' version, expected ' + version);
    await fs.mkdir(destination, {recursive: true});
    const files = await fs.readdir(root);
    const license = files.find(file => /^licen[cs]e(?:\.(?:txt|md))?$/i.test(file));
    if (license) await fs.copyFile(path.join(root, license), path.join(destination, name + '-LICENSE.txt'));
  }
  for (const file of vendorFiles) {
    const target = path.join(destination, file);
    const source = file === 'qrcode.min.js'
      ? path.join(qr, (await fs.readdir(qr)).includes(file) ? file : 'qrcode.js')
      : path.join(leaflet, 'dist', file);
    await fs.mkdir(path.dirname(target), {recursive: true});
    await fs.copyFile(source, target);
  }
}

module.exports = {prepare};
if (require.main === module) prepare().catch(error => { console.error(error); process.exitCode = 1; });
