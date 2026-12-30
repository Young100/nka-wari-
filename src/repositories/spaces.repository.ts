import {
  mapRawAccountsToDomain,
  sumAccountBalancesByCurrency,
} from '../mappers/accounts.mapper.ts';
import {
  mapRawActivityToDomain,
  mapRawBusinessSpaceToDomain,
  mapRawOverviewToDomain,
  mapRawPersonalSpaceToDomain,
} from '../mappers/spaces.mapper.ts';
import { DEMO_PERSONAL_SPACE } from '../shared/demoData.ts';
import type { ApiService } from '../services/api.service.ts';
import type {
  Activity,
  BusinessSpace,
  FinancialAccount,
  PersonalSpace,
  WorkspaceOverviewDomain,
} from '../types/domain.ts';
import type {
  CreateActivityInput,
  CreateBusinessSpaceInput,
  CreatePersonalSpaceInput,
  DemoWorkspaceStore,
  RawApiActivityDto,
  RawApiBusinessSpaceDto,
  RawApiOverviewResponseDto,
  RawApiPersonalSpaceDto,
  SpacesRepository,
} from '../types/repositories.ts';
import { AppError } from '../utils/errors.ts';
import { createTechnicalId } from '../utils/ids.ts';
import {
  isValidActivityCode,
  normalizeActivityCode,
} from '../utils/references.ts';

export class DemoSpacesRepository implements SpacesRepository {
  readonly mode = 'DEMO' as const;
  private readonly store: DemoWorkspaceStore;

  constructor(store: DemoWorkspaceStore) {
    this.store = store;
  }

  async getOverview(): Promise<WorkspaceOverviewDomain> {
    const accounts = mapRawAccountsToDomain(this.store.accounts);
    const personalAccounts = accounts.filter((a) => a.spaceType === 'PERSONAL');
    const businessAccounts = accounts.filter((a) => a.spaceType === 'BUSINESS');

    return {
      personalSpace: this.store.personalSpace
        ? { ...this.store.personalSpace }
        : null,
      businessSpaces: this.store.businessSpaces.map((b) => ({
        ...b,
        activities: b.activities.map((a) => ({ ...a })),
      })),
      accounts,
      currencyTotalsBySpace: {
        personal: sumAccountBalancesByCurrency(personalAccounts),
        business: sumAccountBalancesByCurrency(businessAccounts),
      },
    };
  }

  async getPersonalSpace(): Promise<PersonalSpace | null> {
    return this.store.personalSpace ? { ...this.store.personalSpace } : null;
  }

  async getBusinessSpaces(): Promise<BusinessSpace[]> {
    return this.store.businessSpaces.map((b) => ({
      ...b,
      activities: b.activities.map((a) => ({ ...a })),
    }));
  }

  async getActivities(businessSpaceId?: string): Promise<Activity[]> {
    const spaces = businessSpaceId
      ? this.store.businessSpaces.filter((b) => b.id === businessSpaceId)
      : this.store.businessSpaces;

    return spaces.flatMap((b) => b.activities.map((a) => ({ ...a })));
  }

  async createPersonalSpace(input?: CreatePersonalSpaceInput): Promise<PersonalSpace> {
    const created: PersonalSpace = {
      ...DEMO_PERSONAL_SPACE,
      label:
        input?.label && input.label.trim().length > 0
          ? input.label.trim()
          : DEMO_PERSONAL_SPACE.label,
    };
    this.store.personalSpace = created;
    return { ...created };
  }

  async createBusinessSpace(input: CreateBusinessSpaceInput): Promise<BusinessSpace> {
    const bizId = createTechnicalId('biz');
    const actId = createTechnicalId('act');
    const newBiz: BusinessSpace = {
      id: bizId,
      name: `${input.name.trim()} (Démo locale)`,
      legalForm: input.legalForm.trim() || 'Entreprise Individuelle',
      ifuNumber: input.ifuNumber?.trim() || null,
      rccmNumber: input.rccmNumber?.trim() || null,
      primaryCurrency: 'XOF',
      countryCode: 'BF',
      activities: [
        {
          id: actId,
          businessSpaceId: bizId,
          code: 'ACT-01',
          name: input.activityName.trim() || 'Activité principale',
          sector: input.sector.trim() || 'Services & Commerce',
          isActive: true,
        },
      ],
    };

    const newAcc: FinancialAccount = {
      id: createTechnicalId('acc'),
      spaceType: 'BUSINESS',
      businessSpaceId: bizId,
      activityId: actId,
      name: `Caisse ${newBiz.activities[0].name}`,
      accountKind: 'CASH',
      providerName: 'Caisse interne',
      currency: 'XOF',
      computedBalance: 0,
      status: 'ACTIF',
    };

    this.store.businessSpaces = [...this.store.businessSpaces, newBiz];
    this.store.accounts = [...this.store.accounts, newAcc];
    this.store.referenceCounters.seedActivityCodes(bizId, newBiz.activities);
    return {
      ...newBiz,
      activities: newBiz.activities.map((a) => ({ ...a })),
    };
  }

