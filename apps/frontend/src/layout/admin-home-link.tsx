import { Shield } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { managementHome } from '@/features/admin/management-access'
import { cn } from '@/lib/cn'

export function AdminHomeLink({ className }: { className?: string }) {
  const { t } = useTranslation()
  const label = t('common.adminPanel')

  return (
    <Link
      to={managementHome('admin')}
      aria-label={label}
      title={label}
      className={cn('inline-flex shrink-0 items-center justify-center rounded-full text-primary transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', className)}
    >
      <Shield aria-hidden="true" className="size-4" />
    </Link>
  )
}
