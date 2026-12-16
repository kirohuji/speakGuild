const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('manyuTray', {
  invoke: (action) => {
    ipcRenderer.send('manyu-tray-menu', action)
  },
})
