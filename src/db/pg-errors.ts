export type PostgresErrorCategory =
  | 'USER_INPUT'
  | 'CONFLICT'
  | 'AUTHORIZATION'
  | 'INTERNAL_ANOMALY';

export type SupportedHttpStatus = 400 | 401 | 403 | 404 | 409 | 500;

export interface PgErrorDetails {
  code: string;
  constraint: string | null;
  table: string | null;
  column: string | null;
  schema: string | null;
  detail: string | null;
  message: string | null;
}

export interface MappedPostgresError {
  statusCode: SupportedHttpStatus;
  category: PostgresErrorCategory;
  clientMessage: string;
  sqlState: string | null;
  constraintName: string | null;
  tableName: string | null;
  columnName: string | null;
}

export interface MapPostgresErrorOptions {
  fallbackMessage?: string;
}

const DEFAULT_FALLBACK_MESSAGE = 'Erreur interne du serveur.';

const USER_INPUT_NOT_NULL_COLUMNS = new Set([
  'name',
  'label',
  'amount',
  'currency',
  'category',
  'sector',
  'code',
  'account_kind',
  'provider_name',
  'direction',
  'channel',
  'email',
  'occurred_at',
]);

const INTERNAL_NULL_VALUE_PATTERN =
  /\b(nkawari\.auth_user_id|auth_user_id|scope_id|source_scope_id|user_id|space_type|source_space_type|personal_space_id|business_space_id|source_personal_space_id|source_business_space_id|transfer_group_id|transfer_id|reference_code|document_counters|set_config|into strict)\b/i;

const USER_INPUT_NULL_PARAM_PATTERN =
  /\b(?:p_)?(name|label|amount|currency|category|sector|code|account_kind|provider_name|direction|channel|email|occurred_at)\b/i;

const INTERNAL_INVARIANT_CHECK_CONSTRAINTS = new Set([
  'chk_financial_accounts_space_scope',
  'chk_transactions_space_scope',
  'chk_transfers_source_space',
  'chk_document_counters_space',
  'chk_document_counters_domain',
]);

const CONFLICT_CHECK_CONSTRAINTS = new Set([
  'chk_document_counters_last_value',
]);

