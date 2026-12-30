import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rmdir, writeFile } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createPackageFromFiles } from '@electron/asar';
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit';

const root = path.resolve(import.meta.dirname, '..');
const runtime = path.join(root, 'node_modules', 'electron', 'dist');
const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const { productName, version } = manifest;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('请使用 major.minor.patch 版本号。');
const dist = path.join(root, 'dist', 'release-v' + version);
const folder = 'StarArc-win32-x64';
const output = path.join(dist, folder);
const compact = process.argv.includes('--compact');
const archiveDir = compact ? path.join(dist, 'compact') : dist;

function find7Zip() {
  if (process.env.SEVEN_ZIP) return path.resolve(process.env.SEVEN_ZIP);
  const dirs = [path.join(process.env.ProgramFiles || 'C:/Program Files', '7-Zip')];
  try {
    const reg = path.join(process.env.SystemRoot || 'C:/Windows', 'System32/reg.exe');
    const text = execFileSync(reg, ['query', 'HKLM\\SOFTWARE\\7-Zip', '/v', 'Path'],
      { encoding:'utf8', windowsHide:true, stdio:['ignore','pipe','ignore'] });
    const installed = text.match(/REG_SZ\s+([^\r\n]+)/)?.[1]?.trim();
    if (installed) dirs.unshift(installed);
  } catch { /* A portable copy may still be available on PATH. */ }
  return dirs.map(dir => path.join(dir, '7z.exe')).find(existsSync) || '7z.exe';
}

async function checksum(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex') + '  ' + path.basename(file) + '\n';
}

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
  const base = 'StarArc-' + version + '-win-x64';
  const inputs = archiveFiles.sort().map(file => folder + '/' + file);
  const options = { cwd:dist, windowsHide:true, stdio:'inherit' };
  const zip = base + '.zip';
  const names = [zip];
  if (compact) {
    const tool = find7Zip();
    await mkdir(archiveDir, { recursive:true });
    // Always create new archives: 7z "a" on an existing file retains stale entries.
    const temp = await mkdtemp(path.join(archiveDir, '.build-'));
    const formats = [
      [zip, ['-tzip', '-mm=Deflate', '-mx=9', '-mmt=4']],
      [base + '-portable.7z', ['-t7z', '-mx=9', '-md=128m', '-mfb=128', '-ms=on', '-mmt=2']]
    ];
    names.push(formats[1][0]);
    for (const [name, flags] of formats) {
      const target = path.join(temp, name);
      execFileSync(tool, ['a', ...flags, '-bsp0', '-y', target, ...inputs], options);
      execFileSync(tool, ['t', '-bsp0', target], options);
    }
    for (const name of names) await rename(path.join(temp, name), path.join(archiveDir, name));
    await rmdir(temp);
  } else {
    execFileSync('tar.exe', ['-a', '-cf', zip, ...inputs], options);
  }
  const sums = await Promise.all(names.map(name => checksum(path.join(archiveDir, name))));
  await writeFile(path.join(archiveDir, 'SHA256SUMS.txt'), sums.join(''));
  for (const name of names) console.log('已生成', path.join(archiveDir, name));
}
