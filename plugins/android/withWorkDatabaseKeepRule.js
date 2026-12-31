const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod } = require('@expo/config-plugins');

const WORK_DATABASE_KEEP_RULE = `-keep class androidx.work.impl.WorkDatabase_Impl {
    public <init>();
}`;

const WORK_DATABASE_KEEP_COMMENT =
  '# Preserve WorkManager Room database no-arg constructor for reflective instantiation (R8 full mode + Room 2.6.1)';

function addWorkDatabaseKeepRule(contents) {
  if (contents.includes('androidx.work.impl.WorkDatabase_Impl')) {
    return contents;
  }

  const normalized = contents.replace(/\r\n/g, '\n');
  const newline = contents.includes('\r\n') ? '\r\n' : '\n';
  const trimmedEnd = normalized.trimEnd();
  const block = `${WORK_DATABASE_KEEP_COMMENT}\n${WORK_DATABASE_KEEP_RULE}`;

  const updated = trimmedEnd ? `${trimmedEnd}\n\n${block}\n` : `${block}\n`;
  return newline === '\r\n' ? updated.replace(/\n/g, '\r\n') : updated;
}

function withWorkDatabaseKeepRule(config) {
  return withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const proguardPath = path.join(
        modConfig.modRequest.platformProjectRoot,
        'app',
        'proguard-rules.pro',
      );

      const existing = fs.existsSync(proguardPath) ? fs.readFileSync(proguardPath, 'utf8') : '';
      const updated = addWorkDatabaseKeepRule(existing);

      if (updated !== existing) {
        fs.mkdirSync(path.dirname(proguardPath), { recursive: true });
        fs.writeFileSync(proguardPath, updated, 'utf8');
      }

      return modConfig;
    },
  ]);
}

withWorkDatabaseKeepRule.addWorkDatabaseKeepRule = addWorkDatabaseKeepRule;
module.exports = withWorkDatabaseKeepRule;
