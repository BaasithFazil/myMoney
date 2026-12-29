# MyMoney 11.0.4

## Before updating

1. Use **Home → Manage data → Download JSON backup**, confirm the file is saved and store it privately. Save any draft forms. See [Data management](DATA-MANAGEMENT.md).
2. Keep the production origin stable. Changing scheme, host, port, browser profile or installed app storage can start a separate database. If the new install looks empty, check the old location before entering data. Use a complete JSON backup to migrate.
3. If upgrading from the older cache-first release, open online and close all old MyMoney tabs and standalone windows once. Reopen online and verify the new PIN setup screen and version under **Security & app**. Do not clear website data to update.

## Static deployment

Use a dedicated HTTPS origin controlled by you. A path on a shared origin is not a storage or script security boundary. For example, projects under the same user.github.io hostname share origin storage. Use a dedicated domain if other projects are not equally trusted. Keep preview deployments separate from production.

From the repository root, use Node 22.13 or later on the Node 22 line.

```sh
npm ci
npm test
npm run build
```

Publish only the contents of **dist/**. The build copies a public allowlist, includes third-party notices and writes a release-specific cache name based on file contents. Use a clean output directory. Never include local exports or safety copies in the repository or published files. No server runtime, database URL, analytics or secrets are required. Use an HTTPS server or localhost for testing. Opening HTML files directly or using a plain HTTP LAN address will not work.

### GitHub Pages

- Under Settings → Pages choose GitHub Actions. Start with the static HTML workflow. After checkout and Node setup, run the commands above and set the upload-pages-artifact path to ./dist. Deploy the resulting artifact through deploy-pages. See [GitHub Pages custom workflows](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).
- Alternatively publish the contents of dist, including .nojekyll, at the root of a dedicated Pages publishing branch. Enable HTTPS. The relative paths support https://user.github.io/repository/ with the trailing slash.
- The HTML provides a Content Security Policy and referrer policy. GitHub Pages does not apply vercel.json. Use a host with custom response headers if you require server-enforced anti-framing.

### Vercel

- Import the repository as a static project, use the Other preset and a compatible Node version. The included [vercel.json](https://vercel.com/docs/project-configuration/vercel-json) runs node build.mjs, publishes dist and sets security headers. Keep the file-based URLs, without an SPA catch-all.
- Use the same production hostname for passkeys. Disable injected analytics, tracking, preview toolbars or other third-party scripts. Check the deployed headers for the CSP, no-referrer, nosniff and anti-framing policies. Serve sw.js with revalidation and JavaScript MIME type.

## Navigation

The vanilla JavaScript router reuses the existing HTML files as screen templates. Keep each HTML file available at its existing path, including on GitHub Pages. A catch-all rewrite to index.html will break deep links. The service worker precaches all routes. Only static screen markup is cached in memory. Each visit rereads financial values from IndexedDB. Month selection, filters and tab scroll positions last until reload. Tapping the current tab scrolls to the top. Enable Reduce Motion to turn off transitions.

## Installation and offline updates

On iPhone open the production URL in Safari, tap Share (possibly under More), then **Add to Home Screen**. Enable **Open as Web App** when offered and tap Add. Open from the icon online once. Menu placement differs by iOS version. See [Apple's installation instructions](https://support.apple.com/guide/iphone/open-as-web-app-iphea86e5236/27/ios/27). Android users can install from their browser menu when offered.

Check **Security & app** for the offline cache, version, and persistence request. The browser [decides whether to grant persistent storage](https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/persist). Safari and Home Screen apps can have separate storage. Private browsing, device cleanup, removing an app and clearing site data can cause data loss. Keep an independent backup. Background tabs can be suspended. Elapsed time is checked again on return. The screen cover is best effort and cannot guarantee privacy in OS thumbnails or screenshots.

The worker caches only known public files. After a complete download, an update can wait until you accept **Reload to update** or close all old windows. Save drafts before reloading. Other open tabs can keep their forms until you reload them. An incomplete installation does not activate. No update routine deletes IndexedDB. Change the displayed version in js/pwa.js for future releases, rebuild and deploy all assets together.

## Security boundaries

- The first launch requires a six-digit PIN. Use **Security & app** to change it, disable it explicitly, choose 1–30 minutes of inactivity or register a passkey. The default is five minutes. Security changes require the current PIN while enabled. The fifth incorrect PIN starts a 30-second delay, doubling with each further failure up to 15 minutes. A valid unlock resets the count. The delay uses local time and storage.
- A fresh launch or normal reload prompts again while enabled. Tabs and browser Back/Forward run within one unlocked document. The PIN gate and idle timer remain mounted. The browser stores a short-lived, one-use random identifier for full-document transitions. Manual lock also signals other open tabs where BroadcastChannel works. Locking closes open dialogs. Privacy mode masks displayed money and preserves underlying values. Edit forms, financial descriptions, charts and downloaded files may still disclose information.
- Device settings are separate in MyMoneyDevice. JSON backups and restores exclude PIN verification material, device settings and passkeys. There is no online reset or remote recovery. A registered passkey can unlock the interface to export a backup if you forget the PIN. Protect independent backups before relying on the lock.
- The PIN verifier uses a fresh 16-byte salt and PBKDF2-HMAC-SHA-256 at 600,000 iterations following [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). A six-digit PIN has limited entropy. Local throttling does not protect against offline guessing or privileged access to the browser profile.
- [WebAuthn](https://www.w3.org/TR/webauthn-3/) registration requires a compatible platform authenticator, public-key export and ES256 support. The app validates challenges, origin, relying party, user verification and signed assertions locally. Face ID is one possible device prompt. Touch ID, a device passcode or other system verification may appear instead. Passkey sync and offline availability depend on the platform. Device credentials may remain in the OS password manager after removal from MyMoney. There is no remote account or server-side enforcement.
- **The app lock does not encrypt financial records.** Existing IndexedDB records, downloaded exports and the on-device safety copy remain plaintext at the application layer. Someone with browser developer tools, privileged extensions, compromised hosting code, same-origin script access or device control may read or change data or bypass the lock. Enable device encryption, screen lock and browser updates.
- Encryption assessment: a future encrypted store would need a separate high-entropy key, authenticated encryption with unique nonces, protected key wrapping, a stronger unlock secret and a tested recovery process. Dexie indexes on encrypted fields, recurring posting, backup compatibility and migration rollback require redesign. Deriving a database key solely from the PIN would provide weak offline protection. No encryption migration was performed.
- The application makes static page, icon, script, stylesheet and update requests. The host can observe request paths, timing, IP and ordinary browser metadata. No application records, PINs, authentication responses or backups are uploaded by the app. All parsing and calculations run locally. Never enter financial information into URLs. Production hosting modifications and OS services are outside the app's control.

## Release checks

1. On a test profile, try direct page URLs before unlocking. Confirm PIN enrollment, PIN change, lockout, manual lock, idle return and passkey cancellation with fallback. Exercise a real Face ID enrollment and unlock on supported hardware.
2. Use sample records with distinctive names and amounts. In the production browser network inspector, preserve the log across navigation, edit records, run a backup, and verify only static requests appear without financial values, query strings or request bodies. Confirm the console shows no record data.
3. After offline installation, enable airplane mode. Launch and unlock with the PIN, navigate every page, create a transaction and export a backup. Verify balances after restarting.
4. Deploy a new build to staging. Confirm the update notification, accept after saving drafts and compare table counts and balances. Validate mobile text zoom, keyboard focus, VoiceOver, safe areas, Home Screen icons and file downloads on target devices.

