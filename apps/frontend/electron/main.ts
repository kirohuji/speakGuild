import { protocol } from 'electron'
import { createCapacitorElectronApp } from '@capawesome/capacitor-electron'

import config from './capacitor.electron.config'

// Must run before app ready — Capawesome beforeReady may be too late for schemes.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'manyu-local',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
    },
  },
])

createCapacitorElectronApp(config)
