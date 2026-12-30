'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { boards, fetchBoard } = require('./rankings.cjs');
const { validRepo } = require('./github.cjs');
const picks = require('../data/picks.json');
const translations = require('../data/zh.json');
const bundled = boards.map(({ id }) => require('../data/boards/' + id + '.json'));

// Prefer the exact text from the source. An old translation must never be
// silently applied to a repository whose description has changed.
function localize(item) {
  const key = item.fullName.toLowerCase();
  const entry = translations[key];
  if (!item.zh && entry?.original && entry.original === item.description) {
    return { ...item, zh: entry.zh };
  }
  return item;
}

function usable(board, id) {
  return board?.id === id && Number.isFinite(Date.parse(board.fetchedAt)) &&
    typeof board.source === 'string' && Array.isArray(board.items) && board.items.length > 0 &&
    board.items.every(item => validRepo(item?.fullName) && typeof item.description === 'string' &&
      Number.isFinite(item.stars) && Array.isArray(item.topics));
}

function createLibrary(folder, load = fetchBoard) {
  const pending = new Map();
  const file = id => path.join(folder, id + '.json');
  const initial = bundled.map(snapshot => {
    try {
      const saved = JSON.parse(fs.readFileSync(file(snapshot.id), 'utf8'));
      if (usable(saved, snapshot.id) && Date.parse(saved.fetchedAt) >= Date.parse(snapshot.fetchedAt)) {
        return { ...saved, origin: 'cache' };
      }
    } catch { /* The packaged copy is also the fallback for damaged caches. */ }
    return { ...snapshot, origin: 'bundle' };
  });
  const current = new Map(initial.map(board => [board.id, board]));
  const view = board => ({ ...board, items: board.items.map(localize) });
  async function update(id) {
    const board = await load(id);
    if (!usable(board, id)) throw new Error('榜单数据不完整，已保留上次结果。');
    try {
      await fs.promises.mkdir(folder, { recursive: true });
      await fs.promises.writeFile(file(id) + '.tmp', JSON.stringify(board));
      await fs.promises.rename(file(id) + '.tmp', file(id));
    } catch {
      board.cacheWarning = true;
    }
    board.origin = 'network';
    current.set(id, board);
    return view(board);
  }
  return {
    snapshot: () => ({ boards: Array.from(current.values(), view), picks }),
    refresh(id) {
      if (!current.has(id)) throw new Error('未知榜单。');
      if (!pending.has(id)) pending.set(id, update(id).finally(() => pending.delete(id)));
      return pending.get(id);
    }
  };
}

module.exports = { createLibrary, localize };
