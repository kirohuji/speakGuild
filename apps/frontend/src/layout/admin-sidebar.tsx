import React, { useState, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useLocation } from 'react-router-dom'
import {
  Users, Settings, BarChart3, Bell, Download,
  ChevronRight, ChevronDown, CreditCard, Receipt,
  MessageSquare, Award, Palette, Quote,
  Smartphone, FileText, Wrench, PanelLeftClose, PanelLeftOpen, Library, BookOpen, Archive, Brain, ListChecks, ScrollText, Boxes, Castle, Clapperboard, HardDrive,
} from 'lucide-react'
import { cn } from '@/lib/cn'
import { useAuth } from '@/providers/auth-provider'
import { CREATOR_MENU_KEYS } from '@/features/admin/management-access'
import { FEEDBACK_STATS_CHANGED_EVENT, getFeedbackStats } from '@/features/feedback/api'

// ─── Types ──────────────────────────────────────────────────

interface MenuItem {
  key: string
  label: string
  icon: React.ComponentType<{ className?: string }>
  path: string
  soon?: boolean
}

interface MenuGroup {
  key: string
  label: string
  icon: React.ComponentType<{ className?: string }>
  items: MenuItem[]
}

// ─── Menu Data (defined inside component for i18n) ──────────

// ─── Component ──────────────────────────────────────────────

interface AdminSidebarProps {
  onClose?: () => void
  collapsed?: boolean
  onToggleCollapse?: () => void
}

