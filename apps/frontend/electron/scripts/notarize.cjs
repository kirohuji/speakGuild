/**
 * electron-builder afterSign hook — notarize the .app when Apple creds are set.
 *
 * Required env (do not commit):
 *   APPLE_ID                      Apple ID email
 *   APPLE_APP_SPECIFIC_PASSWORD   https://appleid.apple.com → App-Specific Passwords
 *   APPLE_TEAM_ID                 defaults to 7JB945M6KZ (same as iOS)
 *
 * Skip: MANYU_SKIP_NOTARIZE=1  or missing APPLE_ID / password
 */
const path = require('node:path')
const { notarize } = require('@electron/notarize')

exports.default = async function notarizeMacApp(context) {
  const { electronPlatformName, appOutDir } = context
  if (electronPlatformName !== 'darwin') return

  if (process.env.MANYU_SKIP_NOTARIZE === '1') {
    console.log('[notarize] skipped (MANYU_SKIP_NOTARIZE=1)')
    return
  }

  const appleId = process.env.APPLE_ID
  const appleIdPassword = process.env.APPLE_APP_SPECIFIC_PASSWORD
  const teamId = process.env.APPLE_TEAM_ID || '7JB945M6KZ'

  if (!appleId || !appleIdPassword) {
    console.warn(
      '[notarize] skipped — set APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD to notarize',
    )
    return
  }

  const appName = context.packager.appInfo.productFilename
  const appPath = path.join(appOutDir, `${appName}.app`)

  console.log(`[notarize] submitting ${appPath} (team ${teamId})…`)
  await notarize({
    appPath,
    appleId,
    appleIdPassword,
    teamId,
  })
  console.log('[notarize] done')
}
