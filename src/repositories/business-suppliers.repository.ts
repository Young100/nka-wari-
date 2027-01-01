import type { ApiService } from '../services/api.service.ts';
import { AppError } from '../utils/errors.ts';
import type { SupplierProfile } from '../shared/types.ts';

export interface BusinessSupplierBalance {
  currency: 'XOF' | 'EUR' | 'USD';
  totalAmount: number;
  paidAmount: number;
  remainingAmount: number;
}

export interface BusinessSupplier {
  id: string;
  businessSpaceId: string;
  name: string;
  category: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  balances: BusinessSupplierBalance[];
}

export interface UpsertBusinessSupplierInput {
  businessSpaceId: string;
  supplierId?: string | null;
  name: string;
  category?: string | null;
  phone?: string | null;
  email?: string | null;
  city?: string | null;
  notes?: string | null;
}

interface RawSupplierBalance {
  currency: BusinessSupplierBalance['currency'];
  total_amount: string | number;
  paid_amount: string | number;
  remaining_amount: string | number;
}

interface RawBusinessSupplier {
  id: string;
  workspace_id: string;
  name: string;
  category: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  balances?: RawSupplierBalance[];
}

function amount(value: string | number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new AppError('Les soldes du fournisseur reçus du serveur sont invalides.', {
      code: 'SERVER', retryable: true,
    });
  }
  return parsed;
}

function mapSupplier(row: RawBusinessSupplier): BusinessSupplier {
  if (!row || typeof row.id !== 'string' || typeof row.workspace_id !== 'string'
    || typeof row.name !== 'string' || !Array.isArray(row.balances ?? [])) {
    throw new AppError('La réponse du répertoire fournisseurs est invalide.', {
      code: 'SERVER', retryable: true,
    });
  }
  return {
    id: row.id,
    businessSpaceId: row.workspace_id,
    name: row.name,
    category: row.category ?? null,
    phone: row.phone ?? null,
    email: row.email ?? null,
    city: row.city ?? null,
    notes: row.notes ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at ?? null,
    balances: (row.balances ?? []).map((balance) => ({
      currency: balance.currency,
      totalAmount: amount(balance.total_amount),
      paidAmount: amount(balance.paid_amount),
      remainingAmount: amount(balance.remaining_amount),
    })),
  };
}

export interface BusinessSuppliersRepository {
  load(businessSpaceId: string): Promise<BusinessSupplier[]>;
  upsert(input: UpsertBusinessSupplierInput): Promise<BusinessSupplier>;
  archive(businessSpaceId: string, supplierId: string): Promise<void>;
}

export class AuthenticatedBusinessSuppliersRepository implements BusinessSuppliersRepository {
  constructor(private readonly api: ApiService) {}

  async load(businessSpaceId: string): Promise<BusinessSupplier[]> {
    const rows = await this.api.get<RawBusinessSupplier[]>(
      `/api/business/suppliers?workspaceId=${encodeURIComponent(businessSpaceId)}`,
      'Impossible de charger le répertoire fournisseurs.'
    );
    if (!Array.isArray(rows)) throw new AppError('Réponse fournisseurs invalide.', { code: 'SERVER' });
    return rows.map(mapSupplier);
  }

  async upsert(input: UpsertBusinessSupplierInput): Promise<BusinessSupplier> {
    const row = await this.api.post<RawBusinessSupplier>(
      '/api/business/suppliers',
      {
        workspaceId: input.businessSpaceId,
        supplierId: input.supplierId ?? null,
        name: input.name,
        category: input.category ?? null,
        phone: input.phone ?? null,
        email: input.email ?? null,
        city: input.city ?? null,
        notes: input.notes ?? null,
      },
      'Impossible d’enregistrer la fiche fournisseur.'
    );
    return mapSupplier(row);
  }

  async archive(businessSpaceId: string, supplierId: string): Promise<void> {
    await this.api.post(
      `/api/business/suppliers/${encodeURIComponent(supplierId)}/archive`,
      { workspaceId: businessSpaceId },
      'Impossible d’archiver ce fournisseur.'
    );
  }
}

export class DemoBusinessSuppliersRepository implements BusinessSuppliersRepository {
  private suppliers: BusinessSupplier[];

  constructor(initial: SupplierProfile[] = []) {
    const now = new Date().toISOString();
    this.suppliers = initial.map((supplier) => ({
      id: supplier.id,
      businessSpaceId: supplier.businessSpaceId,
      name: supplier.name,
      category: supplier.category || null,
      phone: supplier.phone || null,
      email: null,
      city: supplier.city || null,
      notes: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      balances: [{
        currency: supplier.currency,
        totalAmount: supplier.totalAmount,
        paidAmount: supplier.paidAmount,
        remainingAmount: Math.max(0, supplier.totalAmount - supplier.paidAmount),
      }],
    }));
  }

  async load(businessSpaceId: string): Promise<BusinessSupplier[]> {
    return this.suppliers.filter((supplier) => supplier.businessSpaceId === businessSpaceId && !supplier.archivedAt)
      .map((supplier) => ({ ...supplier, balances: supplier.balances.map((balance) => ({ ...balance })) }));
  }

  async upsert(input: UpsertBusinessSupplierInput): Promise<BusinessSupplier> {
    const name = input.name.trim();
    if (!name) throw new AppError('Le nom du fournisseur est obligatoire.', { code: 'VALIDATION' });
    const now = new Date().toISOString();
    const current = input.supplierId
      ? this.suppliers.find((supplier) => supplier.id === input.supplierId && supplier.businessSpaceId === input.businessSpaceId)
      : undefined;
    const duplicate = this.suppliers.find((supplier) => supplier.businessSpaceId === input.businessSpaceId
      && supplier.id !== current?.id && supplier.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase()
      && !supplier.archivedAt);
    if (duplicate) throw new AppError('Un fournisseur portant ce nom existe déjà dans cet espace.', { code: 'CONFLICT' });
    const next: BusinessSupplier = {
      id: current?.id ?? crypto.randomUUID(),
      businessSpaceId: input.businessSpaceId,
      name,
      category: input.category?.trim() || null,
      phone: input.phone?.trim() || null,
      email: input.email?.trim() || null,
      city: input.city?.trim() || null,
      notes: input.notes?.trim() || null,
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
      archivedAt: null,
      balances: current?.balances ?? [],
    };
    this.suppliers = current
      ? this.suppliers.map((supplier) => supplier.id === current.id ? next : supplier)
      : [...this.suppliers, next];
    return next;
  }

  async archive(businessSpaceId: string, supplierId: string): Promise<void> {
    const current = this.suppliers.find((supplier) => supplier.id === supplierId && supplier.businessSpaceId === businessSpaceId);
    if (!current) throw new AppError('Fournisseur introuvable.', { code: 'NOT_FOUND' });
    this.suppliers = this.suppliers.map((supplier) => supplier.id === supplierId
      ? { ...supplier, archivedAt: new Date().toISOString() } : supplier);
  }
}