export function AdminSidebar({ onClose, collapsed = false, onToggleCollapse }: AdminSidebarProps) {
  const { t } = useTranslation()
  const location = useLocation()
  const currentPath = location.pathname
  const { session } = useAuth()
  const isCreator = session?.user?.role === 'creator'
  const isAdmin = session?.user?.role === 'admin'
  const [pendingFeedbackCount, setPendingFeedbackCount] = useState(0)

  useEffect(() => {
    if (!isAdmin) return
    let cancelled = false

    const load = async () => {
      try {
        const stats = await getFeedbackStats()
        if (!cancelled) setPendingFeedbackCount(stats.pending)
      } catch {
        // 角标拉取失败时保留上次数字
      }
    }

    void load()
    const timer = window.setInterval(load, 60_000)
    window.addEventListener(FEEDBACK_STATS_CHANGED_EVENT, load)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener(FEEDBACK_STATS_CHANGED_EVENT, load)
    }
  }, [isAdmin])

  const allMenuGroups: MenuGroup[] = [
    { key: 'users', label: t('admin.usersAndOps', { defaultValue: '用户与运营' }), icon: Users, items: [
      { key: 'users', label: t('admin.userManagement', { defaultValue: '用户管理' }), icon: Users, path: '/admin/users' },
      { key: 'members', label: t('admin.memberManagement', { defaultValue: '会员管理' }), icon: CreditCard, path: '/admin/members' },
      { key: 'billing', label: t('admin.billingManagement', { defaultValue: '账单管理' }), icon: Receipt, path: '/admin/billing' },
      { key: 'feedbacks', label: t('admin.feedbackManagement', { defaultValue: '反馈管理' }), icon: MessageSquare, path: '/admin/feedbacks' },
      { key: 'testflight', label: 'TestFlight 申请', icon: Smartphone, path: '/admin/testflight' },
      { key: 'notifications', label: t('admin.notificationPush', { defaultValue: '消息推送' }), icon: Bell, path: '/admin/notifications' },
      { key: 'operation-logs', label: t('admin.operationLogs', { defaultValue: '操作日志' }), icon: ScrollText, path: '/admin/operation-logs' },
    ]},
    { key: 'content', label: t('admin.contentManagement', { defaultValue: '内容管理' }), icon: FileText, items: [
      { key: 'learning-content', label: t('admin.learningContentManagement', { defaultValue: '学习包内容' }), icon: Archive, path: '/admin/learning-content' },
      { key: 'nqtr', label: t('admin.nqtrWorkshop', { defaultValue: '练习话题' }), icon: Palette, path: '/admin/nqtr' },
      { key: 'achievements', label: t('admin.achievementManagement', { defaultValue: '成就管理' }), icon: Award, path: '/admin/achievements' },
      { key: 'daily-sentences', label: t('admin.dailySentences', { defaultValue: '每日一句' }), icon: Quote, path: '/admin/daily-sentences' },
      { key: 'content-library', label: t('admin.contentLibrary', { defaultValue: '内容语料库' }), icon: Library, path: '/admin/content-library' },
      { key: 'dictionary', label: t('admin.dictionaryManagement', { defaultValue: '词典管理' }), icon: BookOpen, path: '/admin/dictionary' },
      { key: 'learning-packs', label: t('admin.learningPackManagement', { defaultValue: '学习包发布管理' }), icon: Archive, path: '/admin/learning-packs' },
    ]},
    { key: 'narrative-management', label: '剧情管理', icon: Castle, items: [
      { key: 'narrative', label: '剧情包内容', icon: ScrollText, path: '/admin/narrative' },
      { key: 'narrative-assets', label: '剧情共享资产', icon: Boxes, path: '/admin/narrative-assets' },
      { key: 'script-packs', label: '剧情包发布管理', icon: Clapperboard, path: '/admin/script-packs' },
    ]},
    { key: 'system', label: t('admin.systemSettings', { defaultValue: '系统设置' }), icon: Wrench, items: [
      { key: 'themes', label: t('admin.themeManagement', { defaultValue: '主题管理' }), icon: Palette, path: '/admin/themes' },
      { key: 'analytics', label: t('admin.analytics', { defaultValue: '数据统计' }), icon: BarChart3, path: '/admin/analytics' },
      { key: 'mobile-bundles', label: t('admin.otaBundles', { defaultValue: 'OTA 安装包' }), icon: Smartphone, path: '/admin/mobile-bundles' },
      { key: 'app-releases', label: '门户安装包', icon: Download, path: '/admin/app-releases' },
      { key: 'settings', label: t('admin.settings', { defaultValue: '系统设置' }), icon: Settings, path: '/admin/settings' },
      { key: 'offline-models', label: '离线模型管理', icon: Download, path: '/admin/offline-models' },
      { key: 'ai-models', label: '大模型管理', icon: Brain, path: '/admin/ai-models' },
      { key: 'tasks', label: '任务中心', icon: ListChecks, path: '/admin/tasks' },
      { key: 'file-assets', label: '资源库管理', icon: HardDrive, path: '/admin/file-assets' },
    ]},
  ]
  const menuGroups = isCreator
    ? allMenuGroups
        .filter((group) => group.key === 'content' || group.key === 'narrative-management')
        .map((group) => ({ ...group, items: group.items.filter((item) => CREATOR_MENU_KEYS.has(item.key)) }))
    : allMenuGroups

  // 根据当前路由自动展开所属分组
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => {
    const active = new Set<string>()
    for (const group of menuGroups) {
      if (group.items.some((item) => currentPath === item.path || currentPath.startsWith(item.path + '/'))) {
        active.add(group.key)
      }
    }
    return active
  })

  // 路由变化时重新计算展开状态
  useEffect(() => {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      for (const group of menuGroups) {
        const hasActive = group.items.some((item) => currentPath === item.path || currentPath.startsWith(item.path + '/'))
        if (hasActive) {
          next.add(group.key)
        }
      }
      return next
    })
  }, [currentPath])

  const toggleGroup = (key: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })
  }

  const isItemActive = (path: string) => currentPath === path || currentPath.startsWith(path + '/')

  const pendingBadge = (count: number, className?: string) => (
    count > 0 ? (
      <span
        className={cn(
          'flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-none text-destructive-foreground tabular-nums',
          className,
        )}
      >
        {count > 99 ? '99+' : count}
      </span>
    ) : null
  )

  // ── 折叠模式：仅显示分组图标 ──
  if (collapsed) {
    return (
      <div className="flex h-full flex-col">
        <nav className="flex-1 space-y-3 overflow-y-auto p-2">
          {menuGroups.map((group) => {
            const GroupIcon = group.icon
            const hasActiveChild = group.items.some((item) => isItemActive(item.path))

            return (
              <div
                key={group.key}
                className="flex justify-center"
                title={group.key === 'users' && pendingFeedbackCount > 0
                  ? `${group.label} · ${pendingFeedbackCount} 条待处理反馈`
                  : group.label}
              >
                <div className="relative">
                  <div
                    className={cn(
                      'flex h-9 w-9 items-center justify-center rounded-lg transition-colors',
                      hasActiveChild
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                    )}
                  >
                    <GroupIcon className="size-[18px]" />
                  </div>
                  {group.key === 'users' && pendingBadge(pendingFeedbackCount, 'absolute -right-1 -top-1')}
                </div>
              </div>
            )
          })}
        </nav>

        {/* 底部：展开侧边栏 */}
        <div className="border-t border-border/40 p-2">
          <button
            type="button"
            onClick={onToggleCollapse}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            title="展开菜单"
          >
            <PanelLeftOpen className="size-[18px]" />
          </button>
        </div>
      </div>
    )
  }

  // ── 展开模式：完整菜单 ──
  return (
    <div className="flex h-full flex-col">
      {/* 导航菜单 */}
      <nav className="flex-1 space-y-1 overflow-y-auto p-2">
        {menuGroups.map((group) => {
          const expanded = expandedGroups.has(group.key)
          const GroupIcon = group.icon
          const hasActiveChild = group.items.some((item) => isItemActive(item.path))

          return (
            <div key={group.key} className="space-y-0.5">
              {/* 分组标题 — 可点击展开/折叠 */}
              <button
                type="button"
                onClick={() => toggleGroup(group.key)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-lg px-2 py-2 text-xs font-semibold uppercase tracking-wider transition-colors',
                  hasActiveChild
                    ? 'text-foreground'
                    : 'text-muted-foreground/60 hover:text-muted-foreground',
                )}
              >
                <GroupIcon className="h-3.5 w-3.5 flex-shrink-0" />
                <span className="flex-1 text-left">{group.label}</span>
                {group.key === 'users' && !expanded && pendingBadge(pendingFeedbackCount)}
                <ChevronDown
                  className={cn(
                    'h-3.5 w-3.5 flex-shrink-0 transition-transform duration-200',
                    expanded && 'rotate-180',
                  )}
                />
              </button>

              {/* 分组下的菜单项 */}
              <div
                className={cn(
                  'overflow-hidden transition-all duration-200',
                  expanded ? 'max-h-[600px] opacity-100' : 'max-h-0 opacity-0',
                )}
              >
                <div className="space-y-0.5 pb-1 pl-1">
                  {group.items.map((item) => {
                    const active = isItemActive(item.path)
                    const Icon = item.icon

                    return (
                      <Link
                        key={item.key}
                        to={item.soon ? '#' : item.path}
                        onClick={(e) => {
                          if (item.soon) e.preventDefault()
                          onClose?.()
                        }}
                        className={cn(
                          'group flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-all',
                          active
                            ? 'bg-primary text-primary-foreground font-medium'
                            : item.soon
                              ? 'text-muted-foreground/40 cursor-not-allowed'
                              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                        )}
                      >
                        <Icon
                          className={cn(
                            'h-3.5 w-3.5 flex-shrink-0',
                            active && 'text-primary-foreground',
                          )}
                        />
                        <span className="flex-1 truncate">{item.label}</span>
                        {item.key === 'feedbacks' && pendingBadge(pendingFeedbackCount)}
                        {item.soon && (
                          <span className="flex-shrink-0 rounded-full border border-border/60 bg-muted/50 px-1.5 py-0.5 text-[9px] text-muted-foreground">
                            即将推出
                          </span>
                        )}
                        {active && (
                          <ChevronRight className="h-3 w-3 flex-shrink-0 text-primary-foreground/60" />
                        )}
                      </Link>
                    )
                  })}
                </div>
              </div>
            </div>
          )
        })}
      </nav>

      {/* 底部：折叠菜单 */}
      <div className="border-t border-border/40 p-3">
        <button
          type="button"
          onClick={onToggleCollapse}
          className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <PanelLeftClose className="size-4" />
          折叠菜单
        </button>
      </div>
    </div>
  )
}
