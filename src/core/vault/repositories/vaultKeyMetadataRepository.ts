import type { DbClient } from '../../database/connection/adapter';
import type { VaultKeyMetadata, VaultKeyMetadataRow, VaultKeyStatus } from '../types';

function mapVaultKeyMetadataRow(row: VaultKeyMetadataRow): VaultKeyMetadata {
  return {
    version: row.version,
    wrappedDek: row.wrapped_dek,
    wrappingAlgorithm: row.wrapping_algorithm,
    wrappingIv: row.wrapping_iv,
    wrappingTag: row.wrapping_tag,
    createdAt: row.created_at,
    status: row.status as VaultKeyStatus,
  };
}

export async function getActiveVaultKeyMetadata(db: DbClient): Promise<VaultKeyMetadata | null> {
  const row = await db.get<VaultKeyMetadataRow>(
    "SELECT * FROM vault_key_metadata WHERE status = 'active' ORDER BY version DESC LIMIT 1",
  );
  return row ? mapVaultKeyMetadataRow(row) : null;
}

export async function getVaultKeyMetadataByVersion(
  db: DbClient,
  version: number,
): Promise<VaultKeyMetadata | null> {
  const row = await db.get<VaultKeyMetadataRow>(
    'SELECT * FROM vault_key_metadata WHERE version = ?',
    [version],
  );
  return row ? mapVaultKeyMetadataRow(row) : null;
}

export async function insertVaultKeyMetadata(
  db: DbClient,
  metadata: VaultKeyMetadata,
): Promise<void> {
  const createdAt = metadata.createdAt || new Date().toISOString();
  await db.run(
    `
    INSERT INTO vault_key_metadata (
      version, wrapped_dek, wrapping_algorithm, wrapping_iv, wrapping_tag, created_at, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `,
    [
      metadata.version,
      metadata.wrappedDek,
      metadata.wrappingAlgorithm,
      metadata.wrappingIv,
      metadata.wrappingTag,
      createdAt,
      metadata.status,
    ],
  );
}

export async function updateVaultKeyStatus(
  db: DbClient,
  version: number,
  status: VaultKeyStatus,
): Promise<void> {
  await db.run('UPDATE vault_key_metadata SET status = ? WHERE version = ?', [status, version]);
}

export async function listAllVaultKeyMetadata(db: DbClient): Promise<VaultKeyMetadata[]> {
  const rows = await db.all<VaultKeyMetadataRow>(
    'SELECT * FROM vault_key_metadata ORDER BY version ASC',
  );
  return rows.map(mapVaultKeyMetadataRow);
}
