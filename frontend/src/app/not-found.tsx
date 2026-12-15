"use client";

import React from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Compass, Home, LayoutDashboard } from 'lucide-react';
import MaintenanceThreeScene from '@/components/MaintenanceThreeScene';

export default function NotFoundPage() {
  const router = useRouter();

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#020617] via-[#0b132b] to-[#0f172a] flex flex-col justify-between items-center px-4 py-6 sm:px-8 sm:py-8 font-sans antialiased text-slate-100 relative overflow-hidden selection:bg-sky-500/30">
      {/* Live Interactive Three.js 3D Background */}
      <MaintenanceThreeScene status="idle" />

      {/* Subtle radial glow accents */}
      <div className="pointer-events-none fixed inset-0 z-0 bg-[radial-gradient(circle_at_50%_40%,rgba(99,102,241,0.14),transparent_55%)]" />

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

        <div className="flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-indigo-500/10 border border-indigo-400/30 text-indigo-300 text-xs font-semibold backdrop-blur-md">
          <Compass className="w-3.5 h-3.5 text-indigo-400" />
          Error 404
        </div>
      </header>

      {/* Main Glassmorphic Content Area */}
      <main className="w-full max-w-xl flex-1 flex flex-col items-center justify-center py-6 sm:py-8 z-10 text-center">
        <div className="text-7xl sm:text-8xl font-black tracking-tighter bg-gradient-to-r from-sky-400 via-indigo-400 to-cyan-300 bg-clip-text text-transparent drop-shadow-[0_4px_24px_rgba(56,189,248,0.3)] mb-2 select-none">
          404
        </div>

        <h1 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-white mb-3">
          Page Not Found
        </h1>
        <p className="text-sm sm:text-base text-slate-300 max-w-md mx-auto mb-8 leading-relaxed">
          The page you&apos;re looking for doesn&apos;t exist, was moved, or the URL has a typo.
        </p>

        {/* Glassmorphic Info Card */}
        <div className="w-full bg-slate-900/65 backdrop-blur-xl border border-white/15 rounded-2xl p-5 sm:p-6 shadow-2xl shadow-black/40 mb-7">
          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed mb-5">
            Use the buttons below to jump back to your workspace or return to the previous page.
          </p>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => router.back()}
              className="w-full sm:w-auto px-6 py-3 rounded-xl font-semibold text-sm bg-white/5 hover:bg-white/10 border border-white/15 text-slate-200 transition-all duration-200 flex items-center justify-center gap-2 active:scale-[0.98]"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Go Back</span>
            </button>

            <button
              type="button"
              onClick={() => router.push('/dashboard')}
              className="w-full sm:w-auto px-7 py-3 rounded-xl font-semibold text-sm bg-gradient-to-r from-sky-500 to-indigo-600 hover:from-sky-400 hover:to-indigo-500 border border-white/20 text-white shadow-xl shadow-sky-500/25 transition-all duration-200 flex items-center justify-center gap-2 active:scale-[0.98]"
            >
              <LayoutDashboard className="w-4 h-4" />
              <span>Go to Dashboard</span>
            </button>

            <button
              type="button"
              onClick={() => router.push('/')}
              className="w-full sm:w-auto px-6 py-3 rounded-xl font-semibold text-sm bg-white/5 hover:bg-white/10 border border-white/15 text-slate-200 transition-all duration-200 flex items-center justify-center gap-2 active:scale-[0.98]"
            >
              <Home className="w-4 h-4" />
              <span>Home</span>
            </button>
          </div>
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
