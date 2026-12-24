# Khisafe

**Personal Finance & Secure Vault App**

Khisafe is an offline-first Android application designed to help you manage your finances and securely store important personal information — all in one place.

Built with privacy, security, and simplicity in mind, Khisafe keeps your financial data on your device instead of relying on cloud servers.

## ✨ Features

### 💰 Personal Finance Management

- Track income and expenses.
- Manage cash, credit cards, and multiple bank accounts.
- View account-wise balances and transaction history.
- Manage loans and repayments.
- Create and monitor budgets.
- Set up recurring transactions and reminders.
- Track Fixed Deposits, Recurring Deposits, and Mutual Funds.

### 📩 SMS Transaction Management

- Automatically parse supported bank SMS messages.
- Identify transaction details such as amount, merchant, and account.
- Review pending transactions before adding them.
- Configure custom SMS parsing rules.
- Optional automatic transaction addition.

### 🔐 Secure Vault

Keep important personal information protected in one place.

- Secure notes.
- Password storage.
- Birthday information and reminders.
- Custom vault categories.
- Encrypted storage for sensitive information.
- Vault and birthday reminders show their details in system notifications, including when the app
  is closed. Notification content is stored by the system and may be visible on the lock screen.

### 🔒 Privacy & Security

- Offline-first architecture.
- Encrypted local database using SQLCipher.
- AES-256-GCM encryption for sensitive vault data.
- Android Keystore-backed encryption key protection.
- Biometric/device authentication support.
- No cloud account required for everyday app usage.
- No application backend required for core functionality.

## 🛠️ Technology Stack

| Technology       | Purpose                      |
| ---------------- | ---------------------------- |
| React Native     | Mobile application           |
| Expo             | Development framework        |
| Expo Router      | Navigation                   |
| TypeScript       | Application development      |
| Kotlin           | Native Android functionality |
| SQLCipher        | Encrypted database           |
| Android Keystore | Encryption key protection    |
| AES-256-GCM      | Sensitive data encryption    |

## 🏗️ Architecture

Khisafe follows an offline-first architecture.

- Financial records are stored locally.
- Sensitive information is encrypted before storage.
- Native Android modules handle platform-specific functionality.
- No remote backend is required for core finance and vault features.

## 🚧 Project Status

Khisafe is under active development and is currently intended for personal use.

Features and implementation details may change as development progresses.

## 🔐 Data & Backup Disclaimer

Your data is stored locally on your device.

**Important:** Uninstalling the application or clearing its data can permanently destroy access to the encrypted database if you do not have a valid backup.

Always maintain a secure backup of important information.

### Optional Google Drive backup

Khisafe can upload the existing full-backup JSON format to a `khisafe` folder in the connected
Google Drive account. It updates one backup file and verifies the uploaded file before removing
older duplicates. Settings can list, download, verify, and restore Khisafe backup files from that
folder. A Drive restore explicitly replaces local finance, investment, SMS review, settings, and
Vault records; device-local settings and Google integration credentials are retained. The restore
is committed as one database transaction, so an import failure rolls back the database changes.
Disconnecting an account stops future scheduled uploads but does not delete existing Drive backups.

Drive restore checks the selected file's size and checksum and validates its backup format before
asking for confirmation. V1 and V2 backups predate complete SMS review and transaction-deduplication
coverage. V1 Vault ciphertext is device-bound and may not be recoverable on another device; portable
Vault data is supported by V2 and newer backups.

**A Drive backup contains readable finance and Vault backup data.** Vault fields are decrypted for
the existing portable-backup format before upload; they are not additionally encrypted with a
Khisafe-only key in Drive. Anyone with sufficient access to the connected Google account or the
backup file can read its contents. Keep the Google account protected and use local backups if you
do not want this data in Drive. OAuth tokens are stored in Android SecureStore.

Google Drive integration requests
`https://www.googleapis.com/auth/drive.file` plus OpenID and account-identity scopes. This grants
Khisafe access only to files it creates or files explicitly opened/shared with it; it does not
grant access to unrelated Drive files. Khisafe creates and manages its own `My Drive/khisafe`
folder and backup files. A same-named folder created outside Khisafe is not visible to this
per-file scope, so Khisafe may create its own folder instead. Existing broad-scope credentials are
revoked when next used and require reconnecting with the narrower permission. You can also
disconnect in either Finance or Vault Settings, or revoke Khisafe from your Google Account
security settings.

#### Configure Google OAuth

1. In Google Cloud Console, create or select a project, enable the Google Drive API, and configure
   the OAuth consent screen. Add the Google accounts that will test the app if the consent screen
   remains in testing mode.
2. Create Android OAuth client IDs for the development and production package names below. Use
   the SHA-1 signing fingerprints for the corresponding builds (including the release signing key
   used to distribute production builds).
3. Provide the public Android client IDs in the build environment. A Web client ID is optional
   for this Android-only app and is not required by its Google AuthSession configuration. Do not
   commit credentials or local
   `.env` values:

   ```text
   EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID_DEV=<android-client-id-for-com.khisafe.app.dev>
   EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID_PROD=<android-client-id-for-com.khisafe.app>
   # Optional:
   EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID=<web-client-id>
   ```

The app selects the Android client ID using `APP_ENV`. Development uses
`com.khisafe.app.dev`; production uses `com.khisafe.app`. OAuth IDs are public
identifiers, not client secrets.

#### Backup timing and troubleshooting

- **Back up to Google Drive now** creates the same full backup as Local Backup. The Vault must be
  unlocked. Upload progress and the last verified backup time and size appear in either Settings
  module.
- **Restore from Google Drive** downloads and verifies a selected Khisafe backup, shows legacy
  format limitations, then asks before replacing local data. It does not update the last-successful
  upload timestamp.
- Automatic backups are optional and run approximately monthly through Android WorkManager.
  WorkManager timing is inexact and depends on Android scheduling and network availability; the
  task can run on Wi-Fi or mobile data. Android's Internet, network-state, and wake-lock
  permissions are required.
- A scheduled full backup cannot export Vault fields while the Vault is locked. It remains pending
  until Khisafe is opened and the user unlocks the Vault; the app then retries. This preserves the
  existing Vault security boundary rather than weakening it for background access.
- Backup status notifications follow the app's notification setting and Android notification
  permission. If an upload is pending, check internet access and Drive storage, reconnect Google
  if authorization expired, or open Khisafe and unlock the Vault. Retry manually from either
  Finance or Vault Settings.

## 🎯 Project Philosophy

Khisafe is built around three principles:

1. **Privacy First** – Your personal financial information should remain under your control.
2. **Offline First** – Essential features should work without depending on internet connectivity.
3. **Security by Design** – Sensitive information should be protected through encryption, not just application-level restrictions.

---

**Khisafe — Your finances. Your information. Your control.**
