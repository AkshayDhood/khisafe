import { CryptoDigestAlgorithm, CryptoEncoding, digestStringAsync } from 'expo-crypto';
import { Directory, File, Paths, UploadType } from 'expo-file-system';
import { GoogleApiClient, GoogleApiError } from '../../core/google/googleApiClient';
import { createId } from '../../shared/utils/ids';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
export const DRIVE_BACKUP_FILENAME = 'khisafe-backup.json';
export const DRIVE_AUTO_BACKUP_FILENAME = 'khisafe-auto-backup.json';
const DRIVE_BACKUP_PREFIX = 'khisafe-backup';
const DRIVE_AUTO_BACKUP_PREFIX = 'khisafe-auto-backup';
const DRIVE_DOWNLOAD_TEMP_PATTERN = /^khisafe-backup\.json\.[A-Za-z0-9_-]+\.download$/;
const BACKUP_MIME_TYPE = 'application/json';
const SUPPORTED_BACKUP_MIME_TYPES = new Set([BACKUP_MIME_TYPE, 'text/json']);
const DRIVE_FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';

function isSupportedBackupMimeType(mimeType: string | undefined): boolean {
  return Boolean(mimeType && SUPPORTED_BACKUP_MIME_TYPES.has(mimeType.toLowerCase()));
}
const FILE_FIELDS = 'id,name,mimeType,parents,trashed,size,md5Checksum,modifiedTime';
const activeDriveTempFileNames = new Set<string>();

export function cleanupStaleDriveBackupTempFiles(): void {
  try {
    const cacheDir = new Directory(Paths.cache);
    if (!cacheDir.exists) return;
    for (const entry of cacheDir.list()) {
      if (!(entry instanceof File)) continue;
      const name = entry.name;
      if (!name || !DRIVE_DOWNLOAD_TEMP_PATTERN.test(name)) continue;
      if (activeDriveTempFileNames.has(name)) continue;
      try {
        if (entry.exists) entry.delete();
      } catch {
        // Ignore stale temp file delete failures.
      }
    }
  } catch {
    // Ignore stale temp cleanup failures.
  }
}

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      index + 1 < value.length &&
      value.charCodeAt(index + 1) >= 0xdc00 &&
      value.charCodeAt(index + 1) <= 0xdfff
    ) {
      bytes += 4;
      index += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function throwIfUploadAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error(
    'The Google Drive upload was cancelled because its backup lease was lost.',
  );
  error.name = 'AbortError';
  throw error;
}

function downloadHttpStatus(cause: unknown): number | null {
  if (!(cause instanceof Error)) return null;
  const match = cause.message.match(/(?:HTTP|status(?:\s+code)?)[^0-9]*(\d{3})/i);
  return match ? Number(match[1]) : null;
}

async function throwDownloadError(cause: unknown): Promise<never> {
  if (cause instanceof GoogleApiError) throw cause;
  const status = downloadHttpStatus(cause);
  if (status !== null) throw await responseToGoogleError(status, '', 'download');
  throw new GoogleApiError(
    'network',
    'Network connection failed while downloading the Google Drive backup.',
    undefined,
    true,
  );
}

type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  trashed?: boolean;
  size?: string;
  md5Checksum?: string;
  createdTime?: string;
  modifiedTime?: string;
};

type DriveFileList = {
  files?: DriveFile[];
  nextPageToken?: string;
};

export type DriveUploadProgress = (progress: number) => void;

export type DriveBackupUpload = {
  folderId: string;
  fileId: string;
  fileSize: number;
};

export type DriveBackupFile = {
  id: string;
  name: string;
  size: number | null;
  modifiedTime: string | null;
  md5Checksum: string | null;
};

export type DriveRestoreStage = 'downloading' | 'verifying';

export class GoogleDriveService {
  constructor(private readonly api: GoogleApiClient) {}

