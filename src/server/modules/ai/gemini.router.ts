import { Router } from 'express';
import { GoogleGenAI } from '@google/genai';
import { requireAuth } from '../../../middleware/auth.ts';

export const aiRouter = Router();

// Toutes les opérations IA consomment des ressources serveur et exigent une session valide.
aiRouter.use(requireAuth);

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const ALLOWED_CHAT_MODELS = new Set([
  'gemini-4-hydrogen',
  'gemini-4-carbon',
  'gemini-4-neon',
  'gemini-3.1-flash-lite',
]);

const ROLE_INSTRUCTIONS: Record<string, string> = {
  conseiller:
    "Tu es l'assistant financier de Nka Wari (« Votre argent. Votre maîtrise. »). Tu réponds en français clair, humain, structuré et responsable, adapté au contexte économique du Burkina Faso et de l'espace UEMOA (devise principale XOF / FCFA). Rappelle que les données affichées dans l'aperçu sont fictives tant qu'elles sont en mode démonstration, que les écritures validées sont immuables (correction par compensation), que les devises distinctes ne s'additionnent jamais, et qu'une facture impayée n'est pas un encaissement.",
  controleur:
    "Tu es le contrôleur de gestion et analyste PME de Nka Wari pour les entrepreneurs burkinabè (UEMOA / SYSCOHADA). Aide à structurer la séparation des activités, le suivi des devis/factures vs encaissements réels, et la maîtrise des dépenses (carburant, achats, Mobile Money saisi manuellement). Réponds en français précis et concis.",
  pedagogue:
    "Tu es un pédagogue financier Nka Wari. Explique de manière simple et rassurante les bonnes pratiques d'épargne, de budget familial (SONABEL, ONEA, alimentation, réserve d'urgence) et de séparation entre patrimoine personnel et trésorerie d'entreprise en XOF.",
};

interface ChatMessageInput {
  role: 'user' | 'model';
  text: string;
}

aiRouter.post('/chat', async (req, res) => {
  try {
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    const requestedModel =
      typeof req.body?.model === 'string' && ALLOWED_CHAT_MODELS.has(req.body.model)
        ? req.body.model
        : 'gemini-4-hydrogen';
    const roleKey =
      typeof req.body?.roleKey === 'string' && ROLE_INSTRUCTIONS[req.body.roleKey]
        ? req.body.roleKey
        : 'conseiller';
    const contextSummary =
      typeof req.body?.contextSummary === 'string' ? req.body.contextSummary.slice(0, 1200) : '';
    const rawHistory = Array.isArray(req.body?.history) ? (req.body.history as ChatMessageInput[]) : [];

    if (!message) {
      return res.status(400).json({ error: 'Veuillez saisir un message.' });
    }

    if (!process.env.GEMINI_API_KEY) {
      return res.status(503).json({
        error:
          'Clé API Gemini absente côté serveur. Configurez GEMINI_API_KEY dans le panneau Settings > Secrets.',
      });
    }

    const systemInstruction = contextSummary
      ? `${ROLE_INSTRUCTIONS[roleKey]}\n\nContexte de l'espace actif :\n${contextSummary}`
      : ROLE_INSTRUCTIONS[roleKey];

    const boundedMessage = message.slice(0, 4000);
    const formattedHistory = rawHistory
      .filter((h) => h && (h.role === 'user' || h.role === 'model') && typeof h.text === 'string' && h.text.trim())
      .slice(-16)
      .map((h) => ({
        role: h.role,
        parts: [{ text: h.text.slice(0, 4000) }],
      }));

    const chat = ai.chats.create({
      model: requestedModel,
      history: formattedHistory,
      config: {
        systemInstruction,
      },
    });

    const response = await chat.sendMessage({ message: boundedMessage });

    res.json({
      reply: response.text ?? 'Je n’ai pas pu formuler de réponse pour le moment.',
      model: requestedModel,
    });
  } catch (error: unknown) {
    console.error('Erreur POST /api/ai/chat:', error);
    const errMsg = error instanceof Error ? error.message : 'Erreur inconnue';
    if (errMsg.includes('RESOURCE_EXHAUSTED') || errMsg.includes('429')) {
      return res.status(429).json({
        error:
          'Quota atteint ou modèle payant sélectionné. Utilisez « gemini-4-hydrogen » ou activez une clé facturable dans Settings > Secrets.',
      });
    }
    if (errMsg.includes('PERMISSION_DENIED') || errMsg.includes('API_KEY_INVALID')) {
      return res.status(403).json({
        error: 'Clé API Gemini invalide ou refusée. Vérifiez Settings > Secrets.',
      });
    }
    res.status(500).json({ error: 'Échec temporaire de l’assistant. Veuillez réessayer.' });
  }
});

aiRouter.post('/generate-image', async (req, res) => {
  try {
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    const imageSize =
      req.body?.imageSize === '2K' || req.body?.imageSize === '4K' ? req.body.imageSize : '1K';
    const aspectRatio =
      typeof req.body?.aspectRatio === 'string' &&
      ['1:1', '3:4', '4:3', '9:16', '16:9'].includes(req.body.aspectRatio)
        ? req.body.aspectRatio
        : '16:9';

    if (!prompt) {
      return res.status(400).json({ error: 'Veuillez décrire le visuel à générer.' });
    }

    if (!process.env.GEMINI_API_KEY) {
      return res.status(503).json({
        error:
          'Clé API Gemini absente côté serveur. Configurez GEMINI_API_KEY dans le panneau Settings > Secrets.',
      });
    }

    const boundedPrompt = prompt.slice(0, 2000);
    const response = await ai.models.generateContent({
      model: 'gemini-3-pro-image-preview',
      contents: {
        parts: [{ text: boundedPrompt }],
      },
      config: {
        imageConfig: {
          aspectRatio,
          imageSize,
        },
      },
    });

    let imageUrl: string | null = null;
    let textNote = '';

    for (const part of response.candidates?.[0]?.content?.parts ?? []) {
      if (part.inlineData?.data) {
        const mime = part.inlineData.mimeType ?? 'image/png';
        imageUrl = `data:${mime};base64,${part.inlineData.data}`;
      } else if (part.text) {
        textNote += part.text;
      }
    }

    if (!imageUrl) {
      return res.status(502).json({
        error: 'Aucune image n’a été retournée par le modèle.',
        details: textNote || undefined,
      });
    }

    res.json({
      imageUrl,
      imageSize,
      aspectRatio,
      model: 'gemini-3-pro-image-preview',
    });
  } catch (error: unknown) {
    console.error('Erreur POST /api/ai/generate-image:', error);
    const errMsg = error instanceof Error ? error.message : 'Erreur inconnue';
    if (errMsg.includes('RESOURCE_EXHAUSTED') || errMsg.includes('429')) {
      return res.status(429).json({
        error:
          'La génération d’images haute résolution (gemini-3-pro-image-preview) nécessite une clé API avec facturation activée dans Settings > Secrets.',
      });
    }
    res.status(500).json({ error: 'Échec temporaire de la génération d’image. Veuillez réessayer.' });
  }
});