const USER_INPUT_CHECK_CONSTRAINTS = new Set([
  'chk_activities_code_normalized_format',
  'chk_transactions_reference_strict',
  'chk_transactions_reference_format_nullable',
  'chk_transfers_reference_strict',
  'chk_transfers_distinct_accounts',
  'chk_transfers_amount_positive',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readOptionalString(
  obj: Record<string, unknown>,
  key: string
): string | null {
  const val = obj[key];
  return typeof val === 'string' && val.length > 0 ? val : null;
}

function isSupportedHttpStatus(code: unknown): code is SupportedHttpStatus {
  return (
    code === 400 ||
    code === 401 ||
    code === 403 ||
    code === 404 ||
    code === 409 ||
    code === 500
  );
}

const MAX_CAUSE_DEPTH = 12;

/**
 * Extrait les métadonnées PostgreSQL depuis une erreur `pg` directe
 * ou encapsulée via `error.cause` sur plusieurs niveaux (comportement Drizzle / services).
 */
export function extractPostgresErrorDetails(
  error: unknown
): PgErrorDetails | null {
  let current: unknown = error;
  const visited = new Set<object>();

  for (
    let depth = 0;
    depth < MAX_CAUSE_DEPTH && isRecord(current) && !visited.has(current);
    depth += 1
  ) {
    visited.add(current);
    const code = readOptionalString(current, 'code');
    if (code && /^[0-9A-Z]{5}$/.test(code)) {
      return {
        code,
        constraint: readOptionalString(current, 'constraint'),
        table: readOptionalString(current, 'table'),
        column: readOptionalString(current, 'column'),
        schema: readOptionalString(current, 'schema'),
        detail: readOptionalString(current, 'detail'),
        message: readOptionalString(current, 'message'),
      };
    }
    current = current.cause;
  }

  return null;
}

function mapUniqueViolation(details: PgErrorDetails): MappedPostgresError {
  const constraint = details.constraint;
  let clientMessage = 'Conflit : cette ressource ou référence existe déjà.';

  if (constraint === 'uq_transactions_reversal_of_id') {
    clientMessage = 'Cette écriture a déjà fait l’objet d’une compensation.';
  } else if (constraint === 'uq_activities_business_space_code_norm') {
    clientMessage =
      'Ce code d’activité existe déjà dans cet espace professionnel.';
  } else if (
    constraint === 'personal_spaces_user_id_unique' ||
    constraint === 'personal_spaces_user_id_key'
  ) {
    clientMessage =
      'Un utilisateur ne peut posséder qu’un seul espace personnel.';
  } else if (
    constraint === 'uq_transactions_scope_reference_code' ||
    constraint === 'uq_transfers_scope_reference_code' ||
    constraint === 'uq_transfers_transfer_group_id' ||
    constraint === 'uq_transactions_transfer_group_direction' ||
    constraint === 'uq_document_counters_scope'
  ) {
    clientMessage =
      'Conflit de référence ou d’unicité détecté lors de l’enregistrement.';
  }

  return {
    statusCode: 409,
    category: 'CONFLICT',
    clientMessage,
    sqlState: details.code,
    constraintName: constraint,
    tableName: details.table,
    columnName: details.column,
  };
}

function mapCheckViolation(details: PgErrorDetails): MappedPostgresError {
  const constraint = details.constraint;

  if (constraint && INTERNAL_INVARIANT_CHECK_CONSTRAINTS.has(constraint)) {
    return {
      statusCode: 500,
      category: 'INTERNAL_ANOMALY',
      clientMessage:
        'Anomalie interne de cohérence financière détectée.',
      sqlState: details.code,
      constraintName: constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  if (constraint && CONFLICT_CHECK_CONSTRAINTS.has(constraint)) {
    return {
      statusCode: 409,
      category: 'CONFLICT',
      clientMessage:
        'La capacité maximale annuelle de numérotation a été atteinte pour cet espace.',
      sqlState: details.code,
      constraintName: constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  let clientMessage =
    'Les données transmises ne respectent pas les règles de validation attendues.';

  if (constraint === 'chk_activities_code_normalized_format') {
    clientMessage =
      'Le code d’activité doit contenir 2 à 16 caractères alphanumériques majuscules valides.';
  } else if (constraint === 'chk_transfers_distinct_accounts') {
    clientMessage =
      'Le compte source et le compte destination doivent être distincts.';
  } else if (constraint === 'chk_transfers_amount_positive') {
    clientMessage = 'Le montant du transfert doit être strictement positif.';
  } else if (
    constraint &&
    USER_INPUT_CHECK_CONSTRAINTS.has(constraint)
  ) {
    clientMessage =
      'Le format de référence ou la date d’opération est invalide.';
  }

  return {
    statusCode: 400,
    category: 'USER_INPUT',
    clientMessage,
    sqlState: details.code,
    constraintName: constraint,
    tableName: details.table,
    columnName: details.column,
  };
}

function mapNotNullViolation(details: PgErrorDetails): MappedPostgresError {
  if (details.column && USER_INPUT_NOT_NULL_COLUMNS.has(details.column)) {
    return {
      statusCode: 400,
      category: 'USER_INPUT',
      clientMessage: 'Un champ obligatoire est manquant.',
      sqlState: details.code,
      constraintName: details.constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  return {
    statusCode: 500,
    category: 'INTERNAL_ANOMALY',
    clientMessage:
      'Anomalie interne : une donnée structurelle requise est absente.',
    sqlState: details.code,
    constraintName: details.constraint,
    tableName: details.table,
    columnName: details.column,
  };
}

function mapNullValueNotAllowed(details: PgErrorDetails): MappedPostgresError {
  if (details.column) {
    if (USER_INPUT_NOT_NULL_COLUMNS.has(details.column)) {
      return {
        statusCode: 400,
        category: 'USER_INPUT',
        clientMessage:
          'Un paramètre ou champ obligatoire est manquant ou invalide.',
        sqlState: details.code,
        constraintName: details.constraint,
        tableName: details.table,
        columnName: details.column,
      };
    }

    return {
      statusCode: 500,
      category: 'INTERNAL_ANOMALY',
      clientMessage: 'Anomalie interne : valeur nulle non autorisée.',
      sqlState: details.code,
      constraintName: details.constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  const combinedContext = `${details.message ?? ''} ${details.detail ?? ''}`;
  if (
    !INTERNAL_NULL_VALUE_PATTERN.test(combinedContext) &&
    USER_INPUT_NULL_PARAM_PATTERN.test(combinedContext)
  ) {
    return {
      statusCode: 400,
      category: 'USER_INPUT',
      clientMessage:
        'Un paramètre ou champ obligatoire est manquant ou invalide.',
      sqlState: details.code,
      constraintName: details.constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  return {
    statusCode: 500,
    category: 'INTERNAL_ANOMALY',
    clientMessage: 'Anomalie interne : valeur nulle non autorisée.',
    sqlState: details.code,
    constraintName: details.constraint,
    tableName: details.table,
    columnName: details.column,
  };
}

function mapForeignKeyViolation(details: PgErrorDetails): MappedPostgresError {
  const constraint = details.constraint;

  if (constraint && constraint.includes('restrict')) {
    return {
      statusCode: 409,
      category: 'CONFLICT',
      clientMessage:
        'Opération impossible : la ressource est protégée par des écritures liées.',
      sqlState: details.code,
      constraintName: constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  if (
    constraint?.includes('user_id') ||
    constraint === 'fk_transfers_user' ||
    constraint === 'fk_dc_user'
  ) {
    return {
      statusCode: 500,
      category: 'INTERNAL_ANOMALY',
      clientMessage: 'Anomalie interne sur le rattachement utilisateur.',
      sqlState: details.code,
      constraintName: constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  return {
    statusCode: 400,
    category: 'USER_INPUT',
    clientMessage:
      'La ressource associée référencée est introuvable ou invalide.',
    sqlState: details.code,
    constraintName: constraint,
    tableName: details.table,
    columnName: details.column,
  };
}

function mapRaiseException(details: PgErrorDetails): MappedPostgresError {
  const rawMsg = (details.message ?? '').toLowerCase();

  if (
    rawMsg.includes('autoris') ||
    rawMsg.includes('nkawari.auth_user_id') ||
    rawMsg.includes('privilège')
  ) {
    return {
      statusCode: 403,
      category: 'AUTHORIZATION',
      clientMessage: 'Accès ou opération non autorisée.',
      sqlState: details.code,
      constraintName: details.constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  if (
    rawMsg.includes('solde') &&
    rawMsg.includes('insuffisant')
  ) {
    return {
      statusCode: 409,
      category: 'CONFLICT',
      clientMessage:
        'Solde disponible insuffisant pour exécuter cette opération.',
      sqlState: details.code,
      constraintName: details.constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  if (rawMsg.includes('archivé')) {
    return {
      statusCode: 409,
      category: 'CONFLICT',
      clientMessage:
        'Un compte archivé ne peut pas participer à cette opération.',
      sqlState: details.code,
      constraintName: details.constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  if (
    rawMsg.includes('année utc') ||
    rawMsg.includes('devise') ||
    rawMsg.includes('distinct') ||
    rawMsg.includes('montant') ||
    rawMsg.includes('libellé') ||
    rawMsg.includes('hors plage')
  ) {
    return {
      statusCode: 400,
      category: 'USER_INPUT',
      clientMessage:
        'Les paramètres fournis ne respectent pas les règles métier requises.',
      sqlState: details.code,
      constraintName: details.constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  if (rawMsg.includes('capacité maximale')) {
    return {
      statusCode: 409,
      category: 'CONFLICT',
      clientMessage:
        'Capacité maximale de numérotation atteinte pour cet espace.',
      sqlState: details.code,
      constraintName: details.constraint,
      tableName: details.table,
      columnName: details.column,
    };
  }

  return {
    statusCode: 409,
    category: 'CONFLICT',
    clientMessage:
      'L’opération a été refusée par les règles d’intégrité comptable.',
    sqlState: details.code,
    constraintName: details.constraint,
    tableName: details.table,
    columnName: details.column,
  };
}

function classifyAppStatusCategory(
  statusCode: SupportedHttpStatus
): PostgresErrorCategory {
  if (statusCode === 401 || statusCode === 403) return 'AUTHORIZATION';
  if (statusCode === 409) return 'CONFLICT';
  if (statusCode === 400 || statusCode === 404) return 'USER_INPUT';
  return 'INTERNAL_ANOMALY';
}

/**
 * Convertit une erreur PostgreSQL (ou une erreur HTTP applicative existante)
 * en réponse HTTP catégorisée sans jamais exposer de détails SQL sensibles au client.
 */
export function mapPostgresError(
  error: unknown,
  options?: MapPostgresErrorOptions
): MappedPostgresError {
  if (
    isRecord(error) &&
    isSupportedHttpStatus(error.statusCode) &&
    typeof error.message === 'string' &&
    error.message.trim().length > 0
  ) {
    return {
      statusCode: error.statusCode,
      category: classifyAppStatusCategory(error.statusCode),
      clientMessage: error.message,
      sqlState: null,
      constraintName: null,
      tableName: null,
      columnName: null,
    };
  }

  const pgDetails = extractPostgresErrorDetails(error);
  if (pgDetails) {
    switch (pgDetails.code) {
      case '23505':
        return mapUniqueViolation(pgDetails);
      case '23514':
        return mapCheckViolation(pgDetails);
      case '23502':
        return mapNotNullViolation(pgDetails);
      case '23503':
        return mapForeignKeyViolation(pgDetails);
      case '22003':
        return {
          statusCode: 400,
          category: 'USER_INPUT',
          clientMessage: 'Valeur numérique hors limites autorisées.',
          sqlState: pgDetails.code,
          constraintName: pgDetails.constraint,
          tableName: pgDetails.table,
          columnName: pgDetails.column,
        };
      case '22004':
        return mapNullValueNotAllowed(pgDetails);
      case '22007':
        return {
          statusCode: 400,
          category: 'USER_INPUT',
          clientMessage: 'Format de date ou d’heure invalide.',
          sqlState: pgDetails.code,
          constraintName: pgDetails.constraint,
          tableName: pgDetails.table,
          columnName: pgDetails.column,
        };
      case '40001':
      case '40P01':
        return {
          statusCode: 409,
          category: 'CONFLICT',
          clientMessage:
            'Conflit d’accès simultané détecté. Veuillez réessayer l’opération.',
          sqlState: pgDetails.code,
          constraintName: pgDetails.constraint,
          tableName: pgDetails.table,
          columnName: pgDetails.column,
        };
      case '42501':
        return {
          statusCode: 403,
          category: 'AUTHORIZATION',
          clientMessage:
            'Opération refusée par la politique de sécurité base de données.',
          sqlState: pgDetails.code,
          constraintName: pgDetails.constraint,
          tableName: pgDetails.table,
          columnName: pgDetails.column,
        };
      case '23001':
        return {
          statusCode: 409,
          category: 'CONFLICT',
          clientMessage:
            'Suppression impossible : cette ressource est protégée par des enregistrements comptables liés.',
          sqlState: pgDetails.code,
          constraintName: pgDetails.constraint,
          tableName: pgDetails.table,
          columnName: pgDetails.column,
        };
      case 'P0001':
        return mapRaiseException(pgDetails);
      default:
        return {
          statusCode: 500,
          category: 'INTERNAL_ANOMALY',
          clientMessage: options?.fallbackMessage ?? DEFAULT_FALLBACK_MESSAGE,
          sqlState: pgDetails.code,
          constraintName: pgDetails.constraint,
          tableName: pgDetails.table,
          columnName: pgDetails.column,
        };
    }
  }

  return {
    statusCode: 500,
    category: 'INTERNAL_ANOMALY',
    clientMessage: options?.fallbackMessage ?? DEFAULT_FALLBACK_MESSAGE,
    sqlState: null,
    constraintName: null,
    tableName: null,
    columnName: null,
  };
}

/**
 * Journalise côté serveur le SQLSTATE et le nom de contrainte sans les exposer au client.
 */
export function logPostgresError(
  context: string,
  mapped: MappedPostgresError,
  rawError: unknown
): void {
  console.error(`Erreur PostgreSQL [${context}]`, {
    statusCode: mapped.statusCode,
    category: mapped.category,
    sqlState: mapped.sqlState,
    constraintName: mapped.constraintName,
    tableName: mapped.tableName,
    columnName: mapped.columnName,
    error: rawError,
  });
}

export function toClientErrorPayload(mapped: MappedPostgresError): {
  error: string;
} {
  return { error: mapped.clientMessage };
}
