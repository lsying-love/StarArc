'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { boards, fetchBoard } = require('../lib/rankings.cjs');

async function update() {
  const dir = path.join(__dirname, '..', 'data', 'boards');
  const ids = process.argv.length > 2 ? process.argv.slice(2) : boards.map(board => board.id);
  await fs.mkdir(dir, { recursive: true });
  for (const id of ids) {
    try {
      const result = await fetchBoard(id);
      await fs.writeFile(path.join(dir, result.id + '.json'), JSON.stringify(result, null, 2) + '\n');
      console.log('%s: %d 项 (%s) %s', id, result.items.length, result.source, result.fetchedAt);
    } catch (error) {
      console.error('%s 抓取失败，未更新快照。%s', id, error.message);
      process.exitCode = 1;
    }
  }
}

update().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
