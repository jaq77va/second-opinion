export interface CoachTelemetryContext {
  weightKg?: number;
  isDumbbell?: boolean;
  peakRomPercent?: number;
  avgRomPercent?: number;
  peakPowerW?: number;
  avgPowerW?: number;
  maxAsymmetryDeg?: number | null;
  torsoOscillationDeg?: number | null;
}

export interface CoachFeedbackResult {
  feedback: string;
  isExerciseMatch: boolean;
  mismatchReason?: string;
}

const DEFAULT_MISMATCH_MESSAGE =
  "Sembra che il video non sia coerente con l'esercizio selezionato.";

export async function getGeminiCoachResult(
  exercise: string,
  minAngle: number,
  maxAngle: number,
  angleTrendSummary: string,
  telemetry?: CoachTelemetryContext,
  keyFrames?: string[]
): Promise<CoachFeedbackResult> {
  try {
    const response = await fetch('/api/coach', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        exercise,
        minAngle,
        maxAngle,
        trendSummary: angleTrendSummary,
        telemetry,
        keyFrames,
      }),
    });

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      throw new Error(errData.error || `Errore HTTP ${response.status}`);
    }

    const data = await response.json();
    const isExerciseMatch = data.isExerciseMatch !== false;
    const feedbackText =
      typeof data.feedback === 'string' && data.feedback.trim()
        ? data.feedback.trim()
        : isExerciseMatch
        ? 'Nessuna risposta generata.'
        : DEFAULT_MISMATCH_MESSAGE;

    return {
      feedback: feedbackText,
      isExerciseMatch,
      mismatchReason: typeof data.mismatchReason === 'string' ? data.mismatchReason : undefined,
    };
  } catch (err) {
    return {
      feedback: `Errore di comunicazione con il coach IA: ${(err as Error).message}`,
      isExerciseMatch: false,
    };
  }
}

export async function getGeminiFeedback(
  exercise: string,
  minAngle: number,
  maxAngle: number,
  angleTrendSummary: string,
  telemetry?: CoachTelemetryContext,
  keyFrames?: string[]
): Promise<string> {
  const res = await getGeminiCoachResult(
    exercise,
    minAngle,
    maxAngle,
    angleTrendSummary,
    telemetry,
    keyFrames
  );
  return res.feedback;
}