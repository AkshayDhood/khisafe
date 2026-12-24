import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { GoogleApiClient } from '../src/core/google/googleApiClient';
import {
  cleanupStaleDriveBackupTempFiles,
  GoogleDriveService,
  DRIVE_BACKUP_FILENAME,
} from '../src/services/drive/googleDriveService';
import {
  File,
  Paths,
  getMockDownloadFileNames,
  getMockDownloadUrls,
  getMockExistingFileNames,
  getMockFileTextCalls,
  getMockUploadUrls,
  queueMockDownloadErrors,
  resetMockFileSystem,
  setMockDownloadError,
  setMockDownloadResult,
  setMockUploadResults,
} from './mocks/expoFileSystem';

const CONTENT = '{"backup":"verified"}';
const FILE_SIZE = new TextEncoder().encode(CONTENT).length;
const CHECKSUM = 'a'.repeat(32);
const FOLDER = {
  id: 'khisafe-folder',
  name: 'khisafe',
  mimeType: 'application/vnd.google-apps.folder',
  parents: ['root'],
};

type MockApiOptions = {
  initialFiles?: DriveFile[];
  finalFiles?: DriveFile[];
  verifiedFiles?: Record<string, DriveFile>;
  uploadLocation?: string;
  downloadContent?: string;
  downloadSize?: number;
};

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

function validBackupFile(id: string): DriveFile {
  return {
    id,
    name: DRIVE_BACKUP_FILENAME,
    mimeType: 'application/json',
    parents: [FOLDER.id],
    size: String(FILE_SIZE),
    md5Checksum: CHECKSUM,
    modifiedTime: '2026-11-01T00:00:00.000Z',
  };
}

function createService(options: MockApiOptions = {}) {
  const initialFiles = options.initialFiles ?? [];
  const finalFiles = options.finalFiles ?? initialFiles;
  let listCalls = 0;
  const trashed: string[] = [];
  const uploadStarts: string[] = [];
  const mediaContent = options.downloadContent ?? CONTENT;
  setMockDownloadResult(mediaContent, options.downloadSize);
  const api = {
    requestJson: jest.fn(async (url: string, init?: RequestInit) => {
      const requestUrl = new URL(url);
      const method = (init?.method ?? 'GET').toUpperCase();
      const fileId = requestUrl.pathname.split('/').pop();

      if (requestUrl.pathname.endsWith('/files') && method === 'GET') {
        const query = requestUrl.searchParams.get('q') ?? '';
        if (query.includes("'root' in parents")) return { files: [FOLDER] };
        if (query.includes(`'${FOLDER.id}' in parents`)) {
          listCalls += 1;
          return { files: listCalls === 1 ? initialFiles : finalFiles };
        }
      }

      if (requestUrl.pathname.includes('/files/') && method === 'GET') {
        return options.verifiedFiles?.[fileId ?? ''] ?? validBackupFile(fileId ?? '');
      }

      if (requestUrl.pathname.includes('/files/') && method === 'PATCH') {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        if (body.trashed === true && fileId) trashed.push(fileId);
        return { id: fileId, trashed: body.trashed ?? false };
      }

      throw new Error(`Unexpected Drive API request: ${method} ${url}`);
    }),
    authorizedFetch: jest.fn(async (url: string) => {
      uploadStarts.push(url);
      const requestUrl = new URL(url);
      return {
        ok: true,
        headers: {
          get: () =>
            options.uploadLocation ??
            `https://www.googleapis.com${requestUrl.pathname}?upload_id=session`,
        },
      };
    }),
    getUploadToken: jest.fn(async () => 'access-token'),
    refreshAccessToken: jest.fn(async () => 'access-token'),
  };

  return {
    service: new GoogleDriveService(api as unknown as GoogleApiClient),
    api,
    trashed,
    uploadStarts,
  };
}

