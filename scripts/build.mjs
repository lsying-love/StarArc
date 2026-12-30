import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createPackageFromFiles } from '@electron/asar';
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit';

const root = path.resolve(import.meta.dirname, '..');
const runtime = path.join(root, 'node_modules', 'electron', 'dist');
const dist = path.join(root, 'dist');
const folder = 'StarArc-win32-x64';
const output = path.join(dist, folder);
const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const { productName, version } = manifest;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('请使用 major.minor.patch 版本号。');

async function buildExecutable() {
  // Regenerating PE resources creates an unsigned application. The Electron
  // installation stays untouched and its license files travel with the app.
  const exe = NtExecutable.from(await readFile(path.join(runtime, 'electron.exe')), { ignoreCert: true });
  if (exe.newHeader.fileHeader.machine !== 0x8664) throw new Error('需要 Windows x64 版 Electron。');
  const resources = NtExecutableResource.from(exe);
  const icons = Data.IconFile.from(await readFile(path.join(root, 'ui/assets/stararc.ico')));
  const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
  const versions = Resource.VersionInfo.fromEntries(resources.entries);
  if (!icons.icons.length || !groups.length || !versions.length) throw new Error('缺少图标或版本资源。');
  for (const { id, lang } of groups) {
    Resource.IconGroupEntry.replaceIconsForResource(resources.entries, id, lang, icons.icons.map(icon => icon.data));
  }
  for (const info of versions) {
    info.setFileVersion(version + '.0');
    info.setProductVersion(version + '.0');
    for (const language of info.getAllLanguagesForStringValues()) {
      info.setStringValues(language, {
        CompanyName: productName,
        ProductName: productName,
        InternalName: productName,
        OriginalFilename: 'StarArc.exe',
        FileDescription: productName + ' · 星屿',
        FileVersion: version + '.0',
        ProductVersion: version
      });
    }
    info.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(exe);
  await writeFile(path.join(output, 'StarArc.exe'), Buffer.from(exe.generate()));
}

async function packageApp() {
  const files = ['package.json', 'main.cjs', 'preload.cjs'].map(file => path.join(root, file));
  for (const dir of ['ui', 'lib', 'data']) {
    const base = path.join(root, dir);
    files.push(base);
    for (const file of await readdir(base, { recursive: true })) files.push(path.join(base, file));
  }
  await createPackageFromFiles(root, path.join(output, 'resources/app.asar'), files.sort());
}

// Track the actual runtime inputs so a rebuild cannot include unrelated files
// left in the output directory. No recursive deletion or temporary tree needed.
const archiveFiles = ['StarArc.exe', 'resources/app.asar'];
await mkdir(path.join(output, 'resources'), { recursive: true });
for (const entry of await readdir(runtime, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const src = path.join(entry.parentPath, entry.name);
  const file = path.relative(runtime, src).replaceAll('\\', '/');
  if (file === 'electron.exe' || file === 'resources/default_app.asar' || file === 'resources/app.asar') continue;
  if (file.startsWith('locales/') && !/^locales\/(en|zh)(-[A-Za-z]+)?\.pak$/.test(file)) continue;
  const dest = path.join(output, file);
  await mkdir(path.dirname(dest), { recursive: true });
  await copyFile(src, dest);
  archiveFiles.push(file);
}
await packageApp();
await buildExecutable();
console.log('已生成', path.join(output, 'StarArc.exe'));

if (!process.argv.includes('--no-zip')) {
  const zip = 'StarArc-' + version + '-win-x64.zip';
  execFileSync('tar.exe', ['-a', '-cf', zip, ...archiveFiles.sort().map(file => folder + '/' + file)],
    { cwd: dist, windowsHide: true, stdio: 'inherit' });
  console.log('已生成', path.join(dist, zip));
}
