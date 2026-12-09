import { CryptoDigestAlgorithm, CryptoEncoding, digestStringAsync } from 'expo-crypto';
import { File, Paths, UploadType } from 'expo-file-system';
import { GoogleApiClient, GoogleApiError } from '../../core/google/googleApiClient';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
export const DRIVE_BACKUP_FILENAME = 'khisafe-backup.json';
const BACKUP_MIME_TYPE = 'application/json';
const DRIVE_FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';
const FILE_FIELDS = 'id,name,mimeType,parents,trashed,size,md5Checksum,createdTime';

type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  trashed?: boolean;
  size?: string;
  md5Checksum?: string;
  createdTime?: string;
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

export class GoogleDriveService {
  constructor(private readonly api: GoogleApiClient) {}

  async inspectBackupLocation(folderIdHint: string | null, fileIdHint: string | null) {
    const folder = await this.findOrCreateFolder(folderIdHint);
    const files = await this.listBackupFiles(folder.id);
    const file =
      files.find((candidate) => candidate.id === fileIdHint) ??
      [...files].sort((a, b) => (a.createdTime ?? '').localeCompare(b.createdTime ?? ''))[0] ??
      null;
    return { folderId: folder.id, fileId: file?.id ?? null };
  }

  async uploadBackup(
    content: string,
    folderIdHint: string | null,
    fileIdHint: string | null,
    onProgress?: DriveUploadProgress,
  ): Promise<DriveBackupUpload> {
    const file = new File(Paths.cache, DRIVE_BACKUP_FILENAME);
    try {
      file.write(content);
      const fileSize = file.size ?? 0;
      if (fileSize <= 0) throw new Error('The generated backup file is empty.');

      const checksum = await digestStringAsync(CryptoDigestAlgorithm.MD5, content, {
        encoding: CryptoEncoding.HEX,
      });
      const folder = await this.findOrCreateFolder(folderIdHint);
      const existingFiles = await this.listBackupFiles(folder.id);
      const existing =
        existingFiles.find((candidate) => candidate.id === fileIdHint) ??
        [...existingFiles].sort((a, b) =>
          (a.createdTime ?? '').localeCompare(b.createdTime ?? ''),
        )[0] ??
        null;

      let verifiedFile: DriveFile | null = null;
      try {
        verifiedFile = await this.uploadResumableFile(
          file,
          fileSize,
          checksum,
          folder.id,
          existing?.id ?? null,
          onProgress,
        );
      } catch (cause) {
        const alreadyUploaded = await this.findUploadedFile(folder.id, fileSize, checksum);
        if (!alreadyUploaded) throw cause;
        verifiedFile = alreadyUploaded;
      }

      if (!verifiedFile.id) {
        throw new GoogleApiError('api', 'Google Drive did not return a backup file ID.');
      }

      const duplicates = await this.listBackupFiles(folder.id);
      for (const duplicate of duplicates) {
        if (duplicate.id !== verifiedFile.id) await this.moveToTrash(duplicate.id);
      }

      return { folderId: folder.id, fileId: verifiedFile.id, fileSize };
    } finally {
      if (file.exists) file.delete();
    }
  }

  private async findOrCreateFolder(folderIdHint: string | null): Promise<DriveFile> {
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
    if (existing[0]) return existing[0];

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
        orderBy: 'createdTime',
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
  ): Promise<DriveFile> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const uploadUrl = await this.startResumableUpload(fileSize, folderId, fileId);
      const token = await this.api.getUploadToken();
      const task = file.createUploadTask(uploadUrl, {
        httpMethod: 'PUT',
        uploadType: UploadType.BINARY_CONTENT,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': BACKUP_MIME_TYPE,
          'Content-Range': `bytes 0-${fileSize - 1}/${fileSize}`,
        },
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
        const uploaded = await this.metadataFromUploadResponse(result.body, fileId);
        return this.verifyFile(uploaded.id, folderId, fileSize, checksum);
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
  ): Promise<string> {
    const params = new URLSearchParams({ uploadType: 'resumable', fields: FILE_FIELDS });
    const url = fileId
      ? `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(fileId)}?${params.toString()}`
      : `${DRIVE_UPLOAD_API}/files?${params.toString()}`;
    const metadata = fileId
      ? { name: DRIVE_BACKUP_FILENAME, mimeType: BACKUP_MIME_TYPE }
      : { name: DRIVE_BACKUP_FILENAME, mimeType: BACKUP_MIME_TYPE, parents: [folderId] };
    const response = await this.api.authorizedFetch(url, {
      method: fileId ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': BACKUP_MIME_TYPE,
        'X-Upload-Content-Length': String(fileSize),
      },
      body: JSON.stringify(metadata),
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
  ): Promise<DriveFile> {
    const file = await this.getFile(fileId);
    if (
      file.name !== DRIVE_BACKUP_FILENAME ||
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
  ): Promise<DriveFile | null> {
    const files = await this.listBackupFiles(folderId);
    for (const file of files) {
      if (Number(file.size) !== fileSize) continue;
      if (file.md5Checksum && file.md5Checksum.toLowerCase() !== checksum.toLowerCase()) continue;
      return this.verifyFile(file.id, folderId, fileSize, checksum);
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

async function responseToGoogleError(status: number, body: string): Promise<GoogleApiError> {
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
  return new GoogleApiError('api', 'Google Drive could not complete the upload.', status);
}