  async listBackups(folderIdHint: string | null): Promise<{
    folderId: string | null;
    backups: DriveBackupFile[];
  }> {
    const folder = await this.findExistingFolder(folderIdHint);
    if (!folder) return { folderId: null, backups: [] };
    const files = await this.listFiles(
      `'${escapeQueryValue(folder.id)}' in parents and (name contains '${DRIVE_BACKUP_PREFIX}' or name contains '${DRIVE_AUTO_BACKUP_PREFIX}')`,
      FILE_FIELDS,
    );
    const backups = files
      .filter(
        (file) =>
          (file.name.startsWith(DRIVE_BACKUP_PREFIX) ||
            file.name.startsWith(DRIVE_AUTO_BACKUP_PREFIX)) &&
          isSupportedBackupMimeType(file.mimeType) &&
          !file.trashed,
      )
      .map((file) => ({
        id: file.id,
        name: file.name,
        size:
          typeof file.size === 'string' &&
          /^\d+$/.test(file.size) &&
          Number.isSafeInteger(Number(file.size)) &&
          Number(file.size) > 0
            ? Number(file.size)
            : null,
        modifiedTime: file.modifiedTime ?? null,
        md5Checksum: file.md5Checksum ?? null,
      }))
      .sort((a, b) => (b.modifiedTime ?? '').localeCompare(a.modifiedTime ?? ''));
    return { folderId: folder.id, backups };
  }

