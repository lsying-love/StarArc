'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const api = {};
for (const method of ['snapshot', 'refresh', 'search', 'release', 'translate', 'open', 'theme',
  'downloads', 'download', 'cancelDownload', 'revealDownload', 'installed', 'checkUpdates',
  'trackVersion', 'untrackVersion']) {
  api[method] = async (...args) => {
    const result = await ipcRenderer.invoke(method, ...args);
    if (result.error) throw new Error(result.error);
    return result.data;
  };
}
api.onDownload = callback => {
  const receive = (_event, task) => callback(task);
  ipcRenderer.on('download-progress', receive);
  return () => ipcRenderer.removeListener('download-progress', receive);
};
contextBridge.exposeInMainWorld('stararc', api);
