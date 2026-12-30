'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { validRepo } = require('./github.cjs');
const { homepage } = require('../package.json');

const self = new URL(homepage).pathname.slice(1);
const key = value => value.toLowerCase();
const versionText = value => typeof value === 'string' && value.length <= 100 &&
  !/[\x00-\x1f\x7f]/.test(value) ? value.trim() : '';

// Accept numeric releases, Windows revision numbers and calendar versions.
// A local prerelease precedes its corresponding stable tag. Do not interpret
// nightly names, arbitrary numeric substrings or prerelease tags as updates.
function parseVersion(value) {
  const match = versionText(value).normalize('NFKC').match(
    /^(?:版本\s*|version\s*)?v?(\d{1,9}(?:\.\d{1,9}){1,3})(-(?:alpha|beta|rc|preview)(?:\.?\d+)?)?(?:\+[\w-]+(?:\.[\w-]+)*)?$/i
  );
  return match && { numbers: match[1].split('.').map(Number), prerelease: !!match[2] };
}

function compareVersions(local, tag) {
  const a = parseVersion(local), b = parseVersion(tag);
  if (!a || !b || b.prerelease) return 'unknown';
  // A change between calendar and semantic numbering cannot be inferred.
  if ((a.numbers[0] >= 1900) !== (b.numbers[0] >= 1900)) return 'unknown';
  for (let i = 0; i < 4; i++) {
    const delta = (a.numbers[i] || 0) - (b.numbers[i] || 0);
    if (delta) return delta < 0 ? 'available' : 'ahead';
  }
  return a.prerelease ? 'available' : 'current';
}

const aliases = {
  'microsoft/powertoys': ['PowerToys', 'Microsoft PowerToys'],
  'microsoft/vscode': ['Microsoft Visual Studio Code'],
  'komi-store/komi-store': ['Komi Store', 'GitHub Store'],
  'onlyoffice/desktopeditors': ['ONLYOFFICE Desktop Editors', 'ONLYOFFICE DesktopEditors'],
  'obsproject/obs-studio': ['OBS Studio'],
  'gitextensions/gitextensions': ['Git Extensions', 'GitExtensions'],
  'flow-launcher/flow.launcher': ['Flow Launcher', 'Flow.Launcher'],
  'cherryhq/cherry-studio': ['Cherry Studio', 'CherryStudio'],
  'librehardwaremonitor/librehardwaremonitor': ['Libre Hardware Monitor', 'LibreHardwareMonitor']
};

// Anchored, literal product names with only known installer suffixes. The
// allowlist comes from the bundled store, never a manually tracked repository.
function registryRules(apps) {
  const architecture = '(?:x(?:64|86)|arm64|(?:32|64)[- ]?(?:bit|位)(?: (?:x64|x86|arm64))?)';
  const suffix = '(?:\\s+(?:\\((?:Preview|User|Current User|Machine|用户|当前用户|' + architecture + ')\\)|' + architecture + ')){0,3}';
  const release = '(?:\\s+(?:(?:version|版本)\\s*)?v?(?<version>\\d+(?:\\.\\d+){1,3}))?';
  return apps.flatMap(({ fullName, name }) => {
    const names = [name, ...(aliases[key(fullName)] || [])].filter(versionText);
    if (!names.length) return [];
    const literal = [...new Set(names)].map(n => n.trim().replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, '\\$&')).join('|');
    return [{ fullName, pattern: '^(?:' + literal + ')' + suffix + release + suffix + '$' }];
  });
}

