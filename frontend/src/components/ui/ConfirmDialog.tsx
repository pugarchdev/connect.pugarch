'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, AlertTriangle, Info, Loader2, X } from 'lucide-react';

interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  loadingText?: string;
  isLoading?: boolean;
  error?: string | null;
  onConfirm: () => void | Promise<unknown>;
  onCancel: () => void;
  variant?: 'danger' | 'warning' | 'info';
}

const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  isOpen,
  title,
  message,
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  loadingText,
  isLoading = false,
  error = null,
  onConfirm,
  onCancel,
  variant = 'danger',
}) => {
  const [internalLoading, setInternalLoading] = useState(false);
  const [internalError, setInternalError] = useState<string | null>(null);
  const isPendingRef = useRef(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      isPendingRef.current = false;
      setInternalLoading(false);
      setInternalError(null);
    }
  }, [isOpen]);

  const effectiveLoading = isLoading || internalLoading;
  const displayedError = error || internalError;

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !effectiveLoading) {
        onCancel();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, effectiveLoading, onCancel]);

  if (!isOpen) return null;

  const variantConfig = {
    danger: {
      iconBg: 'bg-rose-100',
      iconColor: 'text-rose-600',
      headerAccent: 'border-rose-500',
      confirmBtn: 'bg-rose-600 hover:bg-rose-700 text-white shadow-rose-900/20',
      Icon: AlertTriangle,
    },
    warning: {
      iconBg: 'bg-amber-100',
      iconColor: 'text-amber-600',
      headerAccent: 'border-amber-500',
      confirmBtn: 'bg-amber-600 hover:bg-amber-700 text-white shadow-amber-900/20',
      Icon: AlertTriangle,
    },
    info: {
      iconBg: 'bg-blue-100',
      iconColor: 'text-blue-600',
      headerAccent: 'border-blue-500',
      confirmBtn: 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-indigo-900/20',
      Icon: Info,
    },
  };

  const currentVariant = variantConfig[variant] || variantConfig.danger;
  const { iconBg, iconColor, headerAccent, confirmBtn, Icon } = currentVariant;

  const handleConfirmClick = async () => {
    // Ref lock stops rapid double-clicks within the same render tick
    if (isPendingRef.current || effectiveLoading) {
      return;
    }

    isPendingRef.current = true;
    setInternalError(null);
    setInternalLoading(true);

    try {
      await onConfirm();
    } catch (err: any) {
      if (isMountedRef.current) {
        const messageText =
          err?.response?.data?.message ||
          err?.message ||
          'Something went wrong. Please try again.';
        setInternalError(messageText);
      }
    } finally {
      isPendingRef.current = false;
      if (isMountedRef.current) {
        setInternalLoading(false);
      }
    }
  };

  const handleCancelClick = () => {
    if (effectiveLoading) return;
    onCancel();
  };

  const resolvedLoadingText =
    loadingText ||
    (confirmText.toLowerCase().includes('delete') ? 'Deleting...' : 'Processing...');

  const dialogContent = (
    <div
      className="fixed inset-0 !m-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-message"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          handleCancelClick();
        }
      }}
    >
      <div className="w-full max-w-sm bg-white rounded-2xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200">
        {/* Dark Header */}
        <div className={`bg-slate-900 p-5 flex items-start justify-between border-b-4 ${headerAccent}`}>
          <div className="flex items-center gap-3">
            <div className={`w-10 h-10 ${iconBg} rounded-xl flex items-center justify-center flex-shrink-0`}>
              <Icon className={`w-5 h-5 ${iconColor}`} />
            </div>
            <div>
              <h2 id="confirm-dialog-title" className="text-base font-bold text-white">
                {title}
              </h2>
              <p className="text-[14px] text-slate-400 font-bold uppercase tracking-widest mt-0.5">
                Confirmation Required
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleCancelClick}
            disabled={effectiveLoading}
            aria-label="Close confirmation dialog"
            className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center transition-all flex-shrink-0"
          >
            <X className="w-4 h-4 text-white" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-3">
          <p id="confirm-dialog-message" className="text-sm text-slate-600 leading-relaxed">
            {message}
          </p>

          {displayedError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span className="leading-relaxed break-words">{displayedError}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="bg-slate-50 px-5 py-4 border-t border-slate-100 flex justify-end gap-3">
          <button
            type="button"
            onClick={handleCancelClick}
            disabled={effectiveLoading}
            className="px-5 py-2 border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg text-xs font-bold uppercase tracking-wider transition-all"
          >
            {cancelText}
          </button>
          <button
            type="button"
            onClick={handleConfirmClick}
            disabled={effectiveLoading}
            aria-busy={effectiveLoading}
            className={`px-5 py-2 rounded-lg text-xs font-bold uppercase tracking-wider shadow-md transition-all inline-flex items-center justify-center gap-2 min-w-[104px] disabled:opacity-75 disabled:cursor-not-allowed ${confirmBtn}`}
          >
            {effectiveLoading ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{resolvedLoadingText}</span>
              </>
            ) : (
              confirmText
            )}
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return dialogContent;
  return createPortal(dialogContent, document.body);
};

export default ConfirmDialog;
