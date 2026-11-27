# Spending Insights

A private app on your iPhone for understanding where your money goes. It covers Monzo, Lloyds, Capital One, Klarna and Monzo Flex.

**Your financial data never leaves your phone.** This repository holds only the app's code, which is why it can be public. There's no data in it, and there never will be.

## Install it on your iPhone (about 2 minutes)

1. On your iPhone, open **Safari** (it must be Safari, not Chrome) and go to:
   **https://rachanaudupa.github.io/Spending-Insight-/**
2. Tap the **Share** button (the square with an arrow pointing up).
3. Scroll down and tap **Add to Home Screen**, then **Add**.
4. Close Safari and open **Spending** from your Home Screen. Always open it from there.
5. Create your password: at least 12 characters, ideally a few random words. Save it in your password manager. **If you forget it, your data can't be recovered.** That isn't a flaw: it's what makes it secure.

Once installed, the app works in Airplane Mode.

### Why the Home Screen matters
Safari may delete data from ordinary websites you haven't opened for 7 days. Apps added to the Home Screen are kept. The app shows a yellow warning if you've opened it in Safari instead.

## Adding statements
Open the app → **➕ Add** → choose the account → pick the file you downloaded: CSV for Monzo, Monzo Flex and Lloyds, or the PDF statement for Capital One (it'll be in the Files app, usually in Downloads). Check the preview, then tap **Add**. Adding the same statement twice is safe: nothing is duplicated. Afterwards, save a backup.

## Back up regularly
Go to **Settings → Save encrypted backup → Save to Files** (iCloud Drive is fine). The backup is encrypted with your password, so it's safe to store anywhere. If you lose your phone or delete the app, a backup is the only way to get your data back. To restore on a new phone, install the app, then tap **Restore from a backup file**.

## How it keeps your data safe

| What | How |
|---|---|
| Encrypted on the phone | AES-256-GCM, using the browser's built-in crypto. Your password is stretched with PBKDF2-SHA256 (600,000 rounds), which makes guessing it slow. Only encrypted data is ever stored. |
| Tamper detection | If the stored data or a backup has been altered, it refuses to open. |
| No internet use | A strict security policy (`connect-src 'none'`) stops the app from contacting any server, and the offline service worker refuses any outside request as well. There are no analytics, no trackers and no AI services. The only outside code is Mozilla's pdf.js (the PDF reader built into Firefox, Apache 2.0 licence), stored in `vendor/pdfjs` and only loaded when you pick a PDF. |
| Auto-lock | Locks after 5 minutes with no taps, and 1 minute after you leave the app. You can change both. Locking wipes everything decrypted from memory. |
| Brute-force slowdown | Each wrong password makes the next attempt wait longer. |

The only time anything is downloaded is when your phone fetches the app's own code from GitHub Pages: once at install, and when there's an update. Your data is never uploaded.

**One thing to know:** whoever can change this repository can change the app's code. Keep your GitHub account protected with two-factor authentication.

## For developers
- No build step. Plain HTML, CSS and JavaScript modules. One vendored library: pdf.js 4.10.38 legacy build (`vendor/pdfjs`), sha256 `44ec6f01…` (pdf.min.mjs) and `bd888051…` (pdf.worker.min.mjs), from the `pdfjs-dist` npm package.
- Encryption unit tests: `node --test tests/*.test.js` (Node 20+)
- Browser end-to-end tests (iPhone emulation, offline mode, leak checks, auto-lock, backup and restore): `pip install playwright && python tests/e2e_browser.py`
- When you change any app file, bump `VERSION` in `sw.js` so phones pick up the update.

## Roadmap
1. ✅ Secure foundation (this)
2. ✅ Add statements (CSV) from all five accounts: duplicates skipped, card/account numbers hidden, transfers between your own accounts and card repayments not double-counted, Monzo Flex separated
3. ✅ Categories you can edit, which learn from your corrections
4. ✅ Advice: wedding/savings goal tracker, ranked ways to save, where your money goes, regular payments and subscriptions, budgets with warnings, month by month
