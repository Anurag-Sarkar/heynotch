// The notch pill's door into the app (see pill.js). No Node in the page.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('pill', {
  onState: (fn) => ipcRenderer.on('pill:state', (_e, s) => fn(s)),
  onBlur: (fn) => ipcRenderer.on('pill:blur', () => fn()),
  size: (w, h) => ipcRenderer.invoke('pill:size', w, h),   // resolves once the window has its new size
  hold: (on) => ipcRenderer.send('pill:hold', !!on),
  mouse: (inside) => ipcRenderer.send('pill:mouse', !!inside),     // pointer over the pill or not
  drag: (paths) => ipcRenderer.send('pill:drag', paths),
  act: (type, data) => ipcRenderer.invoke('pill:act', type, data),
  pathFor: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
});
