export type VaultCategory = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
};

export type VaultCategoryRow = {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
};

export type VaultCategoryInput = {
  id?: string;
  name: string;
};
