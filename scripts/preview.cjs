const { _electron: electron } = require('playwright-core');
const path = require('node:path');
const fs = require('node:fs');
const { version } = require('../package.json');
const dir = path.resolve('.tmp');
fs.mkdirSync(dir, {recursive:true});
(async () => {
  const profile = fs.mkdtempSync(path.join(dir,'preview-'));
  const app = await electron.launch({
    executablePath:path.resolve('dist/release-v' + version + '/StarArc-win32-x64/StarArc.exe'),
    args:['--user-data-dir=' + profile, '--lang=zh-CN'],
    timeout:20000
  });
  try {
    const page = await app.firstWindow();
    page.on('console', msg => console.log(msg.type(),msg.text().slice(0,200)));
    page.on('pageerror', err=>console.log(err));
    await page.waitForTimeout(1100);
    console.log(await page.title(), await page.locator('body').innerText().then(t=>t.slice(0,250)));
    for(const [w,h] of [[1320,880],[1000,730],[390,800]]) {
      await app.evaluate(({BrowserWindow}, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size),[w,h]);
      await page.waitForTimeout(400);
      await page.screenshot({path:path.join(dir,'home-'+w+'.png')});
    }
  } finally {await app.close();}
})().catch(e => {console.error(e); process.exitCode=1;});
