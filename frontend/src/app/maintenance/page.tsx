"use client";

import React, { useState, useEffect, useCallback } from 'react';
import {
  RefreshCw,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Clock,
  ShieldCheck,
  Radio,
  Sparkles,
} from 'lucide-react';
import toast from 'react-hot-toast';
import MaintenanceThreeScene from '@/components/MaintenanceThreeScene';

type CheckStatus = 'idle' | 'checking' | 'healthy' | 'maintenance' | 'offline';

export default function MaintenancePage() {
  const [status, setStatus] = useState<CheckStatus>('idle');
  const [lastChecked, setLastChecked] = useState<Date | null>(null);
  const [statusDetail, setStatusDetail] = useState<string>('');
  const [checkCount, setCheckCount] = useState<number>(0);

  const checkHealthStatus = useCallback(async (isManual: boolean = false) => {
    if (isManual) {
      setStatus('checking');
    }

    const startTime = Date.now();
    const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api';
    const healthUrl = `${apiUrl}/health?t=${Date.now()}`;

    try {
      const response = await fetch(healthUrl, {
        cache: 'no-store',
      });

      if (isManual) {
        const elapsed = Date.now() - startTime;
        if (elapsed < 600) {
          await new Promise((resolve) => setTimeout(resolve, 600 - elapsed));
        }
      }

      if (response.ok) {
        const data = await response.json();
        const isHealthy = data.status === 'OK' && data.maintenance !== true;

        setLastChecked(new Date());
        setCheckCount((prev) => prev + 1);

        if (isHealthy) {
          setStatus('healthy');
          setStatusDetail('All systems are operational! Restoring access...');
          if (isManual) {
            toast.success('System restored! Redirecting to portal...');
          }
          setTimeout(() => {
            window.location.href = '/';
          }, 1200);
          return;
        } else {
          setStatus('maintenance');
          const reason = data.maintenanceReason || data.message || 'System update in progress';
          setStatusDetail(reason);
          if (isManual) {
            toast('System is still undergoing maintenance. Services will resume shortly.', {
              icon: '⏳',
              duration: 3500,
            });
          }
        }
      } else {
        setLastChecked(new Date());
        setStatus('maintenance');
        setStatusDetail('Scheduled maintenance in progress (HTTP ' + response.status + ')');
        if (isManual) {
          toast('System update still active. Please try again in a few moments.', {
            icon: '⏳',
            duration: 3500,
          });
        }
      }
    } catch {
      setLastChecked(new Date());
      setStatus('offline');
      setStatusDetail('Server unreachable. Retrying automatically in background...');
      if (isManual) {
        toast.error('Could not reach the server. Retrying shortly...');
      }
    } finally {
      if (isManual) {
        setTimeout(() => {
          setStatus((prev) => (prev === 'healthy' ? 'healthy' : 'idle'));
        }, 800);
      }
    }
  }, []);

  useEffect(() => {
    checkHealthStatus(false);
  }, [checkHealthStatus]);

  useEffect(() => {
    const timer = setInterval(() => {
      checkHealthStatus(false);
    }, 8000);

    return () => clearInterval(timer);
  }, [checkHealthStatus]);

  const formatTime = (date: Date) => {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#020617] via-[#0b132b] to-[#0f172a] flex flex-col justify-between items-center px-4 py-6 sm:px-8 sm:py-8 font-sans antialiased text-slate-100 relative overflow-hidden selection:bg-sky-500/30">
      {/* Live Interactive Three.js 3D Background */}
      <MaintenanceThreeScene status={status} />

      {/* Subtle radial glow accents */}
      <div className="pointer-events-none fixed inset-0 z-0 bg-[radial-gradient(circle_at_50%_40%,rgba(56,189,248,0.12),transparent_55%)]" />

      {/* Top Header / Branding */}
      <header className="w-full max-w-5xl flex items-center justify-between z-10 pt-2 pb-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-gradient-to-br from-sky-400 to-indigo-600 rounded-xl flex items-center justify-center text-white font-black shadow-lg shadow-sky-500/25 text-lg tracking-tight border border-white/20">
            P
          </div>
          <span className="font-bold text-xl tracking-tight text-white">
            PugArch <span className="text-sky-400 font-medium">Connect</span>
          </span>
        </div>

        {/* Live Status Badge */}
        <div className="flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-amber-500/10 border border-amber-400/30 text-amber-300 text-xs font-semibold backdrop-blur-md">
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-amber-400" />
          </span>
          Maintenance Mode Active
        </div>
      </header>

      {/* Main Glassmorphic Content Area */}
      <main className="w-full max-w-xl flex-1 flex flex-col items-center justify-center py-6 sm:py-8 z-10 text-center">
        <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-sky-500/10 border border-sky-400/25 text-sky-300 text-xs font-semibold uppercase tracking-widest mb-5 backdrop-blur-md">
          <Sparkles className="w-3.5 h-3.5 text-sky-400" />
          System Upgrade In Progress
        </div>

        <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-white mb-3 drop-shadow-[0_2px_18px_rgba(56,189,248,0.25)]">
          Under Maintenance
        </h1>
        <p className="text-sm sm:text-base text-slate-300 max-w-md mx-auto mb-8 leading-relaxed">
          The <span className="font-semibold text-white">PugArch Connect Portal</span> is currently upgrading its core services for higher speed and reliability.
        </p>

        {/* Glassmorphic Status Card */}
        <div className="w-full bg-slate-900/65 backdrop-blur-xl border border-white/15 rounded-2xl p-5 sm:p-6 shadow-2xl shadow-black/40 mb-6 text-left transition-all">
          <div className="flex items-start gap-3.5">
            <div className="mt-1 flex-shrink-0">
              <span className="relative flex h-2.5 w-2.5">
                <span
                  className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${
                    status === 'healthy' ? 'bg-emerald-400' : 'bg-sky-400'
                  }`}
                />
                <span
                  className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
                    status === 'healthy' ? 'bg-emerald-400' : 'bg-sky-400'
                  }`}
                />
              </span>
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between mb-1.5 flex-wrap gap-2">
                <h3 className="font-semibold text-xs uppercase tracking-wider text-sky-300/90">
                  Live System Telemetry
                </h3>
                {lastChecked && (
                  <span className="text-[11px] text-slate-400 font-medium flex items-center gap-1">
                    <Clock className="w-3 h-3 text-slate-400" />
                    Last checked: {formatTime(lastChecked)} {checkCount > 0 ? `(#${checkCount})` : ''}
                  </span>
                )}
              </div>
              <p className="text-slate-200 text-sm sm:text-[15px] font-medium leading-relaxed">
                All citizen data, flows, and user accounts remain completely secure. Access will automatically resume as soon as the rollout finishes.
              </p>

              <div className="mt-4 pt-3 border-t border-white/10 flex items-center justify-between text-xs text-slate-400 flex-wrap gap-2">
                <span className="flex items-center gap-1.5 text-slate-300 font-medium">
                  <ShieldCheck className="w-3.5 h-3.5 text-sky-400" />
                  Estimated time: <strong className="text-white">15–20 minutes</strong>
                </span>
                <span className="flex items-center gap-1.5 text-[11px] text-emerald-400 font-medium">
                  <Radio className="w-3 h-3 animate-pulse" />
                  Auto-checking every 8s
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Action Button & Live Feedback */}
        <div className="w-full flex flex-col items-center gap-3">
          <button
            onClick={() => checkHealthStatus(true)}
            disabled={status === 'checking' || status === 'healthy'}
            className={`
              group w-full sm:w-auto px-8 py-3.5 rounded-xl font-semibold text-sm transition-all duration-200
              flex items-center justify-center gap-2.5 shadow-xl active:scale-[0.98] min-w-[220px] border
              ${
                status === 'healthy'
                  ? 'bg-emerald-500 hover:bg-emerald-600 border-emerald-400/40 text-white shadow-emerald-500/25 cursor-default'
                  : status === 'checking'
                  ? 'bg-sky-500/20 border-sky-400/30 text-sky-200 cursor-wait'
                  : 'bg-gradient-to-r from-sky-500 to-indigo-600 hover:from-sky-400 hover:to-indigo-500 border-white/20 text-white shadow-sky-500/25'
              }
            `}
          >
            {status === 'checking' ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-sky-300" />
                <span>Checking Status...</span>
              </>
            ) : status === 'healthy' ? (
              <>
                <CheckCircle2 className="w-4 h-4 text-white" />
                <span>Online! Redirecting...</span>
              </>
            ) : (
              <>
                <RefreshCw className="w-4 h-4 text-white/90 group-hover:rotate-180 transition-transform duration-500" />
                <span>Check Status Now</span>
              </>
            )}
          </button>

          {statusDetail && status !== 'healthy' && (
            <p className="text-xs text-slate-300/90 flex items-center gap-1.5 bg-slate-900/60 px-3 py-1.5 rounded-lg border border-white/10 backdrop-blur-md">
              <AlertCircle className="w-3.5 h-3.5 text-amber-400 flex-shrink-0" />
              <span>{statusDetail}</span>
            </p>
          )}

          {status === 'healthy' && (
            <p className="text-xs text-emerald-300 font-medium flex items-center gap-1.5 bg-emerald-500/10 px-3 py-1.5 rounded-lg border border-emerald-400/30 backdrop-blur-md">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
              <span>System is fully operational. Taking you to the portal...</span>
            </p>
          )}
        </div>
      </main>

      {/* Structured Footer */}
      <footer className="w-full max-w-5xl pt-5 pb-2 border-t border-white/10 flex flex-col sm:flex-row items-center justify-between text-xs text-slate-400 font-medium gap-2 z-10">
        <div>© 2026 PugArch Technologies. All Rights Reserved.</div>
        <div className="flex items-center gap-3 text-slate-400 text-[11px]">
          <span>Secure Enterprise Grievance Platform</span>
        </div>
      </footer>
    </div>
  );
}