  async createActivity(input: CreateActivityInput): Promise<Activity> {
    const target = this.store.businessSpaces.find(
      (b) => b.id === input.businessSpaceId
    );
    if (!target) {
      throw new AppError('Aucun espace professionnel actif sélectionné.', {
        code: 'VALIDATION',
      });
    }

    const rawCode = typeof input.code === 'string' ? input.code.trim() : '';
    let resolvedCode: string;

    if (rawCode.length > 0) {
      resolvedCode = normalizeActivityCode(rawCode);
      if (!isValidActivityCode(resolvedCode)) {
        throw new AppError(
          'Code activité invalide : utilisez 2 à 16 caractères alphanumériques majuscules et tirets (ex. ACT-01, ACT-SOL).',
          { code: 'VALIDATION' }
        );
      }
      const duplicateInSpace = target.activities.some(
        (a) => normalizeActivityCode(a.code) === resolvedCode
      );
      if (duplicateInSpace) {
        throw new AppError(
          `Le code activité « ${resolvedCode} » existe déjà dans cet espace professionnel.`,
          { code: 'VALIDATION' }
        );
      }
    } else {
      resolvedCode = this.store.referenceCounters.allocateNextActivityCode(
        target.id,
        target.activities
      );
    }

    const newAct: Activity = {
      id: createTechnicalId('act'),
      businessSpaceId: target.id,
      code: resolvedCode,
      name: input.name.trim(),
      sector: input.sector.trim() || 'Activité commerciale',
      isActive: true,
    };

    this.store.businessSpaces = this.store.businessSpaces.map((b) =>
      b.id === target.id
        ? { ...b, activities: [...b.activities, newAct] }
        : b
    );
    this.store.referenceCounters.seedActivityCodes(target.id, [
      ...target.activities,
      newAct,
    ]);
    return { ...newAct };
  }
}

export class AuthenticatedSpacesRepository implements SpacesRepository {
  readonly mode = 'AUTHENTICATED' as const;
  private readonly api: ApiService;

  constructor(api: ApiService) {
    this.api = api;
  }

  async getOverview(): Promise<WorkspaceOverviewDomain> {
    const raw = await this.api.get<RawApiOverviewResponseDto>(
      '/api/spaces/overview',
      'Impossible de charger vos espaces et comptes financiers.'
    );
    return mapRawOverviewToDomain(raw);
  }

  async getPersonalSpace(): Promise<PersonalSpace | null> {
    const overview = await this.getOverview();
    return overview.personalSpace;
  }

  async getBusinessSpaces(): Promise<BusinessSpace[]> {
    const overview = await this.getOverview();
    return overview.businessSpaces;
  }

  async getActivities(businessSpaceId?: string): Promise<Activity[]> {
    const spaces = await this.getBusinessSpaces();
    const filtered = businessSpaceId
      ? spaces.filter((b) => b.id === businessSpaceId)
      : spaces;
    return filtered.flatMap((b) => b.activities);
  }

  async createPersonalSpace(input?: CreatePersonalSpaceInput): Promise<PersonalSpace> {
    const raw = await this.api.post<RawApiPersonalSpaceDto>(
      '/api/spaces/personal',
      { label: input?.label?.trim() || 'Mon Espace Personnel' },
      'Impossible de créer votre espace personnel.'
    );
    const mapped = mapRawPersonalSpaceToDomain(raw);
    if (!mapped) {
      throw new AppError('Réponse invalide lors de la création de l’espace personnel.', {
        code: 'SERVER',
        retryable: true,
      });
    }
    return mapped;
  }

  async createBusinessSpace(input: CreateBusinessSpaceInput): Promise<BusinessSpace> {
    const raw = await this.api.post<RawApiBusinessSpaceDto>(
      '/api/spaces/business',
      { ...input, requestId: input.requestId ?? crypto.randomUUID() },
      'Erreur lors de la création de l’espace professionnel.'
    );
    return mapRawBusinessSpaceToDomain(raw);
  }

  async createActivity(input: CreateActivityInput): Promise<Activity> {
    const raw = await this.api.post<RawApiActivityDto>(
      `/api/spaces/business/${encodeURIComponent(input.businessSpaceId)}/activities`,
      {
        code: input.code,
        name: input.name,
        sector: input.sector,
      },
      'Erreur lors de la création de l’activité.'
    );
    return mapRawActivityToDomain(raw);
  }
}
