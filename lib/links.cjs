'use strict';

const { validRepo } = require('./github.cjs');
const { dashboard, profileLogin } = require('../ui/profile.mjs');

function canOpen(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x20\\]/.test(value)) return false;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hash || url.href !== value) return false;
    if (url.origin === 'https://gitcn.org') return ['/', '/top'].includes(url.pathname) && !url.search;
    if (url.origin !== 'https://github.com') return false;
    if (value === dashboard) return true;
    if (url.pathname === '/trending') return /^\?spoken_language_code=zh&since=(daily|weekly|monthly)$/.test(url.search);
    if (url.pathname === '/search') return url.search === '?type=repositories&q=stars:%3E10000&sort=stars&order=desc';
    if (url.search) return false;
    const [, owner, repo, ...rest] = url.pathname.split('/');
    if (owner && repo === undefined) return profileLogin(owner) === owner;
    if (!owner || !repo || !validRepo(owner + '/' + repo)) return false;
    if (!rest.length) return true;
    if (rest[0] !== 'releases') return false;
    if (rest.length === 1 || (rest[1] === 'latest' && rest.length === 2)) return true;
    return (rest[1] === 'tag' && rest.length >= 3) || (rest[1] === 'download' && rest.length >= 4);
  } catch { return false; }
}

module.exports = { canOpen };
