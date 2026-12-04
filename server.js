import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';

if (process.env.NODE_ENV !== 'production') {
  const { default: dotenv } = await import('dotenv');
  dotenv.config();
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3001;
const distPath = path.join(__dirname, 'dist');

app.use(cors());
app.use(express.json({ limit: '15mb' }));

const MISMATCH_MESSAGE =
  "Sembra che il video non sia coerente con l'esercizio selezionato.";

function normalizeSingleParagraph(rawText) {
  return String(rawText || '')
    .replace(/```json|```/gi, '')
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function sanitizeCoachCue(rawText) {
  let cleaned = normalizeSingleParagraph(rawText);
  if (!cleaned) return '';

  // Rimuove eventuali gradi, watt, velocità angolari, percentuali o numeri tecnici
  cleaned = cleaned
    .replace(/[-–]?\s*\d+(?:[.,]\d+)?\s*(?:°|gradi|watt|\bw\b|°\/s|deg\/s|%)/gi, '')
    .replace(/\b\d+(?:[.,]\d+)?\b/g, '')
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (cleaned && !/[.!?]$/.test(cleaned)) {
    cleaned += '.';
  }
  return cleaned;
}

function parseKeyFrameDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  const mimeType = match[1] === 'image/jpg' ? 'image/jpeg' : match[1];
  const data = match[2];
  if (!data || data.length > 4_000_000) return null;
  return { mimeType, data };
}

app.post('/api/coach', async (req, res) => {
  try {
    const { exercise, minAngle, maxAngle, trendSummary, telemetry, keyFrames } = req.body;

    if (!exercise) {
      return res.status(400).json({ error: 'Parametro exercise obbligatorio.' });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return res.status(500).json({ error: 'GEMINI_API_KEY non configurata sul server.' });
    }

    const validFrames = Array.isArray(keyFrames)
      ? keyFrames.slice(0, 5).map(parseKeyFrameDataUrl).filter(Boolean)
      : [];

    const telemetryBlock = telemetry
      ? [
          `Carico impostato: ${telemetry.weightKg ?? 'N/D'} kg (${telemetry.isDumbbell ? 'manubrio singolo/coppia' : 'totale'})`,
          `ROM picco/medio: ${telemetry.peakRomPercent ?? 'N/D'}% / ${telemetry.avgRomPercent ?? 'N/D'}%`,
          `Potenza picco/media: ${telemetry.peakPowerW ?? 'N/D'} W / ${telemetry.avgPowerW ?? 'N/D'} W`,
          `Asimmetria max: ${telemetry.maxAsymmetryDeg ?? 'N/D'}°`,
          `Oscillazione busto: ${telemetry.torsoOscillationDeg ?? 'N/D'}°`,
        ].join(' | ')
      : 'Telemetria estesa non disponibile';

    const promptText = `Sei un coach di forza e biomeccanica. Ti vengono forniti:
- Esercizio selezionato dall'utente: "${exercise}"
- Sintesi angolare: ${trendSummary || `min ${minAngle}°, max ${maxAngle}°`}
- Telemetria: ${telemetryBlock}
- ${validFrames.length} frame chiave estratti dal video.

FASE 1 — VERIFICA COERENZA VIDEO / ESERCIZIO:
Valuta se i frame mostrano una persona che esegue l'esercizio "${exercise}" o un movimento chiaramente compatibile con "${exercise}".
- Imposta "isExerciseMatch": false SOLO se il video mostra chiaramente un altro esercizio/attività diversa da "${exercise}" o un contesto non pertinente.
- Se il movimento è compatibile con "${exercise}" (anche se l'inquadratura o il punto di ripresa non è perfetto), imposta "isExerciseMatch": true e passa alla Fase 2.
- Se imposti "isExerciseMatch": false, usa come "feedback" esattamente:
"${MISMATCH_MESSAGE}"

FASE 2 — FEEDBACK TECNICO (SOLO SE "isExerciseMatch": true):
- Dai UN SINGOLO cue pratico e concreto per migliorare l'esecuzione.
- Usa il "tu" diretto, tono chiaro e professionale.
- Scrivi in UN PARAGRAFO UNICO (nessun elenco, nessun a capo).
- NON scrivere MAI gradi, numeri, percentuali, watt o metriche tecniche (niente °, %, W, °/s o cifre).

Rispondi ESCLUSIVAMENTE con un oggetto JSON valido nel formato:
{"isExerciseMatch": boolean, "feedback": "stringa"}`;

    const parts = [];
    for (const frame of validFrames) {
      parts.push({
        inlineData: {
          mimeType: frame.mimeType,
          data: frame.data,
        },
      });
    }
    parts.push({ text: promptText });

    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`;

    const geminiResponse = await fetch(geminiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts,
          },
        ],
        generationConfig: {
          temperature: 0.35,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!geminiResponse.ok) {
      const errText = await geminiResponse.text();
      return res.status(geminiResponse.status).json({
        error: `Errore Gemini API: ${errText}`,
      });
    }

    const geminiData = await geminiResponse.json();
    const rawCandidateText =
      geminiData?.candidates?.[0]?.content?.parts?.[0]?.text || '';

    let parsed = null;
    try {
      const cleanedJson = String(rawCandidateText)
        .replace(/```json|```/gi, '')
        .trim();
      parsed = JSON.parse(cleanedJson);
    } catch {
      parsed = null;
    }

    const isExerciseMatch = parsed && typeof parsed.isExerciseMatch === 'boolean'
      ? parsed.isExerciseMatch
      : false;

    if (!isExerciseMatch) {
      return res.status(200).json({
        isExerciseMatch: false,
        mismatchReason: MISMATCH_MESSAGE,
        feedback: MISMATCH_MESSAGE,
      });
    }

    const coachCue = sanitizeCoachCue(parsed?.feedback);
    if (!coachCue) {
      return res.status(200).json({
        isExerciseMatch: false,
        mismatchReason: MISMATCH_MESSAGE,
        feedback: MISMATCH_MESSAGE,
      });
    }

    return res.status(200).json({
      isExerciseMatch: true,
      feedback: coachCue,
    });
  } catch (error) {
    console.error('Errore /api/coach:', error);
    return res.status(500).json({ error: 'Errore interno del server durante la generazione del feedback.' });
  }
});

// Serve i file statici del frontend compilato da Vite (`dist`) e il fallback SPA
app.use(express.static(distPath));

app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Endpoint API non trovato.' });
  }
  return res.sendFile(path.join(distPath, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Server AI Coach in ascolto sulla porta ${PORT}`);
});