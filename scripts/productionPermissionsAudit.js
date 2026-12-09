const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const PRODUCTION_PACKAGE = 'com.khisafe.app';
const VALID_ENVS = new Set(['development', 'staging', 'production']);

const PROHIBITED_PERMISSIONS = [
  'android.permission.SYSTEM_ALERT_WINDOW',
  'android.permission.USE_FINGERPRINT',
  'android.permission.READ_EXTERNAL_STORAGE',
  'android.permission.WRITE_EXTERNAL_STORAGE',
];

const REQUIRED_PERMISSIONS = [
  'android.permission.INTERNET',
  'android.permission.ACCESS_NETWORK_STATE',
  'android.permission.WAKE_LOCK',
  'android.permission.RECEIVE_SMS',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.RECEIVE_BOOT_COMPLETED',
];

const DEFAULT_RELEASE_APK_RELATIVE_PATH = path.join(
  'android',
  'app',
  'build',
  'outputs',
  'apk',
  'release',
  'app-release.apk',
);

function shortPermissionName(permission) {
  const prefix = 'android.permission.';
  return permission.startsWith(prefix) ? permission.slice(prefix.length) : permission;
}

function validateEnvironment(appEnv) {
  if (typeof appEnv !== 'string' || !appEnv.trim()) {
    throw new Error(
      'APP_ENV is required and must be one of: production, staging, development. Missing APP_ENV.',
    );
  }
  const normalized = appEnv.trim();
  if (!VALID_ENVS.has(normalized)) {
    throw new Error(
      `Invalid APP_ENV "${normalized}". Expected one of: production, staging, development.`,
    );
  }
  return normalized;
}

function resolveApkPath(
  env = process.env,
  projectRoot = path.resolve(__dirname, '..'),
  existsSync = fs.existsSync,
  statSync = fs.statSync,
) {
  const explicitPath = env.KHISAFE_APK_PATH?.trim();
  const candidate = explicitPath
    ? path.resolve(projectRoot, explicitPath)
    : path.resolve(projectRoot, DEFAULT_RELEASE_APK_RELATIVE_PATH);

  if (!existsSync(candidate)) {
    throw new Error(
      explicitPath
        ? `Production APK not found at KHISAFE_APK_PATH: ${candidate}`
        : `Production release APK not found at standard Gradle output path: ${candidate}. Build the production release APK first.`,
    );
  }

  const stats = statSync(candidate);
  if (!stats.isFile()) {
    throw new Error(`APK path is not a file: ${candidate}`);
  }

  return candidate;
}

function findExecutableInSdk(sdkRoot, kind, existsSync) {
  if (!sdkRoot || !existsSync(sdkRoot)) return null;

  if (kind === 'apkanalyzer') {
    const exeNames =
      process.platform === 'win32' ? ['apkanalyzer.bat', 'apkanalyzer'] : ['apkanalyzer'];
    const cmdlineToolsDir = path.join(sdkRoot, 'cmdline-tools');
    if (existsSync(cmdlineToolsDir)) {
      const versions = fs.readdirSync(cmdlineToolsDir).sort().reverse();
      for (const version of versions) {
        for (const exe of exeNames) {
          const candidate = path.join(cmdlineToolsDir, version, 'bin', exe);
          if (existsSync(candidate)) return candidate;
        }
      }
    }
    for (const exe of exeNames) {
      const legacy = path.join(sdkRoot, 'tools', 'bin', exe);
      if (existsSync(legacy)) return legacy;
    }
    return null;
  }

  if (kind === 'aapt') {
    const exeNames = process.platform === 'win32' ? ['aapt.exe', 'aapt'] : ['aapt'];
    const buildToolsDir = path.join(sdkRoot, 'build-tools');
    if (existsSync(buildToolsDir)) {
      const versions = fs.readdirSync(buildToolsDir).sort().reverse();
      for (const version of versions) {
        for (const exe of exeNames) {
          const candidate = path.join(buildToolsDir, version, exe);
          if (existsSync(candidate)) return candidate;
        }
      }
    }
    return null;
  }

  return null;
}

