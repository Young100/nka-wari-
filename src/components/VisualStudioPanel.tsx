import React, { useState } from 'react';
import { Download, Image as ImageIcon } from 'lucide-react';
import { useAsyncAction } from '../hooks/useAsyncAction.ts';
import { fetchJsonApi } from '../utils/errors.ts';

type ImageSizeOption = '1K' | '2K' | '4K';
type AspectRatioOption = '16:9' | '4:3' | '1:1' | '3:4';

const PRESET_PROMPTS = [
  'Bannière architecturale minimaliste pour une entreprise burkinabè de négoce agroalimentaire, tons bleu pétrole et lin, lumière naturelle chaude, style éditorial sobre.',
  'En-tête professionnel épuré pour devis et factures d’un cabinet de conseil financier à Ouagadougou, géométrie moderne, papier texturé lin et bleu profond.',
  'Photographie documentaire sobre d’un atelier moderne de transformation de karité au Burkina Faso, lumière naturelle douce, esthétique professionnelle.',
];

export const VisualStudioPanel: React.FC = () => {
  const [prompt, setPrompt] = useState(PRESET_PROMPTS[0]);
  const [imageSize, setImageSize] = useState<ImageSizeOption>('1K');
  const [aspectRatio, setAspectRatio] = useState<AspectRatioOption>('16:9');
  const { loading, error, setError, run } = useAsyncAction({
    fallbackError: 'Échec de la génération visuelle.',
  });
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    if (!prompt.trim()) {
      setError('Veuillez décrire le visuel à générer.');
      return;
    }

    const result = await run(() =>
      fetchJsonApi<{ imageUrl: string }>(
        '/api/ai/generate-image',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: prompt.trim(),
            imageSize,
            aspectRatio,
          }),
        },
        'Échec de la génération visuelle.'
      )
    );
    if (result.ok) {
      setGeneratedUrl(result.data.imageUrl);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">
          Génération haute définition · Modèle gemini-3-pro-image-preview
        </p>
        <h1 className="font-display text-2xl font-bold text-[#172A3A] dark:text-[#F8FAFC] mt-1">
          Studio visuel pour vos activités
        </h1>
        <p className="text-xs text-[#667085] dark:text-[#AAB6C5] mt-1">
          Créez des visuels sur mesure pour vos présentations d’entreprise, en-têtes de devis/factures ou supports d’activité en choisissant la résolution (1K, 2K ou 4K).
        </p>
      </div>

      <form
        onSubmit={handleGenerate}
        className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-6 space-y-5"
      >
        <div>
          <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1.5">
            Description du visuel souhaité
          </label>
          <textarea
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Décrivez le visuel professionnel à générer..."
            className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] px-3.5 py-2.5 text-sm text-[#172A3A] dark:text-[#F8FAFC] focus:outline-none focus:ring-2 focus:ring-[#208AAE]/40"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            {PRESET_PROMPTS.map((preset, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => setPrompt(preset)}
                className="text-[11px] text-[#176C89] dark:text-[#48A9C9] hover:underline border border-[#E4E7EC] dark:border-[#29384A] rounded px-2.5 py-1 bg-[#F8FAFC] dark:bg-[#101C2B]"
              >
                Modèle {idx + 1}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1.5">
              Résolution de sortie
            </label>
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-lg bg-[#F8FAFC] dark:bg-[#101C2B] border border-[#E4E7EC] dark:border-[#29384A]">
              {(['1K', '2K', '4K'] as ImageSizeOption[]).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => setImageSize(sz)}
                  className={`py-1.5 rounded-md text-xs font-semibold transition-colors ${
                    imageSize === sz
                      ? 'bg-[#176C89] dark:bg-[#208AAE] text-white'
                      : 'text-[#667085] dark:text-[#AAB6C5] hover:text-[#172A3A] dark:hover:text-white'
                  }`}
                >
                  {sz}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1.5">
              Format (Aspect Ratio)
            </label>
            <select
              value={aspectRatio}
              onChange={(e) => setAspectRatio(e.target.value as AspectRatioOption)}
              className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] px-3 py-2 text-xs text-[#172A3A] dark:text-[#F8FAFC]"
            >
              <option value="16:9">16:9 — Bannière / En-tête</option>
              <option value="4:3">4:3 — Présentation / Carte</option>
              <option value="1:1">1:1 — Carré / Vignette</option>
              <option value="3:4">3:4 — Portrait / Affiche</option>
            </select>
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/10 px-3.5 py-2.5 text-xs text-[#B9314F] dark:text-[#F07891]">
            {error}
          </div>
        )}

        <div className="flex items-center justify-end">
          <button
            type="submit"
            disabled={loading || !prompt.trim()}
            className="inline-flex items-center gap-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] hover:opacity-95 px-5 py-2.5 text-xs font-semibold text-white transition-opacity disabled:opacity-50"
          >
            <ImageIcon className="w-4 h-4" />
            {loading ? `Génération (${imageSize})...` : `Générer en ${imageSize}`}
          </button>
        </div>
      </form>

      {generatedUrl && (
        <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-[#667085] dark:text-[#AAB6C5]">
              Visuel généré ({imageSize} · {aspectRatio})
            </p>
            <a
              href={generatedUrl}
              download={`nka-wari-visuel-${imageSize.toLowerCase()}.png`}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline"
            >
              <Download className="w-3.5 h-3.5" />
              Télécharger
            </a>
          </div>
          <img
            src={generatedUrl}
            alt="Visuel généré pour Nka Wari"
            referrerPolicy="no-referrer"
            className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] object-cover max-h-[520px]"
          />
        </div>
      )}
    </div>
  );
};
