import { doc, runTransaction, serverTimestamp, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import type {
  AppNotification,
  BudgetItem,
  BusinessPayment,
  ClientProspect,
  ExpenseItem,
  InvoiceItem,
  PipelineStatus,
  QuoteItem,
  ReminderLogEntry,
  SavingsContribution,
  SavingsGoal,
  SupplierProfile,
} from '../../shared/types.ts';
import { AppError } from '../../utils/errors.ts';
import { createTechnicalId } from '../../utils/ids.ts';
import { handleFirestoreError, OperationType } from './firestore-errors.ts';
import {
  BLUEPRINT_LIMITS,
  clampOptionalText,
  clampText,
  formatCounterReference,
  listUserSubcollection,
  readCounterInTransaction,
  requireFirestoreDb,
  roundMoney,
  sanitizeId,
  userPath,
  writeCounterSequenceInTransaction,
} from './firestore-helpers.ts';

export interface FirestoreOperationalSnapshot {
  budgets: BudgetItem[];
  savingsGoals: SavingsGoal[];
  clients: ClientProspect[];
  quotes: QuoteItem[];
  invoices: InvoiceItem[];
  payments: BusinessPayment[];
  expenses: ExpenseItem[];
  suppliers: SupplierProfile[];
  reminderLogs: ReminderLogEntry[];
  notifications: AppNotification[];
}

export class FirestoreOperationsRepository {
  private readonly uid: string;

  constructor(params: { uid: string }) {
    this.uid = sanitizeId(params.uid, 'uid');
  }

  async loadOperationalSnapshot(): Promise<FirestoreOperationalSnapshot> {
    const [
      budgets,
      rawGoals,
      rawContribs,
      clients,
      quotes,
      invoices,
      payments,
      expenses,
      suppliers,
      reminderLogs,
      notifications,
    ] = await Promise.all([
      listUserSubcollection<BudgetItem>(this.uid, 'budgets'),
      listUserSubcollection<SavingsGoal>(this.uid, 'savingsGoals'),
      listUserSubcollection<SavingsContribution>(this.uid, 'savingsContributions'),
      listUserSubcollection<ClientProspect>(this.uid, 'clients'),
      listUserSubcollection<QuoteItem>(this.uid, 'quotes'),
      listUserSubcollection<InvoiceItem>(this.uid, 'invoices'),
      listUserSubcollection<BusinessPayment>(this.uid, 'payments'),
      listUserSubcollection<ExpenseItem>(this.uid, 'expenses'),
      listUserSubcollection<SupplierProfile>(this.uid, 'suppliers'),
      listUserSubcollection<ReminderLogEntry>(this.uid, 'reminderLogs'),
      listUserSubcollection<AppNotification>(this.uid, 'notifications'),
    ]);

    const contribsByGoal = new Map<string, SavingsContribution[]>();
    for (const c of rawContribs) {
      const list = contribsByGoal.get(c.goalId) ?? [];
      list.push(c);
      contribsByGoal.set(c.goalId, list);
    }

    const savingsGoals: SavingsGoal[] = rawGoals.map((g) => ({
      ...g,
      contributions: (contribsByGoal.get(g.id) ?? []).sort((a, b) =>
        b.date.localeCompare(a.date)
      ),
    }));

    return {
      budgets,
      savingsGoals,
      clients,
      quotes,
      invoices,
      payments,
      expenses,
      suppliers,
      reminderLogs,
      notifications,
    };
  }

  async addBudget(budget: Omit<BudgetItem, 'id' | 'spent'>): Promise<BudgetItem> {
    const firestore = requireFirestoreDb();
    const id = createTechnicalId('bud');
    const path = userPath(this.uid, 'budgets', id);
    const created: BudgetItem = {
      ...budget,
      id,
      name: clampOptionalText(budget.name ?? null, BLUEPRINT_LIMITS.LABEL_MAX) ?? undefined,
      category: clampText(budget.category, BLUEPRINT_LIMITS.CATEGORY_MAX),
      allocated: roundMoney(Math.max(0, budget.allocated)),
      spent: 0,
      period: clampText(budget.period, 60),
    };

    try {
      await setDoc(doc(firestore, 'users', this.uid, 'budgets', id), {
        id,
        userId: this.uid,
        name: created.name ?? null,
        category: created.category,
        allocated: created.allocated,
        spent: created.spent,
        currency: created.currency,
        period: created.period,
        periodKind: created.periodKind ?? null,
        spaceScope: created.spaceScope ?? 'PERSONAL',
        rollover: Boolean(created.rollover),
        alertThreshold: created.alertThreshold,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return created;
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  async addSavingsGoal(
    goal: Omit<SavingsGoal, 'id' | 'currentAmount' | 'contributions'>,
    initialCurrentAmount: number
  ): Promise<SavingsGoal> {
    const firestore = requireFirestoreDb();
    const id = createTechnicalId('sav');
    const path = userPath(this.uid, 'savingsGoals', id);
    const created: SavingsGoal = {
      ...goal,
      id,
      title: clampText(goal.title, BLUEPRINT_LIMITS.LABEL_MAX),
      targetAmount: roundMoney(Math.max(1, goal.targetAmount)),
      currentAmount: roundMoney(Math.max(0, initialCurrentAmount)),
      contributions: [],
    };

    try {
      await setDoc(doc(firestore, 'users', this.uid, 'savingsGoals', id), {
        id,
        userId: this.uid,
        title: created.title,
        mode: created.mode,
        linkedAccountId: created.linkedAccountId
          ? sanitizeId(created.linkedAccountId, 'linkedAccountId')
          : null,
        linkedAccountName: clampOptionalText(
          created.linkedAccountName ?? null,
          BLUEPRINT_LIMITS.LABEL_MAX
        ),
        targetAmount: created.targetAmount,
        currentAmount: created.currentAmount,
        currency: created.currency,
        targetDate: clampText(created.targetDate, 40),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return created;
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  async addSavingsContribution(
    goalId: string,
    amount: number,
    note: string
  ): Promise<SavingsContribution> {
    const firestore = requireFirestoreDb();
    const safeGoalId = sanitizeId(goalId, 'goalId');
    const contribId = createTechnicalId('contrib');
    const cleanAmount = roundMoney(amount);
    if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
      throw new AppError('Le montant du versement doit être positif.', {
        code: 'VALIDATION',
      });
    }
    const today = new Date().toISOString().slice(0, 10);
    const cleanNote = clampText(note || 'Versement d’épargne', 240);
    const path = userPath(this.uid, 'savingsContributions', contribId);

    try {
      return await runTransaction(firestore, async (tx) => {
        const goalRef = doc(firestore, 'users', this.uid, 'savingsGoals', safeGoalId);
        const goalSnap = await tx.get(goalRef);
        if (!goalSnap.exists()) {
          throw new AppError('Objectif d’épargne introuvable.', { code: 'NOT_FOUND' });
        }
        const goal = goalSnap.data();
        const nextAmount = roundMoney(Number(goal.currentAmount ?? 0) + cleanAmount);

        tx.set(
          doc(firestore, 'users', this.uid, 'savingsContributions', contribId),
          {
            id: contribId,
            userId: this.uid,
            goalId: safeGoalId,
            amount: cleanAmount,
            currency: goal.currency,
            date: today,
            note: cleanNote,
            createdAt: serverTimestamp(),
          }
        );

        tx.update(goalRef, {
          currentAmount: nextAmount,
          updatedAt: serverTimestamp(),
        });

        return {
          id: contribId,
          goalId: safeGoalId,
          amount: cleanAmount,
          currency: goal.currency,
          date: today,
          note: cleanNote,
        };
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  async switchSavingsMode(
    goalId: string,
    nextMode: 'VIRTUAL_ENVELOPE' | 'LINKED_ACCOUNT',
    linkedAccountId?: string,
    linkedAccountName?: string
  ): Promise<void> {
    const firestore = requireFirestoreDb();
    const safeGoalId = sanitizeId(goalId, 'goalId');
    const path = userPath(this.uid, 'savingsGoals', safeGoalId);
    try {
      await updateDoc(doc(firestore, 'users', this.uid, 'savingsGoals', safeGoalId), {
        mode: nextMode,
        linkedAccountId:
          nextMode === 'LINKED_ACCOUNT' && linkedAccountId
            ? sanitizeId(linkedAccountId, 'linkedAccountId')
            : null,
        linkedAccountName:
          nextMode === 'LINKED_ACCOUNT'
            ? clampOptionalText(linkedAccountName ?? null, BLUEPRINT_LIMITS.LABEL_MAX)
            : null,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  }

  async addContact(contact: Omit<ClientProspect, 'id'>): Promise<ClientProspect> {
    const firestore = requireFirestoreDb();
    const id = createTechnicalId('cl');
    const businessSpaceId = sanitizeId(contact.businessSpaceId, 'businessSpaceId');
    const activityId = sanitizeId(contact.activityId, 'activityId');
    const path = userPath(this.uid, 'clients', id);

    const created: ClientProspect = {
      ...contact,
      id,
      businessSpaceId,
      activityId,
      name: clampText(contact.name, BLUEPRINT_LIMITS.LABEL_MAX),
      companyName:
        clampOptionalText(contact.companyName ?? null, BLUEPRINT_LIMITS.LABEL_MAX) ??
        undefined,
      city: clampText(contact.city || '', 80),
      phone: clampText(contact.phone || '', 40),
      email: clampText(contact.email || '', 320),
      notes:
        clampOptionalText(contact.notes ?? null, BLUEPRINT_LIMITS.NOTES_MAX) ??
        undefined,
      totalBilled: roundMoney(Math.max(0, contact.totalBilled ?? 0)),
    };

    try {
      await setDoc(doc(firestore, 'users', this.uid, 'clients', id), {
        id,
        userId: this.uid,
        businessSpaceId,
        activityId,
        name: created.name,
        contactKind: created.contactKind ?? 'PARTICULIER',
        companyName: created.companyName ?? null,
        type: created.type,
        pipelineStatus: clampText(created.pipelineStatus, 40),
        city: created.city,
        phone: created.phone,
        email: created.email,
        notes: created.notes ?? null,
        totalBilled: created.totalBilled,
        currency: created.currency,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return created;
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  async updateContactPipeline(
    contactId: string,
    stage: PipelineStatus,
    nextType: 'CLIENT' | 'PROSPECT'
  ): Promise<void> {
    const firestore = requireFirestoreDb();
    const safeId = sanitizeId(contactId, 'contactId');
    const path = userPath(this.uid, 'clients', safeId);
    try {
      await updateDoc(doc(firestore, 'users', this.uid, 'clients', safeId), {
        pipelineStatus: clampText(stage, 40),
        type: nextType,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  }

  async addQuote(quote: Omit<QuoteItem, 'id'>): Promise<QuoteItem> {
    const firestore = requireFirestoreDb();
    const id = createTechnicalId('qt');
    const businessSpaceId = sanitizeId(quote.businessSpaceId, 'businessSpaceId');
    const activityId = sanitizeId(quote.activityId, 'activityId');
    const path = userPath(this.uid, 'quotes', id);

    try {
      const reference = await runTransaction(firestore, async (tx) => {
        const counterState = await readCounterInTransaction(
          tx,
          firestore,
          this.uid,
          'BUSINESS',
          businessSpaceId,
          'DEV',
          quote.issuedAt
        );
        const nextSeq = counterState.currentSequence + 1;
        const refCode = formatCounterReference('DEV', counterState.year, nextSeq);

        writeCounterSequenceInTransaction(tx, this.uid, counterState, nextSeq);

        const boundedLines = Array.isArray(quote.lines)
          ? quote.lines.slice(0, BLUEPRINT_LIMITS.QUOTE_LINES_MAX)
          : [];

        tx.set(doc(firestore, 'users', this.uid, 'quotes', id), {
          id,
          userId: this.uid,
          businessSpaceId,
          activityId,
          reference: refCode,
          clientName: clampText(quote.clientName, BLUEPRINT_LIMITS.LABEL_MAX),
          amount: roundMoney(Math.max(0, quote.amount)),
          currency: quote.currency,
          status: quote.status,
          issuedAt: clampText(quote.issuedAt, 40),
          validUntil: clampText(quote.validUntil, 40),
          lines: boundedLines,
          paymentConditions: clampOptionalText(
            quote.paymentConditions ?? null,
            BLUEPRINT_LIMITS.PAYMENT_CONDITIONS_MAX
          ),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return refCode;
      });

      return { ...quote, id, businessSpaceId, activityId, reference };
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  async convertQuoteToInvoice(quote: QuoteItem): Promise<InvoiceItem> {
    const firestore = requireFirestoreDb();
    const quoteId = sanitizeId(quote.id, 'quoteId');
    const businessSpaceId = sanitizeId(quote.businessSpaceId, 'businessSpaceId');
    const activityId = sanitizeId(quote.activityId, 'activityId');
    const invoiceId = createTechnicalId('inv');
    const today = new Date().toISOString().slice(0, 10);
    const due = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    const path = userPath(this.uid, 'invoices', invoiceId);

    try {
      return await runTransaction(firestore, async (tx) => {
        const quoteRef = doc(firestore, 'users', this.uid, 'quotes', quoteId);
        const quoteSnap = await tx.get(quoteRef);
        if (!quoteSnap.exists()) {
          throw new AppError('Devis introuvable.', { code: 'NOT_FOUND' });
        }
        if (quoteSnap.data().status === 'Converti') {
          throw new AppError('Ce devis a déjà été converti en facture.', {
            code: 'VALIDATION',
          });
        }

        const counterState = await readCounterInTransaction(
          tx,
          firestore,
          this.uid,
          'BUSINESS',
          businessSpaceId,
          'FAC',
          today
        );
        const nextSeq = counterState.currentSequence + 1;
        const invRefCode = formatCounterReference('FAC', counterState.year, nextSeq);

        writeCounterSequenceInTransaction(tx, this.uid, counterState, nextSeq);

        const newInv: InvoiceItem = {
          id: invoiceId,
          businessSpaceId,
          activityId,
          reference: invRefCode,
          sourceQuoteId: quoteId,
          quoteRef: quote.reference,
          invoiceType: 'Facture standard',
          clientName: clampText(quote.clientName, BLUEPRINT_LIMITS.LABEL_MAX),
          amount: roundMoney(Math.max(0, quote.amount)),
          paidAmount: 0,
          currency: quote.currency,
          status: 'ÉMISE',
          locked: true,
          issuedAt: today,
          dueDate: due,
        };

        tx.set(doc(firestore, 'users', this.uid, 'invoices', invoiceId), {
          id: invoiceId,
          userId: this.uid,
          businessSpaceId,
          activityId,
          reference: invRefCode,
          invoiceType: newInv.invoiceType,
          clientName: newInv.clientName,
          amount: newInv.amount,
          paidAmount: 0,
          currency: newInv.currency,
          status: 'ÉMISE',
          locked: true,
          issuedAt: today,
          dueDate: due,
          sourceQuoteId: quoteId,
          quoteRef: quote.reference ?? null,
          linkedInvoiceId: null,
          linkedInvoiceRef: null,
          creditNoteRef: null,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        tx.update(quoteRef, {
          status: 'Converti',
          updatedAt: serverTimestamp(),
        });

        return newInv;
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  async createCreditNote(invoice: InvoiceItem): Promise<InvoiceItem> {
    const firestore = requireFirestoreDb();
    const invoiceId = sanitizeId(invoice.id, 'invoiceId');
    const businessSpaceId = sanitizeId(invoice.businessSpaceId, 'businessSpaceId');
    const activityId = sanitizeId(invoice.activityId, 'activityId');
    const creditNoteId = createTechnicalId('avo');
    const today = new Date().toISOString().slice(0, 10);
    const path = userPath(this.uid, 'invoices', creditNoteId);

    try {
      return await runTransaction(firestore, async (tx) => {
        const invRef = doc(firestore, 'users', this.uid, 'invoices', invoiceId);
        const invSnap = await tx.get(invRef);
        if (!invSnap.exists()) {
          throw new AppError('Facture introuvable.', { code: 'NOT_FOUND' });
        }
        const live = invSnap.data();
        if (live.status === 'ANNULÉE' || live.status === 'PAYÉE' || live.creditNoteRef) {
          throw new AppError(
            'Impossible d’émettre un avoir sur cette facture (déjà annulée ou soldée).',
            { code: 'VALIDATION' }
          );
        }

        const counterState = await readCounterInTransaction(
          tx,
          firestore,
          this.uid,
          'BUSINESS',
          businessSpaceId,
          'AVO',
          today
        );
        const nextSeq = counterState.currentSequence + 1;
        const creditRef = formatCounterReference('AVO', counterState.year, nextSeq);

        writeCounterSequenceInTransaction(tx, this.uid, counterState, nextSeq);

        const creditNote: InvoiceItem = {
          id: creditNoteId,
          businessSpaceId,
          activityId,
          reference: creditRef,
          invoiceType: 'Avoir',
          clientName: String(live.clientName),
          amount: Number(live.amount),
          paidAmount: Number(live.amount),
          currency: live.currency,
          status: 'PAYÉE',
          locked: true,
          issuedAt: today,
          dueDate: today,
          linkedInvoiceId: invoiceId,
          linkedInvoiceRef: String(live.reference ?? ''),
          creditNoteRef: String(live.reference ?? ''),
        };

        tx.set(doc(firestore, 'users', this.uid, 'invoices', creditNoteId), {
          id: creditNoteId,
          userId: this.uid,
          businessSpaceId,
          activityId,
          reference: creditRef,
          invoiceType: 'Avoir',
          clientName: creditNote.clientName,
          amount: creditNote.amount,
          paidAmount: creditNote.amount,
          currency: creditNote.currency,
          status: 'PAYÉE',
          locked: true,
          issuedAt: today,
          dueDate: today,
          sourceQuoteId: null,
          quoteRef: null,
          linkedInvoiceId: invoiceId,
          linkedInvoiceRef: creditNote.linkedInvoiceRef ?? null,
          creditNoteRef: creditNote.creditNoteRef ?? null,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        tx.update(invRef, {
          status: 'ANNULÉE',
          creditNoteRef: creditRef,
          updatedAt: serverTimestamp(),
        });

        return creditNote;
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  async addBusinessPayment(payment: BusinessPayment): Promise<BusinessPayment> {
    const firestore = requireFirestoreDb();
    const paymentId = sanitizeId(payment.id, 'paymentId');
    const businessSpaceId = sanitizeId(payment.businessSpaceId, 'businessSpaceId');
    const activityId = sanitizeId(payment.activityId, 'activityId');
    const path = userPath(this.uid, 'payments', paymentId);

    try {
      return await runTransaction(firestore, async (tx) => {
        const invRef = payment.invoiceId
          ? doc(
              firestore,
              'users',
              this.uid,
              'invoices',
              sanitizeId(payment.invoiceId, 'invoiceId')
            )
          : null;
        const invSnap = invRef ? await tx.get(invRef) : null;

        const counterState = await readCounterInTransaction(
          tx,
          firestore,
          this.uid,
          'BUSINESS',
          businessSpaceId,
          'PAY',
          payment.paidAt
        );
        const nextSeq = counterState.currentSequence + 1;
        const refCode = formatCounterReference('PAY', counterState.year, nextSeq);

        writeCounterSequenceInTransaction(tx, this.uid, counterState, nextSeq);

        tx.set(doc(firestore, 'users', this.uid, 'payments', paymentId), {
          id: paymentId,
          userId: this.uid,
          businessSpaceId,
          activityId,
          invoiceId: payment.invoiceId ?? null,
          invoiceRef: clampText(payment.invoiceRef, 40),
          referenceCode: refCode,
          method: clampText(payment.method, 80),
          destinationAccount: clampText(payment.destinationAccount, BLUEPRINT_LIMITS.LABEL_MAX),
          amount: roundMoney(payment.amount),
          fees: roundMoney(Math.max(0, payment.fees)),
          currency: payment.currency,
          status: payment.status,
          paidAt: clampText(payment.paidAt, 40),
          createdAt: serverTimestamp(),
        });

        if (
          payment.status === 'Confirmé' &&
          invRef &&
          invSnap?.exists() &&
          invSnap.data().status !== 'ANNULÉE' &&
          invSnap.data().status !== 'PAYÉE'
        ) {
          const invData = invSnap.data();
          const nextPaid = Math.min(
            Number(invData.amount),
            roundMoney(Number(invData.paidAmount ?? 0) + payment.amount)
          );
          tx.update(invRef, {
            paidAmount: nextPaid,
            status: nextPaid >= Number(invData.amount) ? 'PAYÉE' : 'PARTIELLE',
            updatedAt: serverTimestamp(),
          });
        }

        return { ...payment, referenceCode: refCode };
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  async addBusinessExpense(expense: ExpenseItem): Promise<ExpenseItem> {
    const firestore = requireFirestoreDb();
    const id = sanitizeId(expense.id, 'expenseId');
    const businessSpaceId = sanitizeId(expense.businessSpaceId, 'businessSpaceId');
    const activityId = sanitizeId(expense.activityId, 'activityId');
    const path = userPath(this.uid, 'expenses', id);

    try {
      await setDoc(doc(firestore, 'users', this.uid, 'expenses', id), {
        id,
        userId: this.uid,
        businessSpaceId,
        activityId,
        label: clampText(expense.label, BLUEPRINT_LIMITS.TX_LABEL_MAX),
        vendor: clampText(expense.vendor, BLUEPRINT_LIMITS.LABEL_MAX),
        category: clampText(expense.category, BLUEPRINT_LIMITS.CATEGORY_MAX),
        stage: expense.stage,
        amount: roundMoney(expense.amount),
        currency: expense.currency,
        channel: expense.channel,
        date: clampText(expense.date, 40),
        status: expense.status,
        createdAt: serverTimestamp(),
      });
      return expense;
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  async paySupplierPartial(supplierId: string, nextPaidAmount: number): Promise<void> {
    const firestore = requireFirestoreDb();
    const safeId = sanitizeId(supplierId, 'supplierId');
    const path = userPath(this.uid, 'suppliers', safeId);
    try {
      await updateDoc(doc(firestore, 'users', this.uid, 'suppliers', safeId), {
        paidAmount: roundMoney(Math.max(0, nextPaidAmount)),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  }

  async approveReminder(params: {
    existingReminderId?: string;
    invoiceRef: string;
    clientName: string;
    stage: ReminderLogEntry['stage'];
    daysOverdue: number;
    channel?: ReminderLogEntry['channel'];
    loggedAt: string;
  }): Promise<ReminderLogEntry> {
    const firestore = requireFirestoreDb();
    const today = clampText(params.loggedAt, 40);

    if (params.existingReminderId) {
      const safeId = sanitizeId(params.existingReminderId, 'reminderId');
      const path = userPath(this.uid, 'reminderLogs', safeId);
      try {
        await updateDoc(doc(firestore, 'users', this.uid, 'reminderLogs', safeId), {
          status: 'Journalisé (manuel)',
          loggedAt: today,
          updatedAt: serverTimestamp(),
        });
        return {
          id: safeId,
          invoiceRef: params.invoiceRef,
          clientName: params.clientName,
          stage: params.stage,
          daysOverdue: params.daysOverdue,
          channel: params.channel ?? 'Email',
          status: 'Journalisé (manuel)',
          loggedAt: today,
        };
      } catch (err) {
        if (err instanceof AppError) throw err;
        handleFirestoreError(err, OperationType.UPDATE, path);
      }
    }

    const newId = createTechnicalId('rem');
    const path = userPath(this.uid, 'reminderLogs', newId);
    const created: ReminderLogEntry = {
      id: newId,
      invoiceRef: clampText(params.invoiceRef, 40),
      clientName: clampText(params.clientName || 'Client', BLUEPRINT_LIMITS.LABEL_MAX),
      stage: params.stage,
      daysOverdue: params.daysOverdue,
      channel: params.channel ?? 'Email',
      status: 'Journalisé (manuel)',
      loggedAt: today,
    };

    try {
      await setDoc(doc(firestore, 'users', this.uid, 'reminderLogs', newId), {
        id: created.id,
        userId: this.uid,
        invoiceRef: created.invoiceRef,
        clientName: created.clientName,
        stage: created.stage,
        daysOverdue: created.daysOverdue,
        channel: created.channel,
        status: created.status,
        loggedAt: today,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return created;
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  async markNotificationsRead(notificationIds: string[]): Promise<void> {
    if (notificationIds.length === 0) return;
    const firestore = requireFirestoreDb();
    const path = userPath(this.uid, 'notifications');
    try {
      const batch = writeBatch(firestore);
      for (const rawId of notificationIds.slice(0, 50)) {
        const safeId = sanitizeId(rawId, 'notificationId');
        batch.update(doc(firestore, 'users', this.uid, 'notifications', safeId), {
          read: true,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  }
}
