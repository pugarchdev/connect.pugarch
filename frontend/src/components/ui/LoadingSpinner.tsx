'use client';

interface LoadingSpinnerProps {
  text?: string;
  className?: string;
}

export default function LoadingSpinner({ text, className = '' }: LoadingSpinnerProps) {
  // Enforced single medium size
  const sizeClass = 'w-11 h-11 border-4';

  return (
    <div className={`flex flex-col items-center justify-center ${className}`}>
      <div className="relative">
        <div className={`${sizeClass} rounded-full border-slate-200 border-t-indigo-600 animate-spin`}></div>
      </div>
      
      {text && (
        <p className={`mt-4 text-slate-600 font-medium animate-pulse text-sm`}>
          {text}
        </p>
      )}
    </div>
  );
}