describe('Google Drive backup upload', () => {
  beforeEach(() => {
    resetMockFileSystem();
  });

  it('updates the existing backup, retries an interrupted resumable session, then trashes duplicates', async () => {
    const oldFile = {
      ...validBackupFile('existing-backup'),
      size: '1',
      md5Checksum: 'b'.repeat(32),
    };
    const duplicate = {
      ...validBackupFile('duplicate-backup'),
      size: '1',
      md5Checksum: 'b'.repeat(32),
    };
    const { service, uploadStarts, trashed } = createService({
      initialFiles: [oldFile, duplicate],
      finalFiles: [oldFile, duplicate],
    });
    setMockUploadResults(
      { status: 308, body: '' },
      { status: 200, body: JSON.stringify({ id: oldFile.id }) },
    );

    await expect(service.uploadBackup(CONTENT, FOLDER.id, oldFile.id)).resolves.toEqual({
      folderId: FOLDER.id,
      fileId: oldFile.id,
      fileSize: FILE_SIZE,
    });

    expect(uploadStarts).toHaveLength(2);
    expect(uploadStarts.every((url) => url.includes(`/files/${oldFile.id}?`))).toBe(true);
    expect(getMockUploadUrls()).toHaveLength(2);
    expect(trashed).toEqual([duplicate.id]);
  });

  it('creates a single Drive backup file when none exists', async () => {
    const created = validBackupFile('new-backup');
    const { service, uploadStarts } = createService({
      initialFiles: [],
      finalFiles: [created],
      verifiedFiles: { [created.id]: created },
    });
    setMockUploadResults({ status: 201, body: JSON.stringify({ id: created.id }) });

    await expect(service.uploadBackup(CONTENT, null, null)).resolves.toMatchObject({
      folderId: FOLDER.id,
      fileId: created.id,
      fileSize: FILE_SIZE,
    });
    expect(uploadStarts[0]).toContain('/files?');
  });

  it('preserves the prior backup and does not trash duplicates when an upload is interrupted', async () => {
    const existing = {
      ...validBackupFile('existing-backup'),
      size: '1',
      md5Checksum: 'b'.repeat(32),
    };
    const duplicate = {
      ...validBackupFile('duplicate-backup'),
      size: '1',
      md5Checksum: 'b'.repeat(32),
    };
    const { service, trashed } = createService({ initialFiles: [existing, duplicate] });
    setMockUploadResults({ status: 500, body: 'temporary upload failure' });

    await expect(service.uploadBackup(CONTENT, FOLDER.id, existing.id)).rejects.toMatchObject({
      category: 'server',
      retryable: true,
    });
    expect(trashed).toEqual([]);
  });

  it('classifies a native upload interruption as retryable and preserves the prior backup', async () => {
    const existing = {
      ...validBackupFile('existing-backup'),
      size: '1',
      md5Checksum: 'b'.repeat(32),
    };
    const { service, trashed } = createService({ initialFiles: [existing] });
    setMockUploadResults(new Error('socket closed before upload completed'));

    await expect(service.uploadBackup(CONTENT, FOLDER.id, existing.id)).rejects.toMatchObject({
      category: 'network',
      retryable: true,
    });
    expect(trashed).toEqual([]);
  });

  it('does not trash the previous backup when uploaded metadata fails verification', async () => {
    const existing = {
      ...validBackupFile('existing-backup'),
      size: '1',
      md5Checksum: 'b'.repeat(32),
    };
    const created = { ...validBackupFile('new-backup'), size: '1' };
    const { service, trashed } = createService({
      initialFiles: [existing],
      verifiedFiles: { [created.id]: created },
    });
    setMockUploadResults({ status: 201, body: JSON.stringify({ id: created.id }) });

    await expect(service.uploadBackup(CONTENT, FOLDER.id, existing.id)).rejects.toThrow(
      /verification failed/i,
    );
    expect(trashed).toEqual([]);
  });

  it('rejects a resumable upload URL outside the Google Drive upload endpoint', async () => {
    const { service, trashed } = createService({
      uploadLocation: 'https://upload.example/session?upload_id=session',
    });

    await expect(service.uploadBackup(CONTENT, null, null)).rejects.toMatchObject({
      category: 'api',
    });
    expect(trashed).toEqual([]);
  });

  it('lists backups by modification time rather than creation time', async () => {
    const older = {
      ...validBackupFile('older'),
      createdTime: '2026-11-09T00:00:00.000Z',
      modifiedTime: '2026-11-09T00:00:00.000Z',
    };
    const recentlyUpdated = {
      ...validBackupFile('recently-updated'),
      createdTime: '2026-10-01T00:00:00.000Z',
      modifiedTime: '2026-11-10T00:00:00.000Z',
    };
    const { service } = createService({ initialFiles: [older, recentlyUpdated] });

    const result = await service.listBackups(FOLDER.id);

    expect(result.backups.map((file) => file.id)).toEqual(['recently-updated', 'older']);
    expect(result.backups[0]?.modifiedTime).toBe('2026-11-10T00:00:00.000Z');
  });

  it('rejects malformed Drive size metadata before requesting contents', async () => {
    const malformed = { ...validBackupFile('malformed-size'), size: 'unknown' };
    const { service, api } = createService({
      initialFiles: [malformed],
      verifiedFiles: { [malformed.id]: malformed },
    });

    await expect(service.downloadBackup(malformed.id, FOLDER.id)).rejects.toThrow(
      /metadata is incomplete/i,
    );
    expect(api.authorizedFetch).not.toHaveBeenCalled();
    expect(getMockDownloadUrls()).toHaveLength(0);
  });

  it('rejects an understated Drive size after checking actual downloaded bytes', async () => {
    const understated = { ...validBackupFile('understated'), size: String(FILE_SIZE - 1) };
    const { service } = createService({
      initialFiles: [understated],
      verifiedFiles: { [understated.id]: understated },
    });

    await expect(service.downloadBackup(understated.id, FOLDER.id)).rejects.toThrow(/size/i);
    expect(getMockFileTextCalls()).toBe(0);
    expect(getMockExistingFileNames()).toEqual([]);
  });

  it('rejects an incomplete download whose actual file size differs from metadata', async () => {
    const file = validBackupFile('incomplete');
    const { service } = createService({
      initialFiles: [file],
      downloadContent: CONTENT.slice(0, -1),
    });

    await expect(service.downloadBackup(file.id, FOLDER.id)).rejects.toThrow(/size/i);
    expect(getMockFileTextCalls()).toBe(0);
    expect(getMockExistingFileNames()).toEqual([]);
  });

  it('accepts a complete download with matching size and checksum', async () => {
    const file = validBackupFile('valid-download');
    const { service } = createService({ initialFiles: [file] });

    await expect(service.downloadBackup(file.id, FOLDER.id)).resolves.toMatchObject({
      content: CONTENT,
      backup: { id: file.id, size: FILE_SIZE },
    });
    expect(getMockFileTextCalls()).toBe(1);
    expect(getMockExistingFileNames()).toEqual([]);
  });

  it('retries a download once after refreshing an expired access token on HTTP 401', async () => {
    const file = validBackupFile('expired-token-download');
    const { service, api } = createService({ initialFiles: [file] });
    queueMockDownloadErrors(new Error('response has status: 401'));

    await expect(service.downloadBackup(file.id, FOLDER.id)).resolves.toMatchObject({
      content: CONTENT,
      backup: { id: file.id, size: FILE_SIZE },
    });
    expect(api.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(getMockDownloadUrls()).toHaveLength(2);
    expect(getMockExistingFileNames()).toEqual([]);
  });

  it('cleans a partial temporary file after a failed download', async () => {
    const file = validBackupFile('cancelled-download');
    const { service } = createService({ initialFiles: [file] });
    setMockDownloadError(new Error('The download failed mid-stream.'));

    await expect(service.downloadBackup(file.id, FOLDER.id)).rejects.toMatchObject({
      category: 'network',
    });
    expect(getMockFileTextCalls()).toBe(0);
    expect(getMockExistingFileNames()).toEqual([]);
  });

  it('uses separate temporary files for concurrent downloads', async () => {
    const file = validBackupFile('concurrent-download');
    const { service } = createService({ initialFiles: [file] });

    await Promise.all([
      service.downloadBackup(file.id, FOLDER.id),
      service.downloadBackup(file.id, FOLDER.id),
    ]);

    const fileNames = getMockDownloadFileNames();
    expect(fileNames).toHaveLength(2);
    expect(new Set(fileNames).size).toBe(2);
    expect(getMockExistingFileNames()).toEqual([]);
  });

  it('rejects a downloaded backup whose MD5 does not match Drive metadata', async () => {
    const file = { ...validBackupFile('checksum-mismatch'), md5Checksum: 'b'.repeat(32) };
    const { service } = createService({
      initialFiles: [file],
      verifiedFiles: { [file.id]: file },
    });

    await expect(service.downloadBackup(file.id, FOLDER.id)).rejects.toThrow(/checksum/i);
    expect(getMockExistingFileNames()).toEqual([]);
  });

  it('cleans only stale Drive restore temp files and preserves unrelated cache files', () => {
    new File(Paths.cache, 'khisafe-backup.json.abc-123.download').write('stale');
    new File(Paths.cache, 'unrelated-cache.json').write('keep');

    cleanupStaleDriveBackupTempFiles();

    expect(getMockExistingFileNames()).toEqual(['unrelated-cache.json']);
  });
});
