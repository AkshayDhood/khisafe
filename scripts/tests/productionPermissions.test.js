const { runProductionPermissionAudit } = require('../productionPermissionsAudit');

try {
  runProductionPermissionAudit();
} catch (error) {
  console.error(
    `\n[ERROR] ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}
