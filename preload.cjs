'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const api = {};
for (const method of ['snapshot', 'refresh', 'search', 'release', 'translate', 'open', 'theme']) {
  api[method] = async (...args) => {
    const result = await ipcRenderer.invoke(method, ...args);
    if (result.error) throw new Error(result.error);
    return result.data;
  };
}
contextBridge.exposeInMainWorld('stararc', api);