  async downloadBackup(
    fileId: string,
    folderIdHint: string | null,
    onStage?: (stage: DriveRestoreStage) => void,
  ): Promise<{ content: string; backup: DriveBackupFile }> {
    onStage?.('downloading');
    const { folderId, backups } = await this.listBackups(folderIdHint);
    const listedBackup = backups.find((file) => file.id === fileId);
    if (!folderId || !listedBackup) {
      throw new GoogleApiError('not_found', 'The selected Khisafe backup is no longer available.');
    }

    const metadata = await this.getFile(fileId);
    const expectedSize = Number(metadata.size);
    const expectedChecksum = metadata.md5Checksum?.toLowerCase();
    if (
      typeof metadata.size !== 'string' ||
      !/^\d+$/.test(metadata.size) ||
      !Number.isSafeInteger(expectedSize) ||
      expectedSize <= 0
    ) {
      throw new GoogleApiError(
        'api',
        'Google Drive backup metadata is incomplete or does not match the selected file.',
      );
    }
    if (
      metadata.name !== listedBackup.name ||
      !isSupportedBackupMimeType(metadata.mimeType) ||
      metadata.trashed ||
      !metadata.parents?.includes(folderId) ||
      !expectedChecksum ||
      !/^[a-f0-9]{32}$/.test(expectedChecksum)
    ) {
      throw new GoogleApiError(
        'api',
        'Google Drive backup metadata is incomplete or does not match the selected file.',
      );
    }

    const url = new URL(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`);
    url.searchParams.set('alt', 'media');
    const tempFileName = `${DRIVE_BACKUP_FILENAME}.${createId()}.download`;
    const temporaryFile = new File(Paths.cache, tempFileName);
    activeDriveTempFileNames.add(tempFileName);
    try {
      const downloadedFile = await this.downloadMediaToFile(url.toString(), temporaryFile);
      onStage?.('verifying');
      const actualSize = downloadedFile.size;
      if (actualSize === null || !Number.isSafeInteger(actualSize) || actualSize !== expectedSize) {
        throw new GoogleApiError(
          'api',
          'The downloaded backup size does not match Google Drive metadata.',
        );
      }

      const checksum = await downloadedFile.digest('MD5');
      if (checksum.toLowerCase() !== expectedChecksum) {
        throw new GoogleApiError(
          'api',
          'The downloaded backup checksum does not match Google Drive metadata.',
        );
      }
      const content = await downloadedFile.text();
      return {
        content,
        backup: {
          id: metadata.id,
          name: metadata.name,
          size: actualSize,
          modifiedTime: metadata.modifiedTime ?? null,
          md5Checksum: expectedChecksum,
        },
      };
    } finally {
      activeDriveTempFileNames.delete(tempFileName);
      if (temporaryFile.exists) temporaryFile.delete();
    }
  }

  async inspectBackupLocation(folderIdHint: string | null, fileIdHint: string | null) {
    const folder = await this.findOrCreateFolder(folderIdHint);
    const files = await this.listBackupFiles(folder.id);
    const file =
      files.find((candidate) => candidate.id === fileIdHint) ??
      [...files].sort((a, b) => (a.modifiedTime ?? '').localeCompare(b.modifiedTime ?? ''))[0] ??
      null;
    return { folderId: folder.id, fileId: file?.id ?? null };
  }

  async uploadBackup(
    content: string,
    folderIdHint: string | null,
    fileIdHint: string | null,
    onProgress?: DriveUploadProgress,
    signal?: AbortSignal,
  ): Promise<DriveBackupUpload> {
    const contentSize = utf8ByteLength(content);
    if (contentSize <= 0) throw new Error('The generated backup file is empty.');

    const file = new File(Paths.cache, `${DRIVE_BACKUP_FILENAME}.${createId()}.upload`);
    try {
      await file.write(content);
      const fileSize = file.size ?? 0;
      if (fileSize !== contentSize) {
        throw new GoogleApiError('api', 'The generated backup file size could not be verified.');
      }

      const checksum = await digestStringAsync(CryptoDigestAlgorithm.MD5, content, {
        encoding: CryptoEncoding.HEX,
      });
      const folder = await this.findOrCreateFolder(folderIdHint);
      const existingFiles = await this.listBackupFiles(folder.id);
      const existing =
        existingFiles.find((candidate) => candidate.id === fileIdHint) ??
        [...existingFiles].sort((a, b) =>
          (a.modifiedTime ?? '').localeCompare(b.modifiedTime ?? ''),
        )[0] ??
        null;
      throwIfUploadAborted(signal);

      let verifiedFile: DriveFile | null = null;
      try {
        verifiedFile = await this.uploadResumableFile(
          file,
          fileSize,
          checksum,
          folder.id,
          existing?.id ?? null,
          onProgress,
          signal,
        );
      } catch (cause) {
        if (signal?.aborted) throw cause;
        const alreadyUploaded = await this.findUploadedFile(folder.id, fileSize, checksum);
        if (!alreadyUploaded) throw cause;
        verifiedFile = alreadyUploaded;
      }

      throwIfUploadAborted(signal);
      if (!verifiedFile.id) {
        throw new GoogleApiError('api', 'Google Drive did not return a backup file ID.');
      }

      const duplicates = await this.listBackupFiles(folder.id);
      for (const duplicate of duplicates) {
        throwIfUploadAborted(signal);
        if (duplicate.id !== verifiedFile.id) await this.moveToTrash(duplicate.id);
      }

      return { folderId: folder.id, fileId: verifiedFile.id, fileSize };
    } finally {
      if (file.exists) file.delete();
    }
  }

  /**
   * Safe replacement upload for automatic monthly backups.
   *
   * Uploads as a NEW file inside the existing `khisafe` folder using the dedicated
   * `khisafe-auto-backup.json` filename and verifies size + MD5 checksum BEFORE
   * returning. Call [cleanupPreviousAutomaticBackups] only after promoting and
   * persisting the returned `fileId`. Never deletes or modifies manual backups.
   */
  async uploadAutomaticBackup(
    content: string,
    folderIdHint: string | null,
    onProgress?: DriveUploadProgress,
    signal?: AbortSignal,
  ): Promise<DriveBackupUpload> {
    const contentSize = utf8ByteLength(content);
    if (contentSize <= 0) throw new Error('The generated backup file is empty.');

    const file = new File(Paths.cache, `${DRIVE_AUTO_BACKUP_FILENAME}.${createId()}.upload`);
    try {
      await file.write(content);
      const fileSize = file.size ?? 0;
      if (fileSize !== contentSize) {
        throw new GoogleApiError('api', 'The generated backup file size could not be verified.');
      }

      const checksum = await digestStringAsync(CryptoDigestAlgorithm.MD5, content, {
        encoding: CryptoEncoding.HEX,
      });
      const folder = await this.findOrCreateFolder(folderIdHint);
      throwIfUploadAborted(signal);

      let verifiedFile: DriveFile | null = null;
      try {
        verifiedFile = await this.uploadResumableFile(
          file,
          fileSize,
          checksum,
          folder.id,
          null,
          onProgress,
          signal,
          DRIVE_AUTO_BACKUP_FILENAME,
        );
      } catch (cause) {
        if (signal?.aborted) throw cause;
        const alreadyUploaded = await this.findUploadedFile(
          folder.id,
          fileSize,
          checksum,
          DRIVE_AUTO_BACKUP_FILENAME,
        );
        if (!alreadyUploaded) throw cause;
        verifiedFile = alreadyUploaded;
      }

      throwIfUploadAborted(signal);
      if (!verifiedFile.id) {
        throw new GoogleApiError('api', 'Google Drive did not return a backup file ID.');
      }

      return { folderId: folder.id, fileId: verifiedFile.id, fileSize };
    } finally {
      if (file.exists) file.delete();
    }
  }

  /**
   * Deletes (trashes) all previous automatic backup files in `folderId` except
   * `keepFileId`. Manual backups (`khisafe-backup.json`) are never touched.
   */
  async cleanupPreviousAutomaticBackups(
    folderId: string,
    keepFileId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const autoFiles = await this.listFiles(
      `'${escapeQueryValue(folderId)}' in parents and name = '${DRIVE_AUTO_BACKUP_FILENAME}'`,
      FILE_FIELDS,
    );
    for (const candidate of autoFiles) {
      throwIfUploadAborted(signal);
      if (candidate.id !== keepFileId) {
        await this.moveToTrash(candidate.id);
      }
    }
  }

  private async downloadMediaToFile(
    url: string,
    destination: File,
    options?: {
      onProgress?: (progress: { bytesWritten: number; totalBytes: number }) => void;
      signal?: AbortSignal;
    },
  ): Promise<File> {
    const downloadWithToken = async (token: string): Promise<File> => {
      return await File.downloadFileAsync(url, destination, {
        headers: { Authorization: `Bearer ${token}` },
        idempotent: true,
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(options?.onProgress ? { onProgress: options.onProgress } : {}),
      });
    };

    try {
      try {
        return await downloadWithToken(await this.api.getUploadToken());
      } catch (cause) {
        if (downloadHttpStatus(cause) !== 401) throw cause;
        return await downloadWithToken(await this.api.refreshAccessToken());
      }
    } catch (cause) {
      return await throwDownloadError(cause);
    }
  }

  private async findOrCreateFolder(folderIdHint: string | null): Promise<DriveFile> {
    const existing = await this.findExistingFolder(folderIdHint);
    if (existing) return existing;

    try {
      return await this.api.requestJson<DriveFile>(`${DRIVE_API}/files?fields=${FILE_FIELDS}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'khisafe',
          mimeType: DRIVE_FOLDER_MIME_TYPE,
          parents: ['root'],
        }),
      });
    } catch (cause) {
      const appearedAfterCreate = await this.listFiles(
        `'root' in parents and name = 'khisafe' and mimeType = '${DRIVE_FOLDER_MIME_TYPE}'`,
        'id,name,mimeType,parents,trashed,createdTime',
      );
      if (appearedAfterCreate[0]) return appearedAfterCreate[0];
      throw cause;
    }
  }

  private async findExistingFolder(folderIdHint: string | null): Promise<DriveFile | null> {
    if (folderIdHint) {
      try {
        const [hinted, root] = await Promise.all([
          this.getFile(folderIdHint),
          this.getFile('root'),
        ]);
        if (
          hinted.name === 'khisafe' &&
          hinted.mimeType === DRIVE_FOLDER_MIME_TYPE &&
          hinted.parents?.includes(root.id) &&
          !hinted.trashed
        ) {
          return hinted;
        }
      } catch (cause) {
        if (!(cause instanceof GoogleApiError) || cause.category !== 'not_found') throw cause;
      }
    }

    const existing = (
      await this.listFiles(
        `'root' in parents and name = 'khisafe' and mimeType = '${DRIVE_FOLDER_MIME_TYPE}'`,
        'id,name,mimeType,parents,trashed,createdTime',
      )
    ).sort((a, b) => (a.createdTime ?? '').localeCompare(b.createdTime ?? ''));
    return existing[0] ?? null;
  }

  private async listBackupFiles(folderId: string): Promise<DriveFile[]> {
    return this.listFiles(
      `'${escapeQueryValue(folderId)}' in parents and name = '${DRIVE_BACKUP_FILENAME}'`,
      FILE_FIELDS,
    );
  }

  private async listFiles(query: string, fields: string): Promise<DriveFile[]> {
    const files: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        q: `${query} and trashed = false`,
        fields: `nextPageToken,files(${fields})`,
        pageSize: '100',
        orderBy: 'modifiedTime',
        spaces: 'drive',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const page = await this.api.requestJson<DriveFileList>(
        `${DRIVE_API}/files?${params.toString()}`,
      );
      files.push(...(page.files ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return files.filter((file) => !file.trashed);
  }

  private getFile(fileId: string): Promise<DriveFile> {
    const params = new URLSearchParams({ fields: FILE_FIELDS });
    return this.api.requestJson<DriveFile>(
      `${DRIVE_API}/files/${encodeURIComponent(fileId)}?${params.toString()}`,
    );
  }

  private async uploadResumableFile(
    file: File,
    fileSize: number,
    checksum: string,
    folderId: string,
    fileId: string | null,
    onProgress?: DriveUploadProgress,
    signal?: AbortSignal,
    filename: string = DRIVE_BACKUP_FILENAME,
  ): Promise<DriveFile> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      throwIfUploadAborted(signal);
      const uploadUrl = await this.startResumableUpload(
        fileSize,
        folderId,
        fileId,
        signal,
        filename,
      );
      const token = await this.api.getUploadToken();
      throwIfUploadAborted(signal);
      const task = file.createUploadTask(uploadUrl, {
        httpMethod: 'PUT',
        uploadType: UploadType.BINARY_CONTENT,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': BACKUP_MIME_TYPE,
          'Content-Range': `bytes 0-${fileSize - 1}/${fileSize}`,
        },
        ...(signal ? { signal } : {}),
        onProgress: ({ bytesSent, totalBytes }) => {
          if (totalBytes > 0) onProgress?.(Math.min(1, bytesSent / totalBytes));
        },
      });

      let result: Awaited<ReturnType<typeof task.uploadAsync>>;
      try {
        result = await task.uploadAsync();
      } catch (cause) {
        if (cause instanceof GoogleApiError) throw cause;
        throw new GoogleApiError(
          'network',
          'Network connection interrupted during upload. Khisafe will retry the backup.',
          undefined,
          true,
        );
      } finally {
        task.release();
      }

      if (result.status === 200 || result.status === 201) {
        throwIfUploadAborted(signal);
        const uploaded = await this.metadataFromUploadResponse(result.body, fileId);
        return this.verifyFile(uploaded.id, folderId, fileSize, checksum, filename);
      }
      if (result.status === 401) {
        await this.api.refreshAccessToken();
        continue;
      }
      if (result.status === 308 && attempt === 0) continue;

      throw await responseToGoogleError(result.status, result.body);
    }
    throw new GoogleApiError(
      'network',
      'Drive upload did not finish. Retry the backup.',
      undefined,
      true,
    );
  }

  private async startResumableUpload(
    fileSize: number,
    folderId: string,
    fileId: string | null,
    signal?: AbortSignal,
    filename: string = DRIVE_BACKUP_FILENAME,
  ): Promise<string> {
    const params = new URLSearchParams({ uploadType: 'resumable', fields: FILE_FIELDS });
    const url = fileId
      ? `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(fileId)}?${params.toString()}`
      : `${DRIVE_UPLOAD_API}/files?${params.toString()}`;
    const metadata = fileId
      ? { name: filename, mimeType: BACKUP_MIME_TYPE }
      : { name: filename, mimeType: BACKUP_MIME_TYPE, parents: [folderId] };
    const response = await this.api.authorizedFetch(url, {
      method: fileId ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': BACKUP_MIME_TYPE,
        'X-Upload-Content-Length': String(fileSize),
      },
      body: JSON.stringify(metadata),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) throw await responseToGoogleError(response.status, await response.text());
    const location = response.headers.get('Location');
    if (!location)
      throw new GoogleApiError('api', 'Google Drive did not start a resumable upload.');
    let uploadUrl: URL;
    try {
      uploadUrl = new URL(location);
    } catch {
      throw new GoogleApiError('api', 'Google Drive returned an invalid upload URL.');
    }
    if (
      uploadUrl.protocol !== 'https:' ||
      uploadUrl.hostname !== 'www.googleapis.com' ||
      uploadUrl.port !== '' ||
      !/^\/upload\/drive\/v3\/files(?:\/[^/]+)?$/.test(uploadUrl.pathname) ||
      uploadUrl.username ||
      uploadUrl.password ||
      uploadUrl.hash ||
      !uploadUrl.searchParams.get('upload_id')
    ) {
      throw new GoogleApiError('api', 'Google Drive returned an unsupported upload URL.');
    }
    return uploadUrl.toString();
  }

  private async metadataFromUploadResponse(
    body: string,
    fileId: string | null,
  ): Promise<DriveFile> {
    if (body) {
      try {
        const file = JSON.parse(body) as DriveFile;
        if (file.id) return file;
      } catch {
        throw new GoogleApiError('api', 'Google Drive returned invalid upload metadata.');
      }
    }
    if (fileId) return this.getFile(fileId);
    throw new GoogleApiError('api', 'Google Drive did not return a backup file ID.');
  }

  private async verifyFile(
    fileId: string,
    folderId: string,
    expectedSize: number,
    expectedChecksum: string,
    expectedName: string = DRIVE_BACKUP_FILENAME,
  ): Promise<DriveFile> {
    const file = await this.getFile(fileId);
    if (
      file.name !== expectedName ||
      file.mimeType !== BACKUP_MIME_TYPE ||
      file.trashed ||
      !file.parents?.includes(folderId) ||
      Number(file.size) !== expectedSize ||
      (file.md5Checksum && file.md5Checksum.toLowerCase() !== expectedChecksum.toLowerCase())
    ) {
      throw new GoogleApiError(
        'api',
        'Google Drive backup verification failed. The previous backup was preserved.',
      );
    }
    return file;
  }

  private async findUploadedFile(
    folderId: string,
    fileSize: number,
    checksum: string,
    filename: string = DRIVE_BACKUP_FILENAME,
  ): Promise<DriveFile | null> {
    const files = await this.listFiles(
      `'${escapeQueryValue(folderId)}' in parents and name = '${filename}'`,
      FILE_FIELDS,
    );
    for (const file of files) {
      if (Number(file.size) !== fileSize) continue;
      if (file.md5Checksum && file.md5Checksum.toLowerCase() !== checksum.toLowerCase()) continue;
      return this.verifyFile(file.id, folderId, fileSize, checksum, filename);
    }
    return null;
  }

  private async moveToTrash(fileId: string): Promise<void> {
    const params = new URLSearchParams({ fields: 'id,trashed' });
    await this.api.requestJson(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?${params}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
  }
}

function escapeQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function responseToGoogleError(
  status: number,
  body: string,
  operation: 'upload' | 'download' = 'upload',
): Promise<GoogleApiError> {
  let reason = '';
  try {
    const payload = JSON.parse(body) as {
      error?: { message?: string; errors?: { reason?: string }[] };
    };
    reason = payload.error?.errors?.[0]?.reason ?? payload.error?.message ?? '';
  } catch {
    reason = '';
  }

  if (status === 401) {
    return new GoogleApiError(
      'authentication',
      'Google authorization expired. Reconnect your Google account.',
      401,
    );
  }
  if (status === 403 && /storageQuotaExceeded/i.test(reason)) {
    return new GoogleApiError(
      'storage',
      'Google Drive storage is full. Free up Drive space and retry.',
      403,
    );
  }
  if (status === 403 && /rateLimit|userRateLimit/i.test(reason)) {
    return new GoogleApiError(
      'rate_limit',
      'Google Drive is busy. Khisafe will retry later.',
      403,
      true,
    );
  }
  if (status === 403) {
    return new GoogleApiError(
      'permission',
      'Google Drive access was denied. Reconnect and approve Drive access.',
      403,
    );
  }
  if (status === 404) {
    return new GoogleApiError('not_found', 'The Drive folder or backup file was not found.', 404);
  }
  if (status === 429 || status >= 500) {
    return new GoogleApiError(
      status === 429 ? 'rate_limit' : 'server',
      'Google Drive is temporarily unavailable. Khisafe will retry later.',
      status,
      true,
    );
  }
  return new GoogleApiError('api', `Google Drive could not complete the ${operation}.`, status);
}
