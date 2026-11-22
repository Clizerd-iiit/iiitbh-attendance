'use client';
import { useEffect, useRef, useState, useCallback } from 'react';
import {
  loadInsightFaceWithProgress,
  detectSingleFaceInsight,
  computeCentroidEmbedding,
  computeCosineSimilarity,
} from '@/lib/humanInsightFace';
import { Navbar } from '@/components/shared/Navbar';

export default function FaceRegisterPage() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const isCapturingRef = useRef(false);

  /* ── State Machine: loading → ready → scanning → done | error ── */
  const [phase, setPhase] = useState<'loading' | 'ready' | 'scanning' | 'done' | 'error'>('loading');
  const [loadProgress, setLoadProgress] = useState(0);
  const [loadStage, setLoadStage] = useState('Initializing AI Biometric Engine...');
  const [errorMsg, setErrorMsg] = useState('');

  /* ── Scan Progress ── */
  const [scanProgress, setScanProgress] = useState(0);
  const [scanStageText, setScanStageText] = useState('Align face in oval');
  const [centroidTemplate, setCentroidTemplate] = useState<number[] | null>(null);
  const [saving, setSaving] = useState(false);

  /* ── Live Face Guide ── */
  const [isFaceInFrame, setIsFaceInFrame] = useState(false);
  const [guidanceTip, setGuidanceTip] = useState('');

  // ── 1. Init: Load local neural models & start camera ──────────────────────
  useEffect(() => {
    let cancelled = false;

    async function init() {
      try {
        await loadInsightFaceWithProgress((pct, stage) => {
          if (!cancelled) {
            setLoadProgress(pct);
            setLoadStage(stage);
          }
        });

        if (cancelled) return;
        setLoadStage('Starting Camera...');

        const s = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 640 },
            height: { ideal: 640 },
            facingMode: 'user',
          },
        });

        if (cancelled) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = s;

        if (videoRef.current) {
          videoRef.current.srcObject = s;
          videoRef.current.play().catch(() => {});
        }

        // Wait for video stream readyState
        await new Promise<void>((resolve) => {
          if (videoRef.current && videoRef.current.readyState >= 2) {
            resolve();
          } else if (videoRef.current) {
            videoRef.current.onloadeddata = () => resolve();
            setTimeout(resolve, 1500);
          } else {
            setTimeout(resolve, 1500);
          }
        });

        if (!cancelled) setPhase('ready');
      } catch (err: any) {
        if (!cancelled) {
          const msg =
            err?.name === 'NotAllowedError'
              ? 'Camera permission denied. Please allow camera access in your browser and refresh.'
              : `Biometric initialization failed: ${err?.message || 'Unknown error'}. Please refresh.`;
          setErrorMsg(msg);
          setPhase('error');
        }
      }
    }

    init();

    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  // ── 2. Lightweight Live Face Tracker for Smooth Visual Guide ────────────
  useEffect(() => {
    if (phase !== 'ready') return;
    let active = true;

    const tracker = setInterval(async () => {
      const vid = videoRef.current;
      if (!vid || vid.readyState < 2 || vid.videoWidth === 0 || !active || isCapturingRef.current) return;

      try {
        const face = await detectSingleFaceInsight(vid);
        if (active && !isCapturingRef.current) {
          setIsFaceInFrame(!!face);
          if (!face) {
            setGuidanceTip('Hold steady · Position face in center of oval');
          } else {
            setGuidanceTip('');
          }
        }
      } catch {
        // Silent catch for background probe
      }
    }, 500);

    return () => {
      active = false;
      clearInterval(tracker);
    };
  }, [phase]);

  // ── 3. High-Speed 5-Frame Burst Centroid Scanner ─────────────────────────
  const startBurstScan = useCallback(async () => {
    const vid = videoRef.current;
    if (!vid || phase !== 'ready' || isCapturingRef.current) return;

    if (vid.readyState < 2 || vid.videoWidth === 0) {
      alert('Camera stream is still starting. Please wait a moment.');
      return;
    }

    isCapturingRef.current = true;
    setPhase('scanning');
    setScanProgress(0);
    setScanStageText('Analyzing face geometry…');
    setGuidanceTip('');

    try {
      const capturedEmbeddings: number[][] = [];
      const totalFrames = 5;

      for (let i = 1; i <= totalFrames; i++) {
        setScanProgress(Math.round(((i - 1) / totalFrames) * 100));
        setScanStageText(`Scanning Biometrics (${i}/${totalFrames})… Hold Steady`);

        await new Promise((r) => setTimeout(r, 180));

        let face: any = null;
        let retry = 0;
        while (!face && retry < 4) {
          face = await detectSingleFaceInsight(vid);
          if (!face) {
            retry++;
            await new Promise((r) => setTimeout(r, 100));
          }
        }

        if (face && face.embedding && face.embedding.length >= 256) {
          capturedEmbeddings.push(Array.from(face.embedding));
        }
      }

      setScanProgress(100);

      if (capturedEmbeddings.length < 2) {
        setPhase('ready');
        setGuidanceTip('Scan incomplete. Ensure bright lighting and look straight at camera.');
        return;
      }

      // Outlier rejection: prune any frame that deviates from primary frame
      const primary = capturedEmbeddings[0];
      const validFrames: number[][] = [primary];
      for (let k = 1; k < capturedEmbeddings.length; k++) {
        const sim = computeCosineSimilarity(primary, capturedEmbeddings[k]);
        if (sim >= 0.65) {
          validFrames.push(capturedEmbeddings[k]);
        }
      }

      // Compute normalized 256-D Centroid vector
      const cleanCentroid = computeCentroidEmbedding(validFrames);
      setCentroidTemplate(cleanCentroid);
      setPhase('done');
    } catch (err: any) {
      setPhase('ready');
      alert(`Face scan error: ${err?.message || 'Please try again.'}`);
    } finally {
      isCapturingRef.current = false;
    }
  }, [phase]);

  // ── 4. Save Biometric Profile ─────────────────────────────────────────────
  const saveFace = async () => {
    if (!centroidTemplate || centroidTemplate.length === 0) return;
    setSaving(true);
    try {
      const res = await fetch('/api/student/face', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ descriptor: [centroidTemplate] }),
      });
      if (res.ok) {
        alert('✅ High-Precision Face ID Registered Successfully!');
        window.location.href = '/student/dashboard';
      } else {
        const d = await res.json();
        alert('❌ ' + (d.error || 'Failed to save Face ID profile'));
      }
    } catch {
      alert('Network error. Please check your connection and try again.');
    } finally {
      setSaving(false);
    }
  };

  const retakeScan = () => {
    setCentroidTemplate(null);
    setScanProgress(0);
    setPhase('ready');
    setGuidanceTip('');
  };

  return (
    <div className="min-h-screen bg-gray-50 md:pl-64 pt-14 md:pt-0">
      <Navbar />
      <div className="max-w-2xl mx-auto px-4 py-8">
        <div className="flex items-center justify-between mb-1">
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <span>📷</span> Smart Face ID Setup
          </h1>
          <span className="text-xs font-semibold px-2.5 py-1 bg-green-100 text-green-800 rounded-full">
            High-Precision Neural Biometrics
          </span>
        </div>
        <p className="text-sm text-gray-500 mb-6">
          Align your face in the oval. Our AI engine captures a pristine biometric anchor in 1 second.
        </p>

        <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-200">
          {/* Camera Viewport */}
          <div className="relative w-full max-w-sm mx-auto aspect-square bg-gray-950 rounded-3xl overflow-hidden border-4 border-gray-900 shadow-xl mb-5 flex items-center justify-center">
            {/* Mirrored Selfie Video */}
            <video
              ref={videoRef}
              autoPlay
              muted
              playsInline
              className="w-full h-full object-cover transform scale-x-[-1]"
            />

            {/* Biometric Oval Guide */}
            {(phase === 'ready' || phase === 'scanning') && (
              <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                <div
                  className={`w-56 h-72 rounded-[48%] border-2 transition-all duration-300 ${
                    phase === 'scanning'
                      ? 'border-blue-400 shadow-[0_0_25px_rgba(59,130,246,0.6)] scale-[1.02]'
                      : isFaceInFrame
                      ? 'border-emerald-400 shadow-[0_0_20px_rgba(52,211,153,0.3)]'
                      : 'border-white/40 border-dashed'
                  }`}
                />
              </div>
            )}

            {/* Live Status Badge */}
            {phase === 'ready' && (
              <div className="absolute top-3 left-3 right-3 flex justify-between items-center z-10 pointer-events-none">
                <span
                  className={`text-[11px] font-bold px-2.5 py-1 rounded-full backdrop-blur-md flex items-center gap-1.5 shadow-sm ${
                    isFaceInFrame
                      ? 'bg-emerald-500/90 text-white'
                      : 'bg-amber-500/80 text-white'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      isFaceInFrame ? 'bg-white animate-pulse' : 'bg-amber-100'
                    }`}
                  />
                  {isFaceInFrame ? 'Face Aligned · Ready' : 'Align Face in Oval'}
                </span>
                <span className="text-[11px] font-semibold text-white/80 bg-black/50 px-2 py-0.5 rounded-md backdrop-blur-sm">
                  Neural Lock
                </span>
              </div>
            )}

            {/* Loading Overlay */}
            {phase === 'loading' && (
              <div className="absolute inset-0 bg-gray-950/95 flex flex-col items-center justify-center p-6 text-center z-20">
                <div className="relative mb-4 flex items-center justify-center">
                  <div className="w-14 h-14 rounded-full border-4 border-blue-500/20 border-t-blue-500 animate-spin" />
                  {loadProgress > 0 && (
                    <span className="absolute text-xs font-bold text-blue-400">
                      {loadProgress}%
                    </span>
                  )}
                </div>
                <p className="text-white text-sm font-semibold mb-3">{loadStage}</p>
                {loadProgress > 0 && loadProgress < 100 && (
                  <div className="w-48 bg-gray-800 rounded-full h-1.5 overflow-hidden">
                    <div
                      className="bg-blue-500 h-1.5 rounded-full transition-all duration-300"
                      style={{ width: `${loadProgress}%` }}
                    />
                  </div>
                )}
              </div>
            )}

            {/* Error Overlay */}
            {phase === 'error' && (
              <div className="absolute inset-0 bg-red-950/95 flex flex-col items-center justify-center p-6 text-center z-20">
                <span className="text-4xl mb-3">⚠️</span>
                <p className="text-white text-sm font-semibold mb-4">{errorMsg}</p>
                <button
                  onClick={() => window.location.reload()}
                  className="px-5 py-2.5 bg-red-600 text-white rounded-xl font-bold text-sm hover:bg-red-700 transition"
                >
                  Retry Setup
                </button>
              </div>
            )}

            {/* Scanning Overlay */}
            {phase === 'scanning' && (
              <div className="absolute inset-0 bg-black/60 backdrop-blur-[2px] flex flex-col items-center justify-center p-6 text-center z-20">
                <div className="w-16 h-16 rounded-full border-4 border-blue-500/30 border-t-blue-400 animate-spin mb-3" />
                <p className="text-white font-bold text-base tracking-wide">{scanStageText}</p>
                <div className="w-48 bg-gray-800 rounded-full h-2 mt-3 overflow-hidden border border-gray-700">
                  <div
                    className="bg-blue-500 h-full rounded-full transition-all duration-200"
                    style={{ width: `${scanProgress}%` }}
                  />
                </div>
                <p className="text-blue-300 text-xs font-mono mt-2">{scanProgress}% Completed</p>
              </div>
            )}

            {/* Done Overlay */}
            {phase === 'done' && (
              <div className="absolute inset-0 bg-emerald-950/90 flex flex-col items-center justify-center p-6 text-center z-20">
                <span className="text-5xl mb-2 animate-bounce">🎉</span>
                <p className="text-emerald-300 font-bold text-xl">Biometric Anchor Ready!</p>
                <p className="text-emerald-200 text-xs mt-1 max-w-xs">
                  Noise-free 256-D neural centroid computed successfully.
                </p>
              </div>
            )}
          </div>

          {/* Guidance warning tip if face not detected */}
          {guidanceTip && phase === 'ready' && (
            <p className="text-center text-xs font-semibold text-amber-600 bg-amber-50 py-1.5 px-3 rounded-lg mb-3 border border-amber-200">
              💡 {guidanceTip}
            </p>
          )}

          {/* Action Buttons */}
          {phase !== 'done' ? (
            <div className="space-y-2 max-w-sm mx-auto">
              <button
                onClick={startBurstScan}
                disabled={phase !== 'ready'}
                className="w-full py-4 bg-blue-600 text-white font-bold text-lg rounded-2xl hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition shadow-md active:scale-[0.99] flex items-center justify-center gap-2"
              >
                {phase === 'loading' && 'Initializing AI Engine…'}
                {phase === 'scanning' && 'Scanning Biometrics…'}
                {phase === 'ready' && (
                  <>
                    <span>⚡ Start 1-Second Biometric Scan</span>
                  </>
                )}
                {phase === 'error' && 'Error — Refresh Page'}
              </button>
            </div>
          ) : (
            <div className="space-y-3 max-w-sm mx-auto">
              <div className="flex gap-3">
                <button
                  onClick={retakeScan}
                  disabled={saving}
                  className="flex-1 py-3.5 bg-gray-100 text-gray-800 font-bold rounded-2xl hover:bg-gray-200 transition border border-gray-200 text-sm"
                >
                  Retake Scan
                </button>
                <button
                  onClick={saveFace}
                  disabled={saving}
                  className="flex-1 py-3.5 bg-emerald-600 text-white font-bold rounded-2xl hover:bg-emerald-700 transition shadow-md text-sm flex items-center justify-center gap-2"
                >
                  {saving ? 'Saving…' : 'Save & Activate Face ID'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