function canExecute(command, execFile = execFileSync) {
  try {
    execFile(command, ['--help'], { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch (error) {
    // aapt --help or apkanalyzer --help may return non-zero exit code while still being executable;
    // ENOENT means the binary does not exist.
    return error && error.code !== 'ENOENT';
  }
}

function detectInspectionTool(options = {}) {
  const env = options.env ?? process.env;
  const existsSync = options.existsSync ?? fs.existsSync;
  const execFile = options.execFile ?? execFileSync;

  const explicitApkanalyzer = env.KHISAFE_APKANALYZER_PATH?.trim();
  if (explicitApkanalyzer) {
    if (!existsSync(explicitApkanalyzer)) {
      throw new Error(`Configured KHISAFE_APKANALYZER_PATH does not exist: ${explicitApkanalyzer}`);
    }
    return { tool: 'apkanalyzer', command: explicitApkanalyzer };
  }

  const explicitAapt = env.KHISAFE_AAPT_PATH?.trim();
  if (explicitAapt) {
    if (!existsSync(explicitAapt)) {
      throw new Error(`Configured KHISAFE_AAPT_PATH does not exist: ${explicitAapt}`);
    }
    return { tool: 'aapt', command: explicitAapt };
  }

  const sdkRoots = [
    env.ANDROID_HOME,
    env.ANDROID_SDK_ROOT,
    env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Android', 'Sdk') : null,
    env.HOME ? path.join(env.HOME, 'Android', 'Sdk') : null,
  ].filter(Boolean);

  for (const sdkRoot of sdkRoots) {
    const apkanalyzer = findExecutableInSdk(sdkRoot, 'apkanalyzer', existsSync);
    if (apkanalyzer) {
      return { tool: 'apkanalyzer', command: apkanalyzer };
    }
  }

  const pathApkanalyzer = process.platform === 'win32' ? 'apkanalyzer.bat' : 'apkanalyzer';
  if (canExecute(pathApkanalyzer, execFile)) {
    return { tool: 'apkanalyzer', command: pathApkanalyzer };
  }

  for (const sdkRoot of sdkRoots) {
    const aapt = findExecutableInSdk(sdkRoot, 'aapt', existsSync);
    if (aapt) {
      return { tool: 'aapt', command: aapt };
    }
  }

  const pathAapt = process.platform === 'win32' ? 'aapt.exe' : 'aapt';
  if (canExecute(pathAapt, execFile)) {
    return { tool: 'aapt', command: pathAapt };
  }

  throw new Error(
    'Android SDK APK inspection tool unavailable. Install Android SDK cmdline-tools (apkanalyzer) or build-tools (aapt), or set KHISAFE_APKANALYZER_PATH / KHISAFE_AAPT_PATH.',
  );
}

function parseApkanalyzerPermissions(output) {
  const permissions = new Set();
  for (const rawLine of String(output).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^[a-zA-Z0-9_.-]+$/.test(line)) {
      permissions.add(line);
    }
  }
  return Array.from(permissions);
}

function parseApkanalyzerApplicationId(output) {
  for (const rawLine of String(output).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line && /^[a-zA-Z0-9_]+(\.[a-zA-Z0-9_]+)+$/.test(line)) {
      return line;
    }
  }
  return null;
}

function parseAaptPermissions(output) {
  let packageName = null;
  const permissions = new Set();

  for (const rawLine of String(output).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const pkgMatch = line.match(/^package:\s+([^\s']+)$/);
    if (pkgMatch) {
      packageName = pkgMatch[1];
      continue;
    }

    const permMatch = line.match(/^uses-permission(?:-sdk-23)?:\s+name=['"]([^'"]+)['"]/);
    if (permMatch) {
      permissions.add(permMatch[1]);
    }
  }

  return { packageName, permissions: Array.from(permissions) };
}

function parseAaptBadgingPackage(output) {
  const match = String(output).match(/^package:\s+name=['"]([^'"]+)['"]/m);
  return match ? match[1] : null;
}

function inspectApkWithTool(apkPath, toolInfo, execFile = execFileSync) {
  try {
    if (toolInfo.tool === 'apkanalyzer') {
      const permissionsOutput = execFile(toolInfo.command, ['manifest', 'permissions', apkPath], {
        encoding: 'utf8',
        timeout: 30000,
      });
      const appIdOutput = execFile(toolInfo.command, ['manifest', 'application-id', apkPath], {
        encoding: 'utf8',
        timeout: 30000,
      });

      const packageName = parseApkanalyzerApplicationId(appIdOutput);
      const permissions = parseApkanalyzerPermissions(permissionsOutput);
      if (!packageName) {
        throw new Error(
          `Could not determine application package from APK using apkanalyzer: ${apkPath}`,
        );
      }
      return { packageName, permissions };
    }

    const permissionsOutput = execFile(toolInfo.command, ['dump', 'permissions', apkPath], {
      encoding: 'utf8',
      timeout: 30000,
    });
    const parsed = parseAaptPermissions(permissionsOutput);
    let packageName = parsed.packageName;

    if (!packageName) {
      const badgingOutput = execFile(toolInfo.command, ['dump', 'badging', apkPath], {
        encoding: 'utf8',
        timeout: 30000,
      });
      packageName = parseAaptBadgingPackage(badgingOutput);
    }

    if (!packageName) {
      throw new Error(`Could not determine application package from APK using aapt: ${apkPath}`);
    }

    return { packageName, permissions: parsed.permissions };
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith('Could not determine application package')
    ) {
      throw error;
    }
    throw new Error(
      `Failed to inspect APK "${apkPath}" using ${toolInfo.tool}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function evaluatePermissionsPolicy(inspection, apkPath, appEnv = 'production') {
  if (inspection.packageName !== PRODUCTION_PACKAGE) {
    throw new Error(
      `APK package mismatch: expected "${PRODUCTION_PACKAGE}", found "${inspection.packageName}". Refusing to accept non-production APK (${apkPath}).`,
    );
  }

  const permissionSet = new Set(inspection.permissions);
  const prohibitedResults = PROHIBITED_PERMISSIONS.map((permission) => ({
    permission,
    present: permissionSet.has(permission),
    passed: !permissionSet.has(permission),
  }));

  const requiredResults = REQUIRED_PERMISSIONS.map((permission) => ({
    permission,
    present: permissionSet.has(permission),
    passed: permissionSet.has(permission),
  }));

  const failedProhibited = prohibitedResults
    .filter((item) => !item.passed)
    .map((item) => item.permission);
  const missingRequired = requiredResults
    .filter((item) => !item.passed)
    .map((item) => item.permission);
  const passed = failedProhibited.length === 0 && missingRequired.length === 0;

  return {
    appEnv,
    apkPath,
    apkFileName: path.basename(apkPath),
    packageName: inspection.packageName,
    prohibitedResults,
    requiredResults,
    failedProhibited,
    missingRequired,
    passed,
  };
}

function formatAuditReport(result) {
  const lines = [
    'KHISAFE PRODUCTION PERMISSION AUDIT',
    '',
    `Environment: ${result.appEnv}`,
    `APK: ${result.apkFileName}`,
    `Package: ${result.packageName}`,
    '',
    'PROHIBITED PERMISSIONS',
    ...result.prohibitedResults.map((item) =>
      item.passed
        ? `[PASS] ${shortPermissionName(item.permission)} not present`
        : `[FAIL] ${item.permission} present (prohibited)`,
    ),
    '',
    'REQUIRED PERMISSIONS',
    ...result.requiredResults.map((item) =>
      item.passed
        ? `[PASS] ${shortPermissionName(item.permission)} present`
        : `[FAIL] ${item.permission} missing (required)`,
    ),
    '',
    result.passed ? 'RESULT: ALL SECURITY CHECKS PASSED' : 'RESULT: SECURITY CHECKS FAILED',
  ];

  return lines.join('\n');
}

function runProductionPermissionAudit(options = {}) {
  const env = options.env ?? process.env;
  const projectRoot = options.projectRoot ?? path.resolve(__dirname, '..');
  const logger = options.logger ?? console.log;

  const appEnv = validateEnvironment(env.APP_ENV);

  if (appEnv !== 'production') {
    const message = `KHISAFE PRODUCTION PERMISSION AUDIT: SKIPPED (APP_ENV=${appEnv}; production-only check)`;
    logger(message);
    return {
      status: 'skipped',
      appEnv,
      passed: true,
      report: message,
    };
  }

  const apkPath = resolveApkPath(env, projectRoot, options.existsSync, options.statSync);
  const toolInfo =
    options.toolInfo ??
    detectInspectionTool({ env, existsSync: options.existsSync, execFile: options.execFile });
  const inspection = options.inspectApk
    ? options.inspectApk(apkPath, toolInfo)
    : inspectApkWithTool(apkPath, toolInfo, options.execFile);

  const result = evaluatePermissionsPolicy(inspection, apkPath, appEnv);
  const report = formatAuditReport(result);
  logger(report);

  if (!result.passed) {
    const reasons = [];
    if (result.failedProhibited.length > 0) {
      reasons.push(`Prohibited permissions found: ${result.failedProhibited.join(', ')}`);
    }
    if (result.missingRequired.length > 0) {
      reasons.push(`Required permissions missing: ${result.missingRequired.join(', ')}`);
    }
    throw new Error(reasons.join(' | '));
  }

  return {
    status: 'passed',
    appEnv,
    passed: true,
    result,
    report,
  };
}

module.exports = {
  PRODUCTION_PACKAGE,
  PROHIBITED_PERMISSIONS,
  REQUIRED_PERMISSIONS,
  DEFAULT_RELEASE_APK_RELATIVE_PATH,
  validateEnvironment,
  resolveApkPath,
  detectInspectionTool,
  parseApkanalyzerPermissions,
  parseApkanalyzerApplicationId,
  parseAaptPermissions,
  parseAaptBadgingPackage,
  inspectApkWithTool,
  evaluatePermissionsPolicy,
  formatAuditReport,
  runProductionPermissionAudit,
};
