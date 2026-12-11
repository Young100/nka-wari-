import React, { useEffect, useRef, useState } from 'react';
import { Send, Trash2 } from 'lucide-react';
import { useAsyncAction } from '../hooks/useAsyncAction.ts';
import { fetchJsonApi } from '../utils/errors.ts';
import { createTechnicalId } from '../utils/ids.ts';

interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  modelUsed?: string;
}

interface AssistantPanelProps {
  contextSummary: string;
}

const MODEL_OPTIONS = [
  { id: 'gemini-4-hydrogen', label: 'Polyvalent (gemini-4-hydrogen)' },
  { id: 'gemini-4-carbon', label: 'Raisonnement approfondi (gemini-4-carbon)' },
  { id: 'gemini-4-neon', label: 'Analyse complexe (gemini-4-neon)' },
  { id: 'gemini-3.1-flash-lite', label: 'Réponse rapide (gemini-3.1-flash-lite)' },
];

const ROLE_OPTIONS = [
  { id: 'conseiller', label: 'Conseiller financier Nka Wari' },
  { id: 'controleur', label: 'Contrôleur de gestion PME' },
  { id: 'pedagogue', label: 'Pédagogue budget & épargne' },
];

const STARTER_PROMPTS = [
  'Comment bien séparer la trésorerie de deux activités dans un même espace pro ?',
  'Pourquoi une facture impayée ou un devis accepté ne compte pas comme encaissement ?',
  'Explique le principe des écritures compensatoires sur un journal immuable.',
];

export const AssistantPanel: React.FC<AssistantPanelProps> = ({ contextSummary }) => {
  const [messages, setMessages] = useState<ChatMessage[]>(() => [
    {
      id: createTechnicalId('msg-w'),
      role: 'model',
      text: 'Bonjour, je suis l’assistant financier Nka Wari. Posez-moi vos questions sur l’organisation de vos espaces personnel et professionnel, le suivi de trésorerie en XOF (FCFA) ou nos principes comptables.',
      modelUsed: 'gemini-4-hydrogen',
    },
  ]);
  const [input, setInput] = useState('');
  const [selectedModel, setSelectedModel] = useState('gemini-4-hydrogen');
  const [selectedRole, setSelectedRole] = useState('conseiller');
  const {
    loading: sending,
    error,
    clearError,
    run,
  } = useAsyncAction({
    fallbackError: 'Erreur lors de la réponse de l’assistant.',
  });
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const sendMessage = async (textToSend?: string) => {
    const clean = (textToSend ?? input).trim();
    if (!clean || sending) return;

    const historySnapshot = messages.map((m) => ({ role: m.role, text: m.text }));
    const userMsg: ChatMessage = {
      id: createTechnicalId('msg-u'),
      role: 'user',
      text: clean,
    };

    const result = await run(async () => {
      setMessages((prev) => [...prev, userMsg]);
      if (!textToSend) setInput('');
      const data = await fetchJsonApi<{ reply: string; model?: string }>(
        '/api/ai/chat',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: clean,
            model: selectedModel,
            roleKey: selectedRole,
            contextSummary,
            history: historySnapshot,
          }),
        },
        'Erreur lors de la réponse de l’assistant.'
      );
      return data;
    });

    if (result.ok) {
      setMessages((prev) => [
        ...prev,
        {
          id: createTechnicalId('msg-m'),
          role: 'model',
          text: result.data.reply,
          modelUsed: result.data.model,
        },
      ]);
    }
  };

  const handleClear = () => {
    if (sending) return;
    clearError();
    setMessages([
      {
        id: createTechnicalId('msg-w'),
        role: 'model',
        text: 'Conversation réinitialisée. Comment puis-je vous aider sur votre gestion Nka Wari ?',
        modelUsed: selectedModel,
      },
    ]);
  };

  return (
    <div className="space-y-5 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">
            Assistant conversationnel multi-tours · Contexte actif synchronisé
          </p>
          <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC] mt-1">
            Assistant financier Nka Wari
          </h1>
        </div>
        <button
          type="button"
          onClick={handleClear}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] px-3 py-2 text-xs font-medium text-[#667085] dark:text-[#AAB6C5] hover:text-[#172A3A] dark:hover:text-white self-start sm:self-auto"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Réinitialiser
        </button>
      </div>

      {/* Sélecteurs de rôle et de modèle */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-4">
        <div>
          <label className="block text-[11px] font-medium text-[#667085] dark:text-[#AAB6C5] mb-1.5">
            Rôle de l’assistant (instruction système)
          </label>
          <select
            value={selectedRole}
            onChange={(e) => setSelectedRole(e.target.value)}
            className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] px-3 py-2 text-xs text-[#172A3A] dark:text-[#F8FAFC]"
          >
            {ROLE_OPTIONS.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-medium text-[#667085] dark:text-[#AAB6C5] mb-1.5">
            Mode d’analyse (modèle Gemini)
          </label>
          <select
            value={selectedModel}
            onChange={(e) => setSelectedModel(e.target.value)}
            className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] px-3 py-2 text-xs text-[#172A3A] dark:text-[#F8FAFC]"
          >
            {MODEL_OPTIONS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Fil de discussion scrollable */}
      <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] flex flex-col h-[460px] overflow-hidden">
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[82%] rounded-xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                  msg.role === 'user'
                    ? 'bg-[#172A3A] text-white dark:bg-[#208AAE]'
                    : 'bg-[#F8FAFC] dark:bg-[#101C2B] text-[#172A3A] dark:text-[#F8FAFC] border border-[#E4E7EC] dark:border-[#29384A]'
                }`}
              >
                <p>{msg.text}</p>
                {msg.modelUsed && (
                  <p className="mt-2 text-[10px] text-[#667085] dark:text-[#AAB6C5]">
                    {msg.modelUsed}
                  </p>
                )}
              </div>
            </div>
          ))}

          {sending && (
            <div className="flex justify-start">
              <div className="rounded-xl px-4 py-3 text-xs text-[#667085] dark:text-[#AAB6C5] bg-[#F8FAFC] dark:bg-[#101C2B] border border-[#E4E7EC] dark:border-[#29384A]">
                Analyse en cours...
              </div>
            </div>
          )}
          <div ref={threadEndRef} />
        </div>

        {error && (
          <div className="mx-5 mb-3 rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/10 px-3.5 py-2 text-xs text-[#B9314F] dark:text-[#F07891]">
            {error}
          </div>
        )}

        {/* Suggestions rapides */}
        <div className="px-5 py-2.5 border-t border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B]/60 flex items-center gap-2 overflow-x-auto">
          {STARTER_PROMPTS.map((p) => (
            <button
              key={p}
              type="button"
              disabled={sending}
              onClick={() => void sendMessage(p)}
              className="text-[11px] text-[#176C89] dark:text-[#48A9C9] hover:underline whitespace-nowrap shrink-0 px-2 py-1 rounded border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] disabled:opacity-50"
            >
              {p}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendMessage();
          }}
          className="p-4 border-t border-[#E4E7EC] dark:border-[#29384A] flex items-center gap-3"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Posez une question financière ou comptable à l’assistant Nka Wari..."
            className="flex-1 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] px-3.5 py-2.5 text-sm text-[#172A3A] dark:text-[#F8FAFC] focus:outline-none focus:ring-2 focus:ring-[#208AAE]/40"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="inline-flex items-center gap-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] hover:opacity-95 px-4 py-2.5 text-xs font-semibold text-white transition-opacity disabled:opacity-50 whitespace-nowrap"
          >
            <Send className="w-3.5 h-3.5" />
            Envoyer
          </button>
        </form>
      </div>
    </div>
  );
};
