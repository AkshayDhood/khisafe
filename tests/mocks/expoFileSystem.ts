type UploadResult = { status: number; body: string };
type UploadProgress = { bytesSent: number; totalBytes: number };
type UploadOptions = {
  onProgress?: (progress: UploadProgress) => void;
};
type DownloadProgress = { bytesWritten: number; totalBytes: number };
type DownloadOptions = {
  headers?: Record<string, string>;
  idempotent?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
};
const uploadResults: (UploadResult | Error)[] = [];
const uploadUrls: string[] = [];
const downloadUrls: string[] = [];
const downloadFileNames: string[] = [];
const files = new Map<string, { content: string; size: number }>();
let downloadContent = '';
let downloadSize: number | undefined;
let downloadError: Error | null = null;
const downloadErrors: Error[] = [];
let fileTextCalls = 0;

export const Paths = { cache: { uri: 'file:///cache' } };
export const UploadType = { BINARY_CONTENT: 0 };

export function setMockUploadResults(...results: (UploadResult | Error)[]): void {
  uploadResults.splice(0, uploadResults.length, ...results);
}

export function getMockUploadUrls(): string[] {
  return [...uploadUrls];
}

export function resetMockFileSystem(): void {
  uploadResults.length = 0;
  uploadUrls.length = 0;
  downloadUrls.length = 0;
  downloadFileNames.length = 0;
  files.clear();
  downloadContent = '';
  downloadSize = undefined;
  downloadError = null;
  downloadErrors.length = 0;
  fileTextCalls = 0;
}

export function setMockDownloadResult(content: string, size?: number): void {
  downloadContent = content;
  downloadSize = size;
}

export function getMockDownloadUrls(): string[] {
  return [...downloadUrls];
}

export function getMockDownloadFileNames(): string[] {
  return [...downloadFileNames];
}

export function getMockExistingFileNames(): string[] {
  return [...files.keys()].map((uri) => uri.split('/').pop() ?? uri);
}

export function setMockDownloadError(error: Error | null): void {
  downloadError = error;
}

export function queueMockDownloadErrors(...errors: Error[]): void {
  downloadErrors.push(...errors);
}

export function getMockFileTextCalls(): number {
  return fileTextCalls;
}

export class Directory {
  readonly uri: string;

  constructor(directory: unknown) {
    this.uri =
      typeof directory === 'object' && directory !== null && 'uri' in directory
        ? String(directory.uri)
        : String(directory);
  }

  get exists(): boolean {
    return true;
  }

  list(): (Directory | File)[] {
    const prefix = `${this.uri.replace(/\/$/, '')}/`;
    return [...files.keys()]
      .filter((uri) => uri.startsWith(prefix))
      .map((uri) => new File(this.uri, uri.slice(prefix.length)));
  }
}

export class File {
  readonly uri: string;

  static async downloadFileAsync(
    url: string,
    destination: File,
    options?: DownloadOptions,
  ): Promise<File> {
    downloadUrls.push(url);
    if (destination.name) downloadFileNames.push(destination.name);
    const queuedError = downloadErrors.shift();
    if (queuedError) {
      throw queuedError;
    }
    if (downloadError) {
      destination.write(downloadContent);
      throw downloadError;
    }
    const size = downloadSize ?? new TextEncoder().encode(downloadContent).length;
    options?.onProgress?.({ bytesWritten: size, totalBytes: size });
    if (options?.signal?.aborted) {
      const error = new Error('Download aborted.');
      error.name = 'AbortError';
      throw error;
    }
    destination.write(downloadContent);
    destination.size = size;
    return destination;
  }

  constructor(
    readonly directory: unknown,
    readonly name?: string,
  ) {
    const directoryUri =
      typeof directory === 'object' && directory !== null && 'uri' in directory
        ? String(directory.uri)
        : String(directory);
    this.uri = name ? `${directoryUri.replace(/\/$/, '')}/${name}` : directoryUri;
  }

  get exists(): boolean {
    return files.has(this.uri);
  }

  get size(): number | null {
    return files.get(this.uri)?.size ?? null;
  }

  set size(size: number | null) {
    const existing = files.get(this.uri);
    if (existing && size !== null) files.set(this.uri, { ...existing, size });
  }

  write(content: string): void {
    files.set(this.uri, {
      content,
      size: new TextEncoder().encode(content).length,
    });
  }

  delete(): void {
    files.delete(this.uri);
  }

  async text(): Promise<string> {
    fileTextCalls += 1;
    return files.get(this.uri)?.content ?? '';
  }

  async digest(_algorithm: string): Promise<string> {
    return 'a'.repeat(32);
  }

  createUploadTask(url: string, options: UploadOptions) {
    uploadUrls.push(url);
    return {
      uploadAsync: async (): Promise<UploadResult> => {
        options.onProgress?.({ bytesSent: this.size ?? 0, totalBytes: this.size ?? 0 });
        const result = uploadResults.shift();
        if (result instanceof Error) throw result;
        if (!result) throw new Error('No mocked upload result is available.');
        return result;
      },
      release: () => undefined,
    };
  }
}
