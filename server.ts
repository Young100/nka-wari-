import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spacesRouter } from './src/server/modules/spaces/spaces.router.ts';
import { ledgerRouter } from './src/server/modules/ledger/ledger.router.ts';
import { aiRouter } from './src/server/modules/ai/gemini.router.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '4mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'nka-wari-api' });
  });

  app.use('/api/spaces', spacesRouter);
  app.use('/api/ledger', ledgerRouter);
  app.use('/api/ai', aiRouter);

  app.get(/^\/(compte_rendu_[a-z0-9_]+\.docx)$/, (req, res) => {
    const safeName = path.basename(req.params[0] ?? '');
    if (!/^compte_rendu_[a-z0-9_]+\.docx$/.test(safeName)) {
      res.status(400).send('Nom de document invalide.');
      return;
    }
    const publicDoc = path.resolve(__dirname, 'public', safeName);
    const distDoc = path.resolve(__dirname, 'dist', safeName);
    const docPath = fs.existsSync(publicDoc) ? publicDoc : distDoc;
    if (!fs.existsSync(docPath)) {
      res.status(404).send('Document introuvable.');
      return;
    }
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    res.download(docPath, safeName);
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Nka Wari server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Nka Wari server:', err);
  process.exit(1);
});
