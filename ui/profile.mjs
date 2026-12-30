// Accept a public handle or a profile address, never an arbitrary redirect.
const loginPattern = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/i;
const reserved = new Set(['dashboard', 'login', 'logout', 'settings', 'account', 'search',
  'signup', 'new', 'notifications', 'explore', 'marketplace', 'trending', 'issues', 'pulls',
  'orgs', 'organizations', 'users', 'apps', 'sessions', 'features', 'pricing', 'security']);

export const dashboard = 'https://github.com/dashboard';
export const defaultProfile = '';

export function profileLogin(input) {
  if (typeof input !== 'string') return '';
  const value = input.trim();
  const url = /^(?:https:\/\/)?github\.com\/([a-z\d-]+)\/?(?:\?tab=(?:repositories|stars|projects|packages))?$/i.exec(value);
  const login = url ? url[1] : value.replace(/^@/, '');
  return loginPattern.test(login) && !reserved.has(login.toLowerCase()) ? login : '';
}

export function profileUrl(input) {
  const login = profileLogin(input);
  return login ? 'https://github.com/' + login : dashboard;
}
