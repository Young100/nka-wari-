import type {
  Activity,
  BusinessSpace,
  PersonalSpace,
  WorkspaceOverviewDomain,
} from '../types/domain.ts';
import type {
  RawApiActivityDto,
  RawApiBusinessSpaceDto,
  RawApiOverviewResponseDto,
  RawApiPersonalSpaceDto,
} from '../types/dto.ts';
import type { SpaceSummaryViewModel } from '../types/view-models.ts';
import {
  mapRawAccountsToDomain,
  normalizeCurrencyCode,
  sumAccountBalancesByCurrency,
} from './accounts.mapper.ts';
import { AppError } from '../utils/errors.ts';

function assertValidBusinessSpaceId(rawId: unknown): string {
  if (rawId === null || rawId === undefined) {
    throw new AppError(
      'Réponse invalide lors de la lecture de l’espace professionnel : identifiant manquant.',
      { code: 'SERVER', retryable: true }
    );
  }
  const normalized = String(rawId).trim();
  if (!normalized || normalized === 'undefined' || normalized === 'null') {
    throw new AppError(
      'Réponse invalide lors de la lecture de l’espace professionnel : identifiant invalide.',
      { code: 'SERVER', retryable: true }
    );
  }
  return normalized;
}

export function mapRawPersonalSpaceToDomain(
  dto: RawApiPersonalSpaceDto | null | undefined
): PersonalSpace | null {
  if (!dto) return null;
  return {
    id: String(dto.id),
    label:
      typeof dto.label === 'string' && dto.label.trim().length > 0
        ? dto.label.trim()
        : 'Mon Espace Personnel',
    primaryCurrency: normalizeCurrencyCode(dto.primaryCurrency),
  };
}

export function mapRawActivityToDomain(dto: RawApiActivityDto): Activity {
  return {
    id: String(dto.id),
    businessSpaceId: String(dto.businessSpaceId),
    code:
      typeof dto.code === 'string' && dto.code.trim().length > 0
        ? dto.code.trim()
        : 'ACT-01',
    name:
      typeof dto.name === 'string' && dto.name.trim().length > 0
        ? dto.name.trim()
        : 'Activité principale',
    sector:
      typeof dto.sector === 'string' && dto.sector.trim().length > 0
        ? dto.sector.trim()
        : 'Services & Commerce',
    isActive: dto.isActive !== false,
  };
}

export function mapRawBusinessSpaceToDomain(
  dto: RawApiBusinessSpaceDto
): BusinessSpace {
  if (!dto || typeof dto !== 'object') {
    throw new AppError(
      'Réponse invalide lors de la lecture de l’espace professionnel.',
      { code: 'SERVER', retryable: true }
    );
  }

  const validId = assertValidBusinessSpaceId(dto.id);
  const activities = Array.isArray(dto.activities)
    ? dto.activities.map(mapRawActivityToDomain)
    : [];

  return {
    id: validId,
    name:
      typeof dto.name === 'string' && dto.name.trim().length > 0
        ? dto.name.trim()
        : 'Espace Professionnel',
    legalForm:
      typeof dto.legalForm === 'string' && dto.legalForm.trim().length > 0
        ? dto.legalForm.trim()
        : 'Entreprise Individuelle',
    ifuNumber:
      typeof dto.ifuNumber === 'string' && dto.ifuNumber.trim().length > 0
        ? dto.ifuNumber.trim()
        : null,
    rccmNumber:
      typeof dto.rccmNumber === 'string' && dto.rccmNumber.trim().length > 0
        ? dto.rccmNumber.trim()
        : null,
    primaryCurrency: normalizeCurrencyCode(dto.primaryCurrency),
    countryCode:
      typeof dto.countryCode === 'string' && dto.countryCode.trim().length > 0
        ? dto.countryCode.trim().toUpperCase()
        : 'BF',
    activities,
  };
}

export function mapRawOverviewToDomain(
  dto: RawApiOverviewResponseDto | null | undefined
): WorkspaceOverviewDomain {
  const personalSpace = mapRawPersonalSpaceToDomain(dto?.personalSpace ?? null);
  const businessSpaces = Array.isArray(dto?.businessSpaces)
    ? dto.businessSpaces.map(mapRawBusinessSpaceToDomain)
    : [];
  const accounts = mapRawAccountsToDomain(dto?.accounts ?? []);

  const personalAccounts = accounts.filter((a) => a.spaceType === 'PERSONAL');
  const businessAccounts = accounts.filter((a) => a.spaceType === 'BUSINESS');

  return {
    personalSpace,
    businessSpaces,
    accounts,
    currencyTotalsBySpace: {
      personal: sumAccountBalancesByCurrency(personalAccounts),
      business: sumAccountBalancesByCurrency(businessAccounts),
    },
  };
}

export function getSpaceSummaryMeta(
  space: PersonalSpace | BusinessSpace,
  kind: 'PERSONAL' | 'BUSINESS'
): SpaceSummaryViewModel {
  if (kind === 'PERSONAL') {
    const ps = space as PersonalSpace;
    return {
      id: ps.id,
      kind: 'PERSONAL',
      displayName: ps.label,
      currency: ps.primaryCurrency,
      badgeLabel: 'Espace personnel',
    };
  }
  const bs = space as BusinessSpace;
  return {
    id: bs.id,
    kind: 'BUSINESS',
    displayName: bs.name,
    currency: bs.primaryCurrency,
    badgeLabel: bs.legalForm || 'Espace professionnel',
  };
}
