type UploadResult = { status: number; body: string };
type UploadProgress = { bytesSent: number; totalBytes: number };
type UploadOptions = {
  onProgress?: (progress: UploadProgress) => void;
};

const uploadResults: (UploadResult | Error)[] = [];
const uploadUrls: string[] = [];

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
}

export class File {
  exists = false;
  size: number | null = null;
  private content = '';

  constructor(
    readonly directory: unknown,
    readonly name?: string,
  ) {}

  write(content: string): void {
    this.content = content;
    this.size = new TextEncoder().encode(content).length;
    this.exists = true;
  }

  delete(): void {
    this.exists = false;
    this.content = '';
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
