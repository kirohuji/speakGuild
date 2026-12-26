import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

interface AuthPageShellProps {
  children: ReactNode
  description?: string
  footer?: ReactNode
  pageBottom?: ReactNode
  className?: string
}

export function AuthPageShell({
  children,
  description,
  footer,
  pageBottom,
  className,
}: AuthPageShellProps) {
  return (
    <div className="relative flex min-h-[100dvh] flex-col overflow-y-auto overscroll-contain bg-background px-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pt-[calc(0.75rem+env(safe-area-inset-top,0px))]">
      <div className={cn('relative mx-auto flex w-full max-w-md flex-1 flex-col justify-center py-6', className)}>
        <div className="mb-4 text-center">
          <img src="/logo.png" alt="ManYuDing" className="mx-auto h-16 w-auto dark:invert" />
          {description ? (
            <p className="mx-auto mt-3 max-w-xs text-xs leading-5 text-muted-foreground">{description}</p>
          ) : null}
        </div>

        <div className="rounded-3xl bg-muted/30 p-4 shadow-none ring-0 sm:p-5">
          {children}
        </div>

        {footer ? <div className="mt-3 text-center text-xs leading-5 text-muted-foreground">{footer}</div> : null}
      </div>
      {pageBottom}
    </div>
  )
}

export const authInputClassName =
  'h-11 rounded-xl border border-border bg-background px-3.5 shadow-none'

export const authLabelClassName =
  'text-xs font-semibold text-muted-foreground'
