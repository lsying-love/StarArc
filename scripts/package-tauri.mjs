// Package what Tauri built, including the loader used by Windows GNU builds.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const root = path.resolve(import.meta.dirname, '..');
const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const { productName, version } = read('src-tauri/tauri.conf.json');
if (version !== read('package.json').version || !/^\d+\.\d+\.\d+$/.test(version)) throw Error('版本号不一致');
const release = path.resolve(process.env.CARGO_TARGET_DIR || path.join(root, 'src-tauri/target'), 'release');
const installer = path.join(release, 'bundle/nsis', productName + '_' + version + '_x64-setup.exe');
const output = path.join(root, 'dist/release-v' + version);
const base = productName + '-' + version + '-win-x64';
const portable = productName + '-win32-x64';
const folder = path.join(output, portable);
const zip = path.join(output, base + '-portable.zip');
const setup = path.join(output, base + '-setup.exe');
const exe = productName + '.exe';
const files = [exe];
if (fs.existsSync(path.join(release, 'WebView2Loader.dll'))) files.push('WebView2Loader.dll');
if (process.platform !== 'win32' || !fs.existsSync(installer)) throw Error('请先完成 Windows x64 NSIS 构建。');
fs.mkdirSync(folder, {recursive:true});
for (const file of files) fs.copyFileSync(path.join(release, file), path.join(folder, file));
fs.copyFileSync(installer, setup);
// The Windows bsdtar zip writer only receives the release file allowlist.
execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'),
  ['-a', '-c', '-f', zip, ...files.map(f => path.join(portable, f))], {cwd:output, windowsHide:true});
const sums = [setup, zip].map(file => {
  const buffer = fs.readFileSync(file);
  console.log(path.basename(file), (buffer.length / 1048576).toFixed(2), 'MiB');
  return createHash('sha256').update(buffer).digest('hex') + '  ' + path.basename(file) + '\n';
});
fs.writeFileSync(path.join(output, 'SHA256SUMS.txt'), sums.join(''));
