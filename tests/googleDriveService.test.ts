import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { GoogleApiClient } from '../src/core/google/googleApiClient';
import {
  GoogleDriveService,
  DRIVE_BACKUP_FILENAME,
} from '../src/services/drive/googleDriveService';
import {
  getMockUploadUrls,
  resetMockFileSystem,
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
};

function validBackupFile(id: string): DriveFile {
  return {
    id,
    name: DRIVE_BACKUP_FILENAME,
    mimeType: 'application/json',
    parents: [FOLDER.id],
    size: String(FILE_SIZE),
    md5Checksum: CHECKSUM,
  };
}

function createService(options: MockApiOptions = {}) {
  const initialFiles = options.initialFiles ?? [];
  const finalFiles = options.finalFiles ?? initialFiles;
  let listCalls = 0;
  const trashed: string[] = [];
  const uploadStarts: string[] = [];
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
});
