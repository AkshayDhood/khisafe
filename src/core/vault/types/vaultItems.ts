export type VaultItemType = 'NOTE' | 'PASSWORD' | 'BIRTHDAY' | 'REMINDER';

export type VaultItem = {
  id: string;
  type: VaultItemType;
  title: string;
  categoryId: string | null;
  isArchived: boolean;
  isDeleted: boolean;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type VaultItemRow = {
  id: string;
  type: string;
  title: string;
  category_id: string | null;
  is_archived: number;
  is_deleted: number;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
};

export type VaultItemInput = {
  id?: string;
  type: VaultItemType;
  title: string;
  categoryId?: string | null;
  isArchived?: boolean;
  isDeleted?: boolean;
  deletedAt?: string | null;
};

export type VaultItemData = {
  id: string;
  itemId: string;
  fieldKey: string;
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: number;
  algorithm: string;
  createdAt: string;
  updatedAt: string;
};

export type VaultItemDataRow = {
  id: string;
  item_id: string;
  field_key: string;
  ciphertext: string;
  iv: string;
  auth_tag: string;
  key_version: number;
  algorithm: string;
  created_at: string;
  updated_at: string;
};
