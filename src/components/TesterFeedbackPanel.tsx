import { useEffect, useRef, useState } from 'react';
import { supabase } from '../supabaseClient';

export const TESTER_ISSUE_CATEGORIES = [
  {
    value: 'rep_count_wrong',
    label: 'Ripetizioni non contate o contate in eccesso',
  },
  {
    value: 'skeleton_unstable',
    label: 'Scheletro / punti articolari persi o tremolanti',
  },
  {
    value: 'rom_angles_inaccurate',
    label: 'Angoli articolari o ROM % non realistici',
  },
  {
    value: 'power_watt_incoherent',
    label: 'Stima potenza (Watt) incoerente',
  },
  {
    value: 'mobile_performance_lag',
    label: 'Analisi lenta, video a scatti o errore su mobile',
  },
  {
    value: 'camera_guide_unclear',
    label: 'Guida inquadratura poco chiara per questo esercizio',
  },
  {
    value: 'ai_coach_feedback',
    label: 'Risposta AI Coach poco pertinente o errore AI',
  },
  {
    value: 'other',
    label: 'Altro (specifica nelle note)',
  },
] as const;

export interface TesterSessionContext {
  exerciseId: string;
  exerciseLabel: string;
  weightKg: number;
  repCount?: number;
  liveAngleDeg?: number | null;
  angularSpeedDegSec?: number;
  avgAngularSpeedDegSec?: number | null;
  symmetryDiffDeg?: number | null;
  avgAsymmetryDeg?: number | null;
  torsoTiltDeg?: number | null;
  minTorsoDeg?: number | null;
  maxTorsoDeg?: number | null;
  torsoOscillationDeg?: number | null;
  romQuality: number;
  avgRomPercent?: number;
  powerScore: number;
  avgPowerW?: number;
  minAngle?: number;
  maxAngle?: number;
  romSpanDeg?: number | null;
  trendSummary?: string;
}

interface TesterFeedbackPanelProps {
  userId: string;
  sessionContext: TesterSessionContext;
  defaultVideoFile?: File | null;
  attachVideoByDefault?: boolean;
  initialExpanded?: boolean;
  disabled?: boolean;
  isProcessing?: boolean;
}

const MAX_VIDEO_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB

async function materializeFileInMemory(file: File): Promise<File> {
  const buffer = await file.arrayBuffer();
  return new File([buffer], file.name || `video_${Date.now()}.mp4`, {
    type: file.type || 'video/mp4',
    lastModified: file.lastModified || Date.now(),
  });
}

function formatFeedbackUploadError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/failed to fetch|networkerror|load failed|fetch/i.test(msg)) {
    return 'Errore di rete (Failed to fetch) durante il caricamento del video feedback. Verifica la connessione internet e riprova.';
  }
  return msg || 'Impossibile inviare il feedback.';
}