// Static script: stdin carries only JSON data. Match inside the subprocess so
// unrelated names, paths and uninstall commands never reach the application.
const scanScript = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$rules = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
foreach ($rule in $rules) { $rule.pattern = [regex]::new($rule.pattern, 'IgnoreCase, CultureInvariant') }
$found = [Collections.Generic.List[object]]::new()
foreach ($hive in 'CurrentUser', 'LocalMachine') {
  foreach ($view in 'Registry64', 'Registry32') {
    $root = $null
    $uninstall = $null
    try {
      $root = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
      $uninstall = $root.OpenSubKey('SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall', $false)
      if (!$uninstall) { continue }
      foreach ($id in $uninstall.GetSubKeyNames()) {
        $entry = $null
        try {
          $entry = $uninstall.OpenSubKey($id, $false)
          if (!$entry) { continue }
          $name = ([string]$entry.GetValue('DisplayName', '', 'DoNotExpandEnvironmentNames')).Trim()
          if (!$name -or $name.Length -gt 200) { continue }
          foreach ($rule in $rules) {
            $match = $rule.pattern.Match($name)
            if (!$match.Success) { continue }
            if ($entry.GetValue('SystemComponent', 0) -eq 1) { break }
            $version = ([string]$entry.GetValue('DisplayVersion', '', 'DoNotExpandEnvironmentNames')).Trim()
            if (!$version) { $version = $match.Groups['version'].Value }
            $found.Add(@{fullName=$rule.fullName; version=$version})
            break
          }
        } catch [UnauthorizedAccessException], [Security.SecurityException], [IO.IOException] {
          continue
        } finally { if ($entry) { $entry.Dispose() } }
      }
    } catch [UnauthorizedAccessException], [Security.SecurityException], [IO.IOException] {
      continue
    } finally {
      if ($uninstall) { $uninstall.Dispose() }
      if ($root) { $root.Dispose() }
    }
  }
}
if ($rules.fullName -contains 'microsoft/terminal') {
  try {
    foreach ($pkg in (Get-AppxPackage -Name Microsoft.WindowsTerminal -PackageTypeFilter Main)) {
      if ($pkg.PackageFamilyName -eq 'Microsoft.WindowsTerminal_8wekyb3d8bbwe') {
        $found.Add(@{fullName='microsoft/terminal'; version=[string]$pkg.Version})
      }
    }
  } catch { }
}
[Console]::Write((ConvertTo-Json -InputObject $found.ToArray() -Compress))
`;

async function detectInstalled(apps) {
  if (process.platform !== 'win32' || !apps.length) return [];
  const exe = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  return new Promise((resolve, reject) => {
    const child = execFile(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', scanScript],
      { windowsHide: true, timeout: 12000, encoding: 'utf8' }, (error, output) => {
        if (error) return reject(new Error('无法读取已安装应用。'));
        try { resolve(JSON.parse(output)); }
        catch { reject(new Error('本机应用列表格式异常。')); }
      });
    child.stdin.on('error', reject);
    child.stdin.end(JSON.stringify(registryRules(apps)));
  });
}

function createUpdates({ file, version, latestRelease, apps = [], detect = detectInstalled }) {
  const catalog = new Map(apps.filter(app => validRepo(app?.fullName)).map(app => [key(app.fullName), app]));
  const manual = new Map(), checks = new Map();
  const own = { fullName: self, version, source: 'self' };
  let detected = new Map(), scanning;
  const ready = fs.readFile(file, 'utf8').then(text => {
    const state = JSON.parse(text);
    for (const item of Array.isArray(state?.manual) ? state.manual : []) {
      if (validRepo(item?.fullName) && key(item.fullName) !== key(self) && versionText(item.version)) {
        manual.set(key(item.fullName), { fullName: item.fullName, version: versionText(item.version), source: 'manual' });
      }
    }
    for (const row of Array.isArray(state?.checks) ? state.checks : []) {
      if (validRepo(row?.fullName) && typeof row.checkedAt === 'string' && Number.isFinite(Date.parse(row.checkedAt))) {
        checks.set(key(row.fullName), { fullName: row.fullName, checkedAt: row.checkedAt,
          latest: versionText(row.latest), error: versionText(row.error) });
      }
    }
  }).catch(() => { /* First launch or an unreadable local snapshot. */ });

  let writing = ready;
  function persist() {
    const contents = JSON.stringify({ manual: [...manual.values()], checks: [...checks.values()] });
    writing = writing.catch(() => {}).then(async () => {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file + '.tmp', contents, 'utf8');
      await fs.rename(file + '.tmp', file);
    });
    return writing;
  }

  function rows() {
    const all = new Map([[key(self), own], ...detected, ...manual]);
    return Array.from(all, ([id, item]) => {
      const check = checks.get(id);
      const result = { ...item, status: 'unknown' };
      if (check) {
        result.checkedAt = check.checkedAt;
        if (check.latest) result.latest = check.latest;
        if (check.error) {
          result.status = 'error';
          result.error = check.error;
        } else result.status = compareVersions(item.version, check.latest);
      }
      return result;
    });
  }

  async function scan() {
    const installed = await detect([...catalog.values()]);
    const next = new Map();
    for (const app of installed) {
      if (!validRepo(app?.fullName) || key(app.fullName) === key(self)) continue;
      const id = key(app.fullName);
      const entry = catalog.get(id);
      const version = versionText(app.version);
      if (!entry || !version) continue;
      const previous = next.get(id);
      if (!previous || !parseVersion(previous.version) || compareVersions(previous.version, version) === 'available') {
        next.set(id, { fullName: entry.fullName, version, source: 'detected' });
      }
    }
    detected = next;
  }

  async function list() {
    await ready;
    // Permissions or AppX support may vary. A failed scan must not erase the
    // last successful in-memory result or hide manually registered software.
    scanning ??= scan().catch(() => {}).finally(() => { scanning = undefined; });
    await scanning;
    return rows();
  }

  const tasks = new Map(), queue = [];
  let running = 0;
  async function query(fullName) {
    const id = key(fullName);
    let latest, error;
    try {
      const release = await latestRelease(fullName);
      if (release && !release.prerelease && !release.draft) latest = versionText(release.tag);
    } catch {
      latest = checks.get(id)?.latest;
      error = '无法获取最新版本，请稍后重试。';
    }
    if (id === key(self) || manual.has(id) || detected.has(id)) {
      checks.set(id, { fullName, latest, error, checkedAt: new Date().toISOString() });
    }
  }

  function pump() {
    while (running < 3 && queue.length) {
      const { fullName, done } = queue.shift();
      running++;
      query(fullName).finally(() => {
        tasks.delete(key(fullName));
        running--;
        done();
        pump();
      });
    }
  }

  async function check(fullName) {
    if (fullName !== undefined && !validRepo(fullName)) throw new Error('无效的 GitHub 仓库名称。');
    const all = await list();
    const chosen = fullName ? all.filter(row => key(row.fullName) === key(fullName)) : all;
    if (!chosen.length) throw new Error('该项目没有本机版本记录。');
    await Promise.all(chosen.map(item => {
      const id = key(item.fullName);
      if (!tasks.has(id)) tasks.set(id, new Promise(done => queue.push({ fullName: item.fullName, done })));
      pump();
      return tasks.get(id);
    }));
    await persist();
    return rows();
  }

  async function track(fullName, local) {
    if (!validRepo(fullName) || key(fullName) === key(self)) throw new Error('无法为该项目手动记录版本。');
    if (!versionText(local)) throw new Error('请输入有效的本机版本号。');
    await ready;
    manual.set(key(fullName), { fullName, version: versionText(local), source: 'manual' });
    await persist();
    return list();
  }

  async function untrack(fullName) {
    await ready;
    if (!validRepo(fullName) || !manual.delete(key(fullName))) throw new Error('仅可移除手动记录的版本。');
    if (!detected.has(key(fullName))) checks.delete(key(fullName));
    await persist();
    return list();
  }

  return { list, check, track, untrack };
}

module.exports = { createUpdates, detectInstalled, registryRules, compareVersions };
