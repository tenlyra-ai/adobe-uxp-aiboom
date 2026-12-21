import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

const RUNTIME_FILES = ['index.html', 'main.js', 'mcpClient.js'];
const ICON_FILES = ['icons/icon-23.png', 'icons/icon-23@2x.png', 'icons/icon-48.png', 'icons/icon-48@2x.png'];

const TARGETS = [
  { name: 'premiere', manifestFile: 'manifest.json' },
  { name: 'photoshop', manifestFile: 'manifest.photoshop.json' },
];

fs.mkdirSync(DIST, { recursive: true });

for (const target of TARGETS) {
  const manifestPath = path.join(ROOT, target.manifestFile);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), `aiboom-uxp-${target.name}-`));
  try {
    fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    for (const rel of RUNTIME_FILES) {
      fs.copyFileSync(path.join(ROOT, rel), path.join(stage, rel));
    }
    fs.mkdirSync(path.join(stage, 'icons'), { recursive: true });
    for (const rel of ICON_FILES) {
      fs.copyFileSync(path.join(ROOT, rel), path.join(stage, rel));
    }
    const outName = `aiboom-${target.name}-${manifest.id}-${manifest.version}.ccx`;
    const outPath = path.join(DIST, outName);
    fs.rmSync(outPath, { force: true });
    execFileSync('zip', ['-r', '-q', outPath, 'manifest.json', ...RUNTIME_FILES, 'icons'], { cwd: stage });
    const listing = execFileSync('unzip', ['-Z1', outPath], { encoding: 'utf8' }).trim().split('\n');
    if (!listing.includes('manifest.json')) {
      throw new Error(`Invalid CCX ${outName}: manifest.json not at ZIP root`);
    }
    console.log(`Built ${outName} (${listing.length} entries, id=${manifest.id}, host=${manifest.host.app}>=${manifest.host.minVersion})`);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
