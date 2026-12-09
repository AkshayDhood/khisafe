import { GoogleApiClient, GoogleApiError } from '../../core/google/googleApiClient';

const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GMAIL_LIST_PAGE_SIZE = 500;

export type GmailMessagePart = {
  mimeType?: string;
  filename?: string;
  headers?: { name?: string; value?: string }[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailMessagePart[];
};

export type GmailMessage = {
  id: string;
  labelIds?: string[];
  internalDate?: string;
  payload?: GmailMessagePart;
};

type GmailMessageList = {
  messages?: { id: string }[];
  nextPageToken?: string;
};

export class GmailApi {
  constructor(private readonly api: GoogleApiClient) {}

  async listMessages(
    afterEpochSeconds: number,
    pageToken?: string,
  ): Promise<GmailMessageList> {
    const params = new URLSearchParams({
      q: `after:${afterEpochSeconds} {in:inbox in:trash}`,
      includeSpamTrash: 'true',
      maxResults: String(GMAIL_LIST_PAGE_SIZE),
      fields: 'messages(id),nextPageToken',
    });
    if (pageToken) params.set('pageToken', pageToken);
    return this.api.requestJson<GmailMessageList>(
      `${GMAIL_API}/messages?${params.toString()}`,
    );
  }

  async getMetadata(messageId: string): Promise<GmailMessage> {
    const params = new URLSearchParams({
      format: 'full',
      fields:
        'id,labelIds,internalDate,payload(mimeType,filename,headers(name,value),body(size,attachmentId),parts(mimeType,filename,headers(name,value),body(size,attachmentId),parts(mimeType,filename,headers(name,value),body(size,attachmentId),parts(mimeType,filename,headers(name,value),body(size,attachmentId)))))',
    });
    return this.api.requestJson<GmailMessage>(
      `${GMAIL_API}/messages/${encodeURIComponent(messageId)}?${params.toString()}`,
    );
  }

  async getFullMessage(messageId: string): Promise<GmailMessage> {
    const params = new URLSearchParams({
      format: 'full',
      fields:
        'id,labelIds,internalDate,payload(mimeType,filename,headers(name,value),body(data,size),parts(mimeType,filename,headers(name,value),body(data,size),parts(mimeType,filename,headers(name,value),body(data,size),parts(mimeType,filename,headers(name,value),body(data,size)))))',
    });
    return this.api.requestJson<GmailMessage>(
      `${GMAIL_API}/messages/${encodeURIComponent(messageId)}?${params.toString()}`,
    );
  }
}

export function isDeletedGmailMessageError(cause: unknown): boolean {
  return cause instanceof GoogleApiError && cause.category === 'not_found';
}

export function gmailHeader(
  message: GmailMessage,
  name: string,
): string {
  return (
    message.payload?.headers?.find((header) => header.name?.toLowerCase() === name.toLowerCase())
      ?.value ?? ''
  );
}

export function hasAttachmentOrNonTextPart(message: GmailMessage): boolean {
  return containsAttachment(message.payload);
}

function containsAttachment(part: GmailMessagePart | undefined): boolean {
  if (!part) return false;
  if (part.filename?.trim()) return true;
  if (part.body?.attachmentId) return true;
  const disposition = part.headers?.find(
    (header) => header.name?.toLowerCase() === 'content-disposition',
  )?.value;
  if (disposition?.toLowerCase().includes('attachment')) return true;
  if (part.mimeType && !part.mimeType.startsWith('text/') && !part.mimeType.startsWith('multipart/')) {
    return true;
  }
  return (part.parts ?? []).some(containsAttachment);
}
