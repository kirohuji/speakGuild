import { useCallback, useEffect, useMemo, useState } from 'react';
import { Archive, Check, ChevronRight, Download, FileArchive, Loader2, PackagePlus, Power, RefreshCw, Send, Trash2, Upload, X } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectItem } from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FileUploadField } from '@/features/admin/components/file-upload-field';
import { AdminPagination, getPageItems } from '@/features/admin/components/admin-pagination';
import { readQueryInt, readQueryText, useAdminQueryPatch } from '@/features/admin/lib/admin-query';
import {
  learningPackAdminApi,
  type LearningPackItem,
  type LearningPackSceneOption,
  type LearningPackStatus,
  type LearningPackType,
} from '../api-learning-packs';
import { listSceneCategories, type SceneCategory } from '../api-content-admin';
import { contentExperienceAdminApi, type PackageGroup } from '../api-content-experiences';
import { cn } from '@/lib/cn';
import { useAuth } from '@/providers/auth-provider';
import { contentReviewApi } from '../api-content-reviews';

function fmtSize(bytes?: number | null) {
  if (!bytes) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function fmtDate(value?: string | null) {
  if (!value) return '-';
  return new Date(value).toLocaleString('zh-CN');
}

function statusVariant(status: LearningPackStatus): 'default' | 'secondary' | 'destructive' | 'outline' {
  if (status === 'published') return 'default';
  if (status === 'failed') return 'destructive';
  if (status === 'building') return 'secondary';
  return 'outline';
}

function statusLabel(status: LearningPackStatus) {
  return { draft: '草稿', building: '生成中', published: '已发布', failed: '失败' }[status];
}

function packageTypeLabel(type?: LearningPackType | string) {
  if (type === 'exam') return '考试备考';
  if (type === 'story') return '轻量剧情';
  if (type === 'nqtr') return 'NQTR 互动';
  if (type === 'course') return '专项提升';
  if (type === 'foundation') return '基础学习';
  return '日常应用';
}

function isScriptPackType(type?: string | null) {
  return type === 'story' || type === 'nqtr';
}

const PACKAGE_TYPE_FILTERS: Array<{ id: LearningPackType; label: string }> = [
  { id: 'foundation', label: '基础学习' },
  { id: 'daily', label: '日常应用' },
  { id: 'course', label: '专项提升' },
  { id: 'exam', label: '考试备考' },
];

const SCRIPT_TYPE_FILTERS: Array<{ id: 'all' | 'story' | 'nqtr'; label: string }> = [
  { id: 'all', label: '全部剧本' },
  { id: 'story', label: '轻量剧情' },
  { id: 'nqtr', label: 'NQTR 互动' },
];

function saveBlob(buffer: ArrayBuffer, filename: string) {
  const blob = new Blob([buffer], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

interface AdminLearningPacksPageProps {
  mode?: 'learning' | 'script';
}

export function AdminLearningPacksPage({ mode = 'learning' }: AdminLearningPacksPageProps) {
  const { session } = useAuth();
  const isCreator = session?.user?.role === 'creator';
  const isAdmin = session?.user?.role === 'admin';
  const isScriptMode = mode === 'script';
  const entityLabel = isScriptMode ? '剧本包' : '学习包';
  const unitLabel = isScriptMode ? '剧本' : '学习单元';
  const [packs, setPacks] = useState<LearningPackItem[]>([]);
  const [scenes, setScenes] = useState<LearningPackSceneOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [mutatingId, setMutatingId] = useState<string | null>(null);
  const [pendingReviewSceneIds, setPendingReviewSceneIds] = useState<Set<string>>(new Set());

  // ── List filters ──
  const { searchParams, updateQuery } = useAdminQueryPatch();
  const packageTypeFilter = readQueryText(searchParams.get('packageType'), 'all');
  const categoryFilter = readQueryText(searchParams.get('categoryId'), 'all');
  const groupFilter = readQueryText(searchParams.get('group'), 'all');
  const publishFilter = searchParams.get('publish') === 'published' ? 'published' as const : 'all' as const;
  const [groups, setGroups] = useState<PackageGroup[]>([]);
  const [categories, setCategories] = useState<SceneCategory[]>([]);

  // ── Pagination (场景组列表分页) ──
  const page = readQueryInt(searchParams.get('page'), 1);
  const pageSize = readQueryInt(searchParams.get('pageSize'), 15);

  // ── Expand/collapse ──
  const [expandedScenes, setExpandedScenes] = useState<Set<string>>(new Set());

  // ── Create dialog ──
  const [createOpen, setCreateOpen] = useState(false);
  const [createSceneId, setCreateSceneId] = useState('');
  const [createVersion, setCreateVersion] = useState('');
  const [createTitle, setCreateTitle] = useState('');
  const [generating, setGenerating] = useState(false);
  // Dialog filters
  const [dialogPackageType, setDialogPackageType] = useState<string>(isScriptMode ? 'all' : 'daily');
  const [dialogCategoryId, setDialogCategoryId] = useState<string>('all');
  const [dialogCategories, setDialogCategories] = useState<SceneCategory[]>([]);

  // ── Upload dialog ──
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadSceneId, setUploadSceneId] = useState('');
  const [uploadVersion, setUploadVersion] = useState('');
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadAssetId, setUploadAssetId] = useState('');
  const [uploading, setUploading] = useState(false);

  const selectedUploadScene = useMemo(
    () => scenes.find((s) => s.id === uploadSceneId) ?? null,
    [uploadSceneId, scenes],
  );

  // ── Group packs by scene ──
  const groupedPacks = useMemo(() => {
    const map = new Map<string, { scene: LearningPackSceneOption; versions: LearningPackItem[] }>();
    for (const scene of scenes) {
      map.set(scene.id, { scene, versions: [] });
    }
    for (const pack of packs) {
      const sid = pack.sceneId;
      if (!map.has(sid)) {
        map.set(sid, {
          scene: pack.scene ?? { id: sid, title: pack.title || sid, location: '', packageType: pack.type },
          versions: [],
        });
      }
      map.get(sid)!.versions.push(pack);
    }
    // Sort versions by version desc
    for (const entry of map.values()) {
      entry.versions.sort((a, b) => b.version - a.version);
    }
    return Array.from(map.values());
  }, [packs, scenes]);

  // 按所属系列、发布状态过滤场景组
  const filteredGroupedPacks = useMemo(() => {
    let entries = groupedPacks;
    if (groupFilter !== 'all') {
      const memberIds = new Set(
        (groups.find((g) => g.id === groupFilter)?.items ?? []).map((item) => item.sceneId),
      );
      entries = entries.filter((entry) => memberIds.has(entry.scene.id));
    }
    if (publishFilter === 'published') {
      entries = entries.filter((entry) => entry.versions.some((pack) => pack.status === 'published'));
    }
    return entries;
  }, [groupedPacks, groups, groupFilter, publishFilter]);

  const availableGroups = useMemo(() => {
    const sceneIds = new Set(groupedPacks.map((entry) => entry.scene.id));
    return groups.filter((group) => group.items?.some((item) => sceneIds.has(item.sceneId)));
  }, [groups, groupedPacks]);

  const pageItems = useMemo(
    () => getPageItems(filteredGroupedPacks, page, pageSize),
    [filteredGroupedPacks, page, pageSize],
  );

  const toggleExpand = (sceneId: string) => {
    setExpandedScenes((prev) => {
      const next = new Set(prev);
      if (next.has(sceneId)) next.delete(sceneId);
      else next.add(sceneId);
      return next;
    });
  };

  const upsertPack = useCallback((pack: LearningPackItem) => {
    setPacks((prev) => {
      const index = prev.findIndex((item) => item.id === pack.id);
      if (index < 0) return [pack, ...prev];
      const next = [...prev];
      next[index] = { ...next[index], ...pack };
      return next;
    });
  }, []);

  // ── Load data ──
  const load = useCallback(async (options?: { silent?: boolean }) => {
    if (!options?.silent) setLoading(true);
    try {
      const listParams: any = { pageSize: 200 };
      if (isScriptMode) {
        listParams.packageType = packageTypeFilter === 'all' ? 'story,nqtr' : packageTypeFilter;
      } else if (packageTypeFilter !== 'all') {
        listParams.packageType = packageTypeFilter;
      } else {
        listParams.excludePackageType = 'story';
      }
      if (categoryFilter !== 'all') listParams.categoryId = categoryFilter;

      const [packResult, sceneResult, groupResult] = await Promise.all([
        learningPackAdminApi.list(listParams),
        learningPackAdminApi.scenes(),
        contentExperienceAdminApi.listGroups().catch(() => [] as PackageGroup[]),
      ]);
      if (isCreator) {
        const reviews = await contentReviewApi.list({ status: 'pending', page: 1, pageSize: 100 }).catch(() => null);
        setPendingReviewSceneIds(new Set(reviews?.items.map((item) => item.sceneId) ?? []));
      }
      setPacks(packResult.list);
      setGroups(groupResult);
      const visibleScenes = sceneResult.filter((scene) =>
        (isScriptMode ? isScriptPackType(scene.packageType) : !isScriptPackType(scene.packageType))
        && (packageTypeFilter === 'all' || scene.packageType === packageTypeFilter)
        && (categoryFilter === 'all' || scene.categoryId === categoryFilter),
      );
      setScenes(visibleScenes);
      setUploadSceneId((current) => (
        visibleScenes.some((scene) => scene.id === current) ? current : visibleScenes[0]?.id || ''
      ));
    } catch {
      toast.error(`加载${entityLabel}失败`);
    } finally {
      if (!options?.silent) setLoading(false);
    }
  }, [packageTypeFilter, categoryFilter, isScriptMode, entityLabel, isCreator]);

  useEffect(() => { void load(); }, [load]);

  // ── Cascading filters ──
  useEffect(() => {
    const categoryPackageType = isScriptMode
      ? (packageTypeFilter === 'all' ? undefined : packageTypeFilter)
      : (packageTypeFilter !== 'all' ? packageTypeFilter : undefined)
    // 剧本线「全部」时合并 story + nqtr 主题；学习包「全部」仍走后端默认排除剧本线。
    if (isScriptMode && packageTypeFilter === 'all') {
      void Promise.all([
        listSceneCategories('story' as any).catch(() => [] as SceneCategory[]),
        listSceneCategories('nqtr' as any).catch(() => [] as SceneCategory[]),
      ]).then(([storyCats, nqtrCats]) => {
        const merged = new Map<string, SceneCategory>()
        for (const item of [...storyCats, ...nqtrCats]) merged.set(item.id, item)
        setCategories([...merged.values()])
      })
      return
    }
    listSceneCategories(categoryPackageType as any)
      .then(setCategories).catch(() => {});
  }, [packageTypeFilter, isScriptMode]);
  useEffect(() => {
    if (categoryFilter !== 'all' && categories.length > 0 && !categories.some((c) => c.id === categoryFilter))
      updateQuery({ categoryId: 'all', page: 1 }, { packageType: 'all', categoryId: 'all', group: 'all', publish: 'all', pageSize: '15' });
  }, [categories, categoryFilter, updateQuery]);
  useEffect(() => {
    if (groupFilter !== 'all' && !availableGroups.some((group) => group.id === groupFilter)) {
      updateQuery({ group: 'all', page: 1 }, { packageType: 'all', categoryId: 'all', group: 'all', publish: 'all', pageSize: '15' });
    }
  }, [availableGroups, groupFilter, updateQuery]);

  // Dialog cascading
  useEffect(() => {
    if (isScriptMode && dialogPackageType === 'all') {
      void Promise.all([
        listSceneCategories('story' as any).catch(() => [] as SceneCategory[]),
        listSceneCategories('nqtr' as any).catch(() => [] as SceneCategory[]),
      ]).then(([storyCats, nqtrCats]) => {
        const merged = new Map<string, SceneCategory>()
        for (const item of [...storyCats, ...nqtrCats]) merged.set(item.id, item)
        setDialogCategories([...merged.values()])
      })
      return
    }
    listSceneCategories(
      isScriptMode
        ? (dialogPackageType as any)
        : dialogPackageType !== 'all' ? dialogPackageType as any : undefined,
    ).then(setDialogCategories).catch(() => {});
  }, [dialogPackageType, isScriptMode]);
  useEffect(() => { setDialogCategoryId('all'); }, [dialogPackageType]);

  // Filtered scenes for dialog
  const dialogScenes = useMemo(() => {
    return scenes.filter((s) => {
      if (dialogPackageType !== 'all' && s.packageType !== dialogPackageType) return false;
      if (dialogCategoryId !== 'all' && s.categoryId !== dialogCategoryId) return false;
      return true;
    });
  }, [scenes, dialogPackageType, dialogCategoryId]);

  const selectedCreateScene = useMemo(
    () => dialogScenes.find((s) => s.id === createSceneId) ?? null,
    [createSceneId, dialogScenes],
  );

  const openCreateDialog = () => {
    setCreateVersion('');
    setCreateTitle('');
    setDialogPackageType(isScriptMode ? (packageTypeFilter === 'all' ? 'all' : packageTypeFilter) : packageTypeFilter !== 'all' ? packageTypeFilter : 'daily');
    // Init first scene
    const filtered = scenes.filter((s) =>
      (packageTypeFilter !== 'all' ? s.packageType === packageTypeFilter : true)
    );
    setCreateSceneId(filtered[0]?.id ?? '');
    setCreateOpen(true);
  };

  // ── Actions ──
  const generate = async () => {
    if (!createSceneId || generating) return;
    setGenerating(true);
    try {
      const created = await learningPackAdminApi.generate({
        sceneId: createSceneId,
        version: createVersion ? Number(createVersion) : undefined,
        title: createTitle || undefined,
        publish: false,
      });
      setCreateVersion('');
      setCreateTitle('');
      toast.success(`${entityLabel}版本已生成，请确认后发布`);
      upsertPack(created);
      setExpandedScenes((prev) => new Set(prev).add(createSceneId));
    } catch (error: any) {
      toast.error(error?.message || `生成${entityLabel}失败`);
      void load({ silent: true });
    } finally {
      setGenerating(false);
    }
  };

  const generateForScene = async (sceneId: string) => {
    setMutatingId(sceneId);
    try {
      if (isCreator) {
        await contentReviewApi.submit({
          sceneId,
          kind: isScriptMode ? 'narrative_package' : 'learning_package',
        });
        setPendingReviewSceneIds((prev) => new Set(prev).add(sceneId));
        toast.success('已提交管理员审核');
      } else {
        const created = await learningPackAdminApi.generate({ sceneId, publish: false });
        upsertPack(created);
        setExpandedScenes((prev) => new Set(prev).add(sceneId));
        toast.success(`最新版${entityLabel}已生成，请确认后发布`);
      }
    } catch (error: any) {
      toast.error(error?.message || '生成失败');
      void load({ silent: true });
    } finally {
      setMutatingId(null);
    }
  };

  const upload = async () => {
    if (!uploadSceneId || !uploadAssetId || uploading) return;
    setUploading(true);
    try {
      const created = await learningPackAdminApi.upload({
        sceneId: uploadSceneId,
        assetId: uploadAssetId,
        version: uploadVersion ? Number(uploadVersion) : undefined,
        title: uploadTitle || undefined,
        publish: false,
      });
      setUploadVersion('');
      setUploadTitle('');
      setUploadAssetId('');
      setUploadOpen(false);
      toast.success(`${entityLabel}版本已上传，请确认后发布`);
      upsertPack(created);
    } catch (error: any) {
      toast.error(error?.message || `上传${entityLabel}失败`);
      void load({ silent: true });
    } finally {
      setUploading(false);
    }
  };

  const publish = async (pack: LearningPackItem) => {
    setMutatingId(pack.id);
    try {
      const published = await learningPackAdminApi.publish(pack.id);
      setPacks((prev) => prev.map((item) => {
        if (item.sceneId !== published.sceneId) return item;
        if (item.id === published.id) return { ...item, ...published };
        if (item.status === 'published') return { ...item, status: 'draft', publishedAt: null };
        return item;
      }));
      toast.success(`v${pack.version} 已发布，原发布版本已自动下架`);
    } catch (error: any) {
      toast.error(error?.message || '发布失败');
    } finally {
      setMutatingId(null);
    }
  };

  const unpublish = async (scene: LearningPackSceneOption, publishedPack: LearningPackItem) => {
    if (!window.confirm(`下架「${scene.title}」当前发布的 v${publishedPack.version}？下架后移动端学习商店将不再显示。`)) return;
    setMutatingId(scene.id);
    try {
      await learningPackAdminApi.unpublishScene(scene.id);
      setPacks((prev) => prev.map((item) => (
        item.sceneId === scene.id && item.status === 'published'
          ? { ...item, status: 'draft', publishedAt: null }
          : item
      )));
      toast.success('已下架，移动端学习商店将不再显示');
    } catch (error: any) {
      toast.error(error?.message || '下架失败');
    } finally {
      setMutatingId(null);
    }
  };

  const exportPack = async (pack: LearningPackItem) => {
    setMutatingId(pack.id);
    try {
      const buffer = await learningPackAdminApi.download(pack.id);
      saveBlob(buffer, pack.fileAsset?.filename ?? `${pack.sceneId}-v${pack.version}.zip`);
    } catch (error: any) {
      toast.error(error?.message || '导出失败');
    } finally {
      setMutatingId(null);
    }
  };

  const remove = async (pack: LearningPackItem) => {
    if (!window.confirm(`删除${entityLabel}「${pack.title}」？`)) return;
    setMutatingId(pack.id);
    try {
      await learningPackAdminApi.remove(pack.id);
      setPacks((prev) => prev.filter((item) => item.id !== pack.id));
      toast.success('已删除');
    } catch (error: any) {
      toast.error(error?.message || '删除失败');
    } finally {
      setMutatingId(null);
    }
  };

  return (
    <div className="space-y-6 p-6">
      {/* Header */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{entityLabel}管理</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            按{unitLabel}管理离线包版本，支持生成、上传、发布和导出。
          </p>
        </div>
        <div className="flex items-center gap-2">
          {!isCreator && <Button variant="outline" className="gap-2" onClick={() => setUploadOpen(true)}>
            <Upload className="size-4" />
            上传 zip
          </Button>}
          {!isCreator && <Button className="gap-2" onClick={openCreateDialog}>
            <PackagePlus className="size-4" />
            新建{entityLabel}
          </Button>}
          <Button variant="outline" className="gap-2" onClick={() => void load()} disabled={loading}>
            <RefreshCw className="size-4" />
            刷新
          </Button>
        </div>
      </div>

      {/* Filters */}
      <div className="admin-filters flex flex-wrap items-end gap-3">
        <div className="flex min-w-[140px] flex-col gap-1">
          <Select
            value={packageTypeFilter}
            onChange={(e) => {
              updateQuery({
                packageType: (e.target as HTMLSelectElement).value,
                categoryId: 'all',
                group: 'all',
                page: 1,
              }, { packageType: 'all', categoryId: 'all', group: 'all', publish: 'all', pageSize: '15' });
            }}
          >
            {isScriptMode ? (
              SCRIPT_TYPE_FILTERS.map((item) => (
                <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>
              ))
            ) : (
              <>
                <SelectItem value="all">全部类型</SelectItem>
                {PACKAGE_TYPE_FILTERS.map((item) => (
                  <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>
                ))}
              </>
            )}
          </Select>
        </div>
        <div className="flex min-w-[200px] flex-1 flex-col gap-1">
          <Select
            value={categoryFilter}
            disabled={categories.length === 0}
            onChange={(e) => updateQuery({ categoryId: (e.target as HTMLSelectElement).value, page: 1 }, { packageType: 'all', categoryId: 'all', group: 'all', publish: 'all', pageSize: '15' })}
          >
            <SelectItem value="all">全部主题</SelectItem>
            {categories.map((c) => (
              <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
            ))}
          </Select>
        </div>
        <div className="flex min-w-[180px] flex-1 flex-col gap-1">
          <Select
            value={groupFilter}
            disabled={availableGroups.length === 0}
            aria-label="按所属系列筛选"
            onChange={(e) => updateQuery({ group: (e.target as HTMLSelectElement).value, page: 1 }, { packageType: 'all', categoryId: 'all', group: 'all', publish: 'all', pageSize: '15' })}
          >
            <SelectItem value="all">{availableGroups.length === 0 ? '当前筛选下没有系列' : '全部系列'}</SelectItem>
            {availableGroups.map((g) => (
              <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>
            ))}
          </Select>
        </div>
        <div className="flex min-w-[140px] flex-col gap-1">
          <Select
            value={publishFilter}
            aria-label="按发布状态筛选"
            onChange={(e) => updateQuery({ publish: (e.target as HTMLSelectElement).value, page: 1 }, { packageType: 'all', categoryId: 'all', group: 'all', publish: 'all', pageSize: '15' })}
          >
            <SelectItem value="all">全部状态</SelectItem>
            <SelectItem value="published">仅已发布</SelectItem>
          </Select>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label="清除筛选"
          title="清除筛选"
          disabled={packageTypeFilter === 'all' && categoryFilter === 'all' && groupFilter === 'all' && publishFilter === 'all'}
          onClick={() => {
            updateQuery({
              packageType: 'all',
              categoryId: 'all',
              group: 'all',
              publish: 'all',
              page: 1,
            }, { packageType: 'all', categoryId: 'all', group: 'all', publish: 'all', pageSize: '15' });
          }}
        >
          <X className="size-4" />
        </Button>
        <span className="pb-2 text-sm text-muted-foreground">共 {filteredGroupedPacks.length} 个{unitLabel}</span>
      </div>

      {/* Table grouped by scene */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Archive className="size-4" />
            {entityLabel}列表
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <div className="py-16 text-center text-sm text-muted-foreground">加载中...</div>
          ) : groupedPacks.length === 0 ? (
            <div className="py-16 text-center text-sm text-muted-foreground">
              暂无{entityLabel}，点击「新建{entityLabel}」开始。
            </div>
          ) : pageItems.length === 0 ? (
            <div className="py-16 text-center text-sm text-muted-foreground">
              当前筛选条件下没有{unitLabel}。
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b text-left text-xs text-muted-foreground bg-muted/30">
                  <tr>
                    <th className="py-3 pl-4 pr-2 w-8" />
                    <th className="py-3 pr-4 font-medium">{unitLabel}</th>
                    <th className="py-3 pr-4 font-medium">类型</th>
                    <th className="py-3 pr-4 font-medium">最新版本</th>
                    <th className="py-3 pr-4 font-medium">版本数</th>
                    <th className="py-3 pr-4 font-medium">最新发布时间</th>
                    <th className="py-3 pr-4 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map(({ scene, versions }) => {
                    const latest = versions[0];
                    const publishedPack = versions.find((pack) => pack.status === 'published');
                    const isExpanded = expandedScenes.has(scene.id);
                    const hasContentUpdate = Boolean(
                      latest
                      && scene.contentUpdatedAt
                      && new Date(scene.contentUpdatedAt).getTime() > new Date(latest.updatedAt).getTime(),
                    );
                    return (
                      <>
                        {/* Main row */}
                        <tr
                          key={scene.id}
                          className="border-b cursor-pointer hover:bg-muted/30 transition-colors"
                          onClick={() => toggleExpand(scene.id)}
                        >
                          <td className="py-3 pl-4 pr-2">
                            <ChevronRight className={cn('size-4 text-muted-foreground transition-transform', isExpanded && 'rotate-90')} />
                          </td>
                          <td className="py-3 pr-4">
                            <div className="flex flex-wrap items-center gap-2">
                              <div className="font-medium">{scene.title}</div>
                              {!latest ? (
                                <Badge variant="secondary" className="text-[10px]">尚未生成</Badge>
                              ) : publishedPack ? (
                                <Badge variant="default" className="text-[10px]">v{publishedPack.version} 发布中</Badge>
                              ) : (
                                <Badge variant="secondary" className="text-[10px]">未上架</Badge>
                              )}
                              {hasContentUpdate && (
                                <Badge variant="outline" className="border-amber-500/40 text-[10px] text-amber-600">内容有更新</Badge>
                              )}
                            </div>
                            {isAdmin && scene.owner && <div className="text-xs text-muted-foreground">创作者：{scene.owner.name || scene.owner.email}</div>}
                            <div className="text-xs text-muted-foreground">
                              {isScriptMode
                                ? scene.packageType === 'nqtr'
                                  ? `${scene.episodeCount ?? 0} 个互动章节`
                                  : `${scene.readyEpisodeCount ?? 0}/${scene.episodeCount ?? 0} 个章节已完成剧本`
                                : scene.id}
                            </div>
                          </td>
                          <td className="py-3 pr-4">
                            <Badge variant="outline" className="text-[10px]">{packageTypeLabel(scene.packageType ?? latest?.type)}</Badge>
                          </td>
                          <td className="py-3 pr-4">
                            {latest ? (
                              <span className="font-mono text-xs">v{latest.version}</span>
                            ) : (
                              <span className="text-xs text-muted-foreground">-</span>
                            )}
                          </td>
                          <td className="py-3 pr-4 text-xs text-muted-foreground">{versions.length}</td>
                          <td className="py-3 pr-4 text-xs text-muted-foreground">{fmtDate(publishedPack?.publishedAt)}</td>
                          <td className="py-3 pr-4">
                            <div className="flex justify-end gap-2" onClick={(e) => e.stopPropagation()}>
                              <Button
                                size="sm"
                                variant="outline"
                                className="gap-1 h-7 text-[11px]"
                                disabled={mutatingId === scene.id || pendingReviewSceneIds.has(scene.id)}
                                onClick={() => generateForScene(scene.id)}
                              >
                                {mutatingId === scene.id ? <Loader2 className="size-3 animate-spin" /> : <PackagePlus className="size-3" />}
                                {pendingReviewSceneIds.has(scene.id)
                                  ? '审核中'
                                  : isCreator
                                    ? (latest ? '提交新版审核' : '提交首版审核')
                                    : (latest ? '生成最新版' : '生成首版')}
                              </Button>
                              {!isCreator && publishedPack && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="gap-1 h-7 text-[11px] text-destructive hover:text-destructive"
                                  disabled={mutatingId === scene.id}
                                  onClick={() => void unpublish(scene, publishedPack)}
                                >
                                  {mutatingId === scene.id ? <Loader2 className="size-3 animate-spin" /> : <Power className="size-3" />}
                                  下架
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {/* Expanded sub-rows */}
                        {isExpanded && versions.map((pack) => (
                          <tr key={pack.id} className="border-b bg-muted/10">
                            <td />
                            <td className="py-2 pr-4 pl-10" colSpan={2}>
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-xs">v{pack.version}</span>
                                <Badge variant={statusVariant(pack.status)} className="text-[10px]">{statusLabel(pack.status)}</Badge>
                              </div>
                              {pack.buildLog && (
                                <div className="mt-0.5 max-w-md truncate text-[10px] text-muted-foreground">{pack.buildLog}</div>
                              )}
                            </td>
                            <td className="py-2 pr-4">
                              <div className="flex max-w-[200px] items-center gap-1.5 text-xs text-muted-foreground">
                                <FileArchive className="size-3 shrink-0" />
                                <span className="truncate">{pack.fileAsset?.filename ?? '-'}</span>
                              </div>
                            </td>
                            <td className="py-2 pr-4 text-xs text-muted-foreground">{fmtSize(pack.zipSize ?? pack.fileAsset?.size)}</td>
                            <td className="py-2 pr-4 text-xs text-muted-foreground">{fmtDate(pack.publishedAt)}</td>
                            <td className="py-2 pr-4">
                              <div className="flex justify-end gap-1.5">
                                <Button
                                  size="sm" variant="outline" className="h-6 text-[10px] gap-0.5"
                                  disabled={mutatingId === pack.id || !pack.fileAssetId}
                                  onClick={() => void exportPack(pack)}
                                >
                                  <Download className="size-2.5" />导出
                                </Button>
                                {!isCreator && <Button size="sm" variant="ghost" className="h-6 text-[10px] gap-0.5 text-destructive hover:text-destructive"
                                  disabled={mutatingId === pack.id} onClick={() => void remove(pack)}>
                                  <Trash2 className="size-2.5" />删除
                                </Button>}
                                {!isCreator && (
                                  <Button
                                    size="sm"
                                    variant={pack.status === 'published' ? 'secondary' : 'outline'}
                                    className="h-6 text-[10px] gap-0.5"
                                    disabled={mutatingId === pack.id || pack.status === 'published' || !pack.fileAssetId}
                                    onClick={() => void publish(pack)}
                                  >
                                    {pack.status === 'published' ? <Check className="size-2.5" /> : <Send className="size-2.5" />}
                                    {pack.status === 'published' ? '发布中' : '发布'}
                                  </Button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {filteredGroupedPacks.length > 0 && (
            <AdminPagination
              total={filteredGroupedPacks.length}
              page={page}
              pageSize={pageSize}
              onPageChange={(nextPage) => updateQuery({ page: nextPage }, { packageType: 'all', categoryId: 'all', group: 'all', publish: 'all', pageSize: '15' })}
              onPageSizeChange={(size) => updateQuery({ pageSize: size, page: 1 }, { packageType: 'all', categoryId: 'all', group: 'all', publish: 'all', pageSize: '15' })}
            />
          )}
        </CardContent>
      </Card>

      {/* Create Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>新建{entityLabel}</DialogTitle>
            <DialogDescription>选择一个{unitLabel}生成离线版本；生成后由你确认发布，不会影响当前线上版本。</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label>一级分类</Label>
                <Select value={dialogPackageType} onChange={(e) => setDialogPackageType((e.target as HTMLSelectElement).value)}>
                  {isScriptMode ? (
                    SCRIPT_TYPE_FILTERS.map((item) => (
                      <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>
                    ))
                  ) : (
                    <>
                      <SelectItem value="all">全部一级分类</SelectItem>
                      {PACKAGE_TYPE_FILTERS.map((item) => (
                        <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>
                      ))}
                    </>
                  )}
                </Select>
              </div>
              <div className="space-y-2">
                <Label>二级分类</Label>
                <Select value={dialogCategoryId} onChange={(e) => setDialogCategoryId((e.target as HTMLSelectElement).value)}>
                  <SelectItem value="all">全部二级分类</SelectItem>
                  {dialogCategories.map((c) => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label>{unitLabel}</Label>
              <select
                value={createSceneId}
                onChange={(e) => setCreateSceneId(e.target.value)}
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                {dialogScenes.map((s) => (
                  <option key={s.id} value={s.id}>
                    [{packageTypeLabel(s.packageType)}] {s.title} - {s.location}
                  </option>
                ))}
              </select>
              {dialogScenes.length === 0 && (
                <p className="text-xs text-muted-foreground">当前筛选条件下没有{unitLabel}。</p>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label>版本号</Label>
                <Input value={createVersion} onChange={(e) => setCreateVersion(e.target.value)} placeholder="自动递增" />
              </div>
              <div className="space-y-2">
                <Label>标题</Label>
                <Input
                  value={createTitle}
                  onChange={(e) => setCreateTitle(e.target.value)}
                  placeholder={selectedCreateScene ? `${selectedCreateScene.title} 离线包` : '可选'}
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>取消</Button>
            <Button className="gap-2" onClick={generate} disabled={!createSceneId || generating}>
              {generating ? <Loader2 className="size-4 animate-spin" /> : <PackagePlus className="size-4" />}
              生成草稿版本
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Upload Dialog */}
      <Dialog open={uploadOpen} onOpenChange={setUploadOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>上传 zip 新建{entityLabel}</DialogTitle>
            <DialogDescription>上传已打好的{entityLabel} zip，并绑定到一个{unitLabel}版本。</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            <div className="space-y-2">
              <Label>{unitLabel}</Label>
              <select
                value={uploadSceneId}
                onChange={(event) => setUploadSceneId(event.target.value)}
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                {scenes.map((scene) => (
                  <option key={scene.id} value={scene.id}>
                    [{packageTypeLabel(scene.packageType)}] {scene.title}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>版本号</Label>
                <Input value={uploadVersion} onChange={(event) => setUploadVersion(event.target.value)} placeholder="自动递增" />
              </div>
              <div className="space-y-2">
                <Label>标题</Label>
                <Input
                  value={uploadTitle}
                  onChange={(event) => setUploadTitle(event.target.value)}
                  placeholder={selectedUploadScene ? `${selectedUploadScene.title} 离线包` : '可选'}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label>zip 文件</Label>
              <FileUploadField
                accept=".zip,application/zip"
                group="learning_pack"
                uploadLabel="上传 zip"
                placeholder={`点击上传或拖拽${entityLabel} zip 到这里`}
                onChange={(url) => { if (!url) setUploadAssetId(''); }}
                onUploaded={(_url, id) => setUploadAssetId(id)}
                className={uploadAssetId ? 'border-emerald-500/50' : ''}
              />
              {uploadAssetId && <p className="text-xs text-emerald-600">已上传：{uploadAssetId}</p>}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setUploadOpen(false)}>取消</Button>
            <Button className="gap-2" onClick={upload} disabled={!uploadSceneId || !uploadAssetId || uploading}>
              {uploading ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
              上传草稿版本
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
