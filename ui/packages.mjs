// Stable, dependency-free rules shared by the Electron main process and the UI.
const installer = /\.(?:exe|msi|msix|appx|msixbundle|appxbundle)$/i;
const archive = /\.(?:zip|7z|rar|tar\.(?:gz|xz))$/i;
const reserved = /^(?:con(?:in\$|out\$)?|aux|prn|nul|clock\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i;
const unsupported = /^(?:linux(?:32|64)?|gnu|ubuntu|centos|debian|fedora|glibc|musl|darwin|mac(?:osx?|book)?|osx|apple|ios|android|apk|appimage|flatpak|snap|chromeos|(?:free|net|open)?bsd|solaris|aix|unix|riscv\d*|mips\w*|ppc\w*|s390x|armv\d\w*|armhf|arm32|aarch32)$/;
const auxiliary = /^(?:debug(?:ger|ging|symbols?)?|dbg|pdbs?|dsym|symbols?|sym|sources?|src|headers?|sdk|devel|checksums?|sha\d+|signatures?|sig|uninstall(?:er)?|updater|patch|delta|tests?|testing|nightlydebug|withdebinfo|relwithdebinfo|bootstrapper|dependencies|driver|assets|resources|translations?)$/;
const archLabel = { x64: 'x64', arm64: 'ARM64', ia32: 'x86', universal: '通用', unknown: '架构未标明' };
const kindLabel = { installer: '安装包', portable: '便携版', archive: '压缩包' };

export function describePackage(name, arch = 'x64', fullName = '') {
  if (typeof name !== 'string' || name.length > 220 || name !== name.trim() || reserved.test(name) ||
      /^[.]/.test(name) || /[<>:"/\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|%(?:2e|2f|5c|3a)/i.test(name)) return null;
  const setup = installer.test(name);
  if (!setup && !archive.test(name)) return null;

  const tokens = name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()
    .replace(/x86[-_]64(?=[^a-z0-9]|$)/g, 'x64')
    .replace(/arm[-_]64(?=[^a-z0-9]|$)/g, 'arm64')
    .replace(/any-cpu/g, 'anycpu')
    .replace(/(windows|win32|win)(x64|x86|arm64|amd64|aarch64)/g, '$1-$2')
    .split(/[^a-z0-9]+/).filter(Boolean);
  if (tokens.some(t => unsupported.test(t) || auxiliary.test(t))) return null;
  const has = expression => tokens.some(token => expression.test(token));
  const windows = has(/^(?:windows|win)(?:10|11|32|64)?$|^msvc$/);
  // This repository ships a Windows archive without a platform suffix. It must
  // still be chosen manually because the filename gives no CPU architecture.
  const knownArchive = fullName.toLowerCase() === 'librehardwaremonitor/librehardwaremonitor' &&
    /^LibreHardwareMonitor(?:\.NET\.\d+)?\.zip$/i.test(name);
  if (!setup && !windows && !knownArchive) return null;

  const cpus = [];
  if (has(/^(?:x64|amd64|win64|windows64)$/)) cpus.push('x64');
  if (has(/^(?:arm64(?:ec)?|aarch64)$/)) cpus.push('arm64');
  if (has(/^(?:x86|ia32|i[3-6]86)$/)) cpus.push('ia32');
  if (has(/^(?:allarch|universal|neutral|anycpu|multiarch)$/)) cpus.push('universal');
  // Electron's platform identifier "win32" is also present in win32-x64 and win32-arm64.
  if (!cpus.length && has(/^(?:win32|windows32)$/)) cpus.push('ia32');
  const cpu = cpus.length === 1 ? cpus[0] : 'unknown';
  const portable = has(/^(?:portable|standalone|paf|noinstall)$/) || /免安装|便携/.test(name);
  const kind = portable ? 'portable' : setup ? 'installer' : 'archive';
  const compatible = ['x64', 'arm64', 'ia32'].includes(arch) && (cpu === arch || cpu === 'universal');
  return { arch: cpu, kind, compatible, label: archLabel[cpu] + ' · ' + kindLabel[kind] };
}

export function recommendAsset(assets, arch = 'x64') {
  let best = null, priority = 0;
  for (const asset of assets || []) {
    const pkg = describePackage(asset?.name, arch);
    if (!pkg?.compatible) continue;
    const cli = /(?:^|[^a-z0-9])(?:cli|console|headless|server)(?:[^a-z0-9]|$)/i.test(asset.name);
    const score = (cli ? 0 : 8) + (pkg.arch === arch ? 4 : 0)
      + { installer: 3, portable: 2, archive: 1 }[pkg.kind];
    if (score > priority) {
      best = asset;
      priority = score;
    } else if (score === priority) {
      // User/system installers and other equally plausible variants require an explicit choice.
      best = null;
    }
  }
  return best;
}