export function TesterFeedbackPanel({
  userId,
  sessionContext,
  defaultVideoFile,
  attachVideoByDefault,
  initialExpanded = false,
  disabled = false,
  isProcessing = false,
}: TesterFeedbackPanelProps) {
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [issueCategory, setIssueCategory] = useState<string>(TESTER_ISSUE_CATEGORIES[0].value);
  const [description, setDescription] = useState<string>('');
  const [customVideoFile, setCustomVideoFile] = useState<File | null>(null);
  const [attachVideo, setAttachVideo] = useState<boolean>(
    attachVideoByDefault ?? Boolean(defaultVideoFile)
  );
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [hasSubmittedSuccess, setHasSubmittedSuccess] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const selectedFile = customVideoFile ?? defaultVideoFile ?? null;

  useEffect(() => {
    setIsOpen(false);
  }, [initialExpanded]);

  useEffect(() => {
    if (disabled || isProcessing) {
      setIsOpen(false);
    }
  }, [disabled, isProcessing]);

  useEffect(() => {
    setCustomVideoFile(null);
    setAttachVideo(attachVideoByDefault ?? Boolean(defaultVideoFile));
    setHasSubmittedSuccess(false);
    setSubmitError(null);
    setSubmitSuccess(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, [defaultVideoFile, attachVideoByDefault]);

  const handleVideoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const chosenFile = e.target.files?.[0] ?? null;
    setSubmitError(null);
    setSubmitSuccess(null);

    if (!chosenFile) {
      setCustomVideoFile(null);
      return;
    }

    if (chosenFile.size > MAX_VIDEO_SIZE_BYTES) {
      setCustomVideoFile(null);
      e.target.value = '';
      setSubmitError('Il file video supera il limite massimo di 50 MB.');
      return;
    }

    try {
      const memoryFile = await materializeFileInMemory(chosenFile);
      setCustomVideoFile(memoryFile);
      setAttachVideo(true);
    } catch (readErr) {
      setCustomVideoFile(null);
      const readMsg = readErr instanceof Error ? readErr.message : String(readErr ?? '');
      setSubmitError(
        `Impossibile leggere il file video selezionato (${readMsg || 'permesso scaduto'}). Riprova selezionando un file locale.`
      );
    } finally {
      e.target.value = '';
    }
  };

  const handleAttachToggle = (checked: boolean) => {
    setSubmitError(null);
    setSubmitSuccess(null);
    setAttachVideo(checked);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (disabled || submitting || hasSubmittedSuccess) return;
    setSubmitting(true);
    setSubmitError(null);
    setSubmitSuccess(null);

    try {
      let uploadedVideoPath: string | null = null;
      const fileToSend = attachVideo ? selectedFile : null;

      if (fileToSend) {
        if (fileToSend.size > MAX_VIDEO_SIZE_BYTES) {
          throw new Error('Il file video supera il limite massimo di 50 MB.');
        }

        const contentType = fileToSend.type || 'video/mp4';
        const rawExt = fileToSend.name.split('.').pop()?.toLowerCase() || 'mp4';
        const safeExt = /^[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : 'mp4';
        const filePath = `${userId}/${Date.now()}_${sessionContext.exerciseId}.${safeExt}`;

        const { error: uploadError } = await supabase.storage
          .from('tester-feedback-videos')
          .upload(filePath, fileToSend, {
            contentType,
            cacheControl: '3600',
            upsert: false,
          });

        if (uploadError) {
          throw new Error(`Errore caricamento video: ${uploadError.message}`);
        }

        uploadedVideoPath = filePath;
      }

      const sessionMetadata = {
        exercise_label: sessionContext.exerciseLabel,
        weight_kg: sessionContext.weightKg,
        rep_count: sessionContext.repCount ?? null,
        live_angle_deg: sessionContext.liveAngleDeg ?? null,
        angular_speed_deg_sec: sessionContext.angularSpeedDegSec ?? null,
        avg_angular_speed_deg_sec: sessionContext.avgAngularSpeedDegSec ?? null,
        symmetry_diff_deg: sessionContext.symmetryDiffDeg ?? null,
        avg_symmetry_diff_deg: sessionContext.avgAsymmetryDeg ?? null,
        torso_tilt_deg: sessionContext.torsoTiltDeg ?? null,
        min_torso_deg: sessionContext.minTorsoDeg ?? null,
        max_torso_deg: sessionContext.maxTorsoDeg ?? null,
        torso_oscillation_deg: sessionContext.torsoOscillationDeg ?? null,
        rom_quality: sessionContext.romQuality,
        avg_rom_percent: sessionContext.avgRomPercent ?? null,
        power_score: sessionContext.powerScore,
        avg_power_w: sessionContext.avgPowerW ?? null,
        min_angle: sessionContext.minAngle ?? null,
        max_angle: sessionContext.maxAngle ?? null,
        rom_span_deg: sessionContext.romSpanDeg ?? null,
        trend_summary: sessionContext.trendSummary ?? null,
        viewport_width: typeof window !== 'undefined' ? window.innerWidth : null,
        user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
        video_attached: Boolean(uploadedVideoPath),
      };

      const { error: insertError } = await supabase.from('tester_feedback').insert({
        user_id: userId,
        exercise_analyzed: sessionContext.exerciseId,
        issue_category: issueCategory,
        description: description.trim() || null,
        video_path: uploadedVideoPath,
        session_metadata: sessionMetadata,
      });

      if (insertError) {
        throw insertError;
      }

      setHasSubmittedSuccess(true);
      setSubmitSuccess('Feedback inviato con successo! Grazie per il supporto al test.');
      setDescription('');
      setCustomVideoFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    } catch (err: any) {
      setSubmitError(formatFeedbackUploadError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const isFormLocked = submitting || hasSubmittedSuccess;

  return (
    <div
      style={{
        marginTop: 18,
        background: '#1e293b',
        border: disabled ? '1px solid #475569' : '1px solid #a855f7',
        borderRadius: 12,
        overflow: 'hidden',
        boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.35)',
        opacity: disabled ? 0.55 : 1,
      }}
    >
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (!disabled) {
            setIsOpen((prev) => !prev);
          }
        }}
        style={{
          width: '100%',
          padding: '14px 16px',
          background: 'rgba(168, 85, 247, 0.14)',
          border: 'none',
          color: '#f3e8ff',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          cursor: disabled ? 'not-allowed' : 'pointer',
          fontWeight: 800,
          fontSize: 14,
          textAlign: 'left',
        }}
      >
        <span>🧪 Segnala problematica analisi</span>
        <span style={{ fontSize: 12, color: '#d8b4fe' }}>
          {disabled ? 'Attivo dopo analisi' : isOpen ? '▲ Chiudi' : '▼ Apri'}
        </span>
      </button>

      {!disabled && isOpen && (
        <form
          onSubmit={handleSubmit}
          style={{
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            borderTop: '1px solid rgba(168, 85, 247, 0.35)',
          }}
        >
          <div style={{ fontSize: 12, color: '#cbd5e1', background: '#0f172a', padding: '8px 10px', borderRadius: 8, border: '1px solid #334155' }}>
            Esercizio: <strong style={{ color: '#38bdf8' }}>{sessionContext.exerciseLabel}</strong> · Carico:{' '}
            <strong>{sessionContext.weightKg} kg</strong> · ROM: <strong>{sessionContext.romQuality}%</strong> · Potenza:{' '}
            <strong>{sessionContext.powerScore} W</strong>
          </div>

          <div>
            <label
              htmlFor="tester-issue-category"
              style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#e2e8f0', marginBottom: 6 }}
            >
              Categoria problematica
            </label>
            <select
              id="tester-issue-category"
              value={issueCategory}
              disabled={isFormLocked}
              onChange={(e) => setIssueCategory(e.target.value)}
              style={{
                width: '100%',
                padding: '10px 12px',
                borderRadius: 8,
                border: '1px solid #334155',
                background: '#0f172a',
                color: '#f8fafc',
                fontSize: 13,
                cursor: isFormLocked ? 'not-allowed' : 'pointer',
              }}
            >
              {TESTER_ISSUE_CATEGORIES.map((cat) => (
                <option key={cat.value} value={cat.value}>
                  {cat.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="tester-issue-description"
              style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#e2e8f0', marginBottom: 6 }}
            >
              Dettagli / cosa hai notato (opzionale)
            </label>
            <textarea
              id="tester-issue-description"
              rows={3}
              value={description}
              disabled={isFormLocked}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Es. Sul punto più basso dello squat il ginocchio non veniva tracciato..."
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '10px 12px',
                borderRadius: 8,
                border: '1px solid #334155',
                background: '#0f172a',
                color: '#f8fafc',
                fontSize: 13,
                resize: 'vertical',
                fontFamily: 'inherit',
                cursor: isFormLocked ? 'not-allowed' : 'text',
              }}
            />
          </div>

          <div
            style={{
              background: '#0f172a',
              border: '1px solid #334155',
              borderRadius: 8,
              padding: 10,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 12,
                fontWeight: 700,
                color: '#e2e8f0',
                cursor: isFormLocked ? 'not-allowed' : 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={attachVideo}
                disabled={isFormLocked}
                onChange={(e) => handleAttachToggle(e.target.checked)}
              />
              Allega video di riferimento (max 50 MB)
            </label>

            {attachVideo && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/*"
                  disabled={isFormLocked}
                  onChange={handleVideoFileChange}
                  style={{ fontSize: 12, color: '#cbd5e1' }}
                />
                <span style={{ fontSize: 11, color: '#94a3b8' }}>
                  {selectedFile
                    ? `File pronto: ${selectedFile.name} (${(selectedFile.size / (1024 * 1024)).toFixed(2)} MB)`
                    : 'Nessun video selezionato: puoi caricarne uno oppure inviare solo la segnalazione.'}
                </span>
              </div>
            )}
          </div>

          {submitError && (
            <div
              style={{
                padding: 10,
                borderRadius: 8,
                background: 'rgba(239, 68, 68, 0.14)',
                border: '1px solid #ef4444',
                color: '#fca5a5',
                fontSize: 12,
              }}
            >
              {submitError}
            </div>
          )}

          {submitSuccess && (
            <div
              style={{
                padding: 10,
                borderRadius: 8,
                background: 'rgba(34, 197, 94, 0.14)',
                border: '1px solid #22c55e',
                color: '#86efac',
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              {submitSuccess}
            </div>
          )}

          <button
            type="submit"
            disabled={isFormLocked}
            style={{
              padding: '11px 14px',
              borderRadius: 8,
              border: 'none',
              background: hasSubmittedSuccess ? '#22c55e' : '#a855f7',
              color: hasSubmittedSuccess ? '#0f172a' : '#fff',
              fontWeight: 800,
              fontSize: 13,
              cursor: isFormLocked ? 'not-allowed' : 'pointer',
              opacity: submitting ? 0.65 : 1,
            }}
          >
            {submitting
              ? 'Invio segnalazione in corso...'
              : hasSubmittedSuccess
              ? '✓ Segnalazione inviata'
              : 'Invia segnalazione tester'}
          </button>
        </form>
      )}
    </div>
  );
}