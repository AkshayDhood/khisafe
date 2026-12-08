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
- Track investments, including Fixed Deposits, Recurring Deposits, LIC, Mutual Funds, and NPS.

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

## 🎯 Project Philosophy

Khisafe is built around three principles:

1. **Privacy First** – Your personal financial information should remain under your control.
2. **Offline First** – Essential features should work without depending on internet connectivity.
3. **Security by Design** – Sensitive information should be protected through encryption, not just application-level restrictions.

---

**Khisafe — Your finances. Your information. Your control.**
