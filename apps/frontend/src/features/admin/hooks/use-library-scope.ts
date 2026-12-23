import { useCallback, useEffect, useMemo, useState } from 'react'
import { contentExperienceAdminApi, type PackageGroup } from '../api-content-experiences'
import * as api from '../api-content-admin'
import type { LibraryPackageTypeFilter } from '../components/library-scope-bar'
import { useAdminQueryPatch } from '../lib/admin-query'

const LIBRARY_PACKAGE_TYPES = ['foundation', 'daily', 'course', 'exam'] as const

function readPackageType(value: string | null): LibraryPackageTypeFilter {
  return LIBRARY_PACKAGE_TYPES.includes(value as (typeof LIBRARY_PACKAGE_TYPES)[number])
    ? value as LibraryPackageTypeFilter
    : 'all'
}

export function useLibraryScope() {
  const { searchParams, updateQuery } = useAdminQueryPatch()
  const packageType = readPackageType(searchParams.get('type'))
  const categoryId = searchParams.get('category')
  const groupId = searchParams.get('group')
  const sceneId = searchParams.get('scene')
  const topicId = searchParams.get('topic')

  const [categories, setCategories] = useState<api.SceneCategory[]>([])
  const [groups, setGroups] = useState<PackageGroup[]>([])
  const [scenes, setScenes] = useState<api.Scene[]>([])
  const [topics, setTopics] = useState<api.TrainingTopic[]>([])
  const [topicsLoading, setTopicsLoading] = useState(false)
  const [topicsReady, setTopicsReady] = useState(false)
  const [listsReady, setListsReady] = useState(false)
  const [groupsReady, setGroupsReady] = useState(false)

  useEffect(() => {
    let cancelled = false
    setListsReady(false)
    Promise.all([
      api.listSceneCategories(packageType === 'all' ? undefined : packageType, 'story'),
      api.listScenes(categoryId ?? undefined, packageType === 'all' ? undefined : packageType, 'story'),
    ]).then(([nextCategories, nextScenes]) => {
      if (cancelled) return
      setCategories(nextCategories)
      setScenes(nextScenes)
    }).catch(() => {
      if (cancelled) return
      setCategories([])
      setScenes([])
    }).finally(() => {
      if (!cancelled) setListsReady(true)
    })
    return () => { cancelled = true }
  }, [packageType, categoryId])

  useEffect(() => {
    let cancelled = false
    contentExperienceAdminApi.listGroups()
      .then((items) => { if (!cancelled) setGroups(items) })
      .catch(() => { if (!cancelled) setGroups([]) })
      .finally(() => { if (!cancelled) setGroupsReady(true) })
    return () => { cancelled = true }
  }, [])

  const availableGroups = useMemo(() => {
    const sceneIds = new Set(scenes.map((scene) => scene.id))
    return groups.filter((group) => group.items?.some((item) => sceneIds.has(item.sceneId)))
  }, [groups, scenes])

  const visibleScenes = useMemo(() => {
    const filtered = groupId ? scenes.filter((scene) => scene.groupId === groupId) : scenes
    return [...filtered].sort((a, b) => a.title.localeCompare(b.title, 'zh'))
  }, [scenes, groupId])

  useEffect(() => {
    const rawType = searchParams.get('type')
    if (rawType && rawType !== 'all' && !LIBRARY_PACKAGE_TYPES.includes(rawType as (typeof LIBRARY_PACKAGE_TYPES)[number])) {
      updateQuery({ type: 'all' })
    }
  }, [searchParams, updateQuery])

  useEffect(() => {
    if (!listsReady || !groupsReady) return
    const patch: Record<string, string | null> = {}
    let nextGroup = groupId
    if (categoryId && !categories.some((category) => category.id === categoryId)) {
      patch.category = null
    }
    if (groupId && !availableGroups.some((group) => group.id === groupId)) {
      patch.group = null
      nextGroup = null
    }
    const scenesForGroup = nextGroup
      ? scenes.filter((scene) => scene.groupId === nextGroup)
      : scenes
    if (sceneId && !scenesForGroup.some((scene) => scene.id === sceneId)) {
      patch.scene = null
      patch.topic = null
    } else if (!sceneId && topicId) {
      patch.topic = null
    }
    if (Object.keys(patch).length) updateQuery(patch)
  }, [
    listsReady,
    groupsReady,
    categories,
    scenes,
    availableGroups,
    categoryId,
    groupId,
    sceneId,
    topicId,
    updateQuery,
  ])

  useEffect(() => {
    if (!sceneId) {
      setTopics([])
      setTopicsLoading(false)
      setTopicsReady(true)
      return
    }
    let cancelled = false
    setTopicsReady(false)
    setTopicsLoading(true)
    api.listTrainingTopics(sceneId)
      .then((items) => { if (!cancelled) setTopics(items) })
      .catch(() => { if (!cancelled) setTopics([]) })
      .finally(() => {
        if (!cancelled) {
          setTopicsLoading(false)
          setTopicsReady(true)
        }
      })
    return () => { cancelled = true }
  }, [sceneId])

  useEffect(() => {
    if (!sceneId || !topicsReady || topicsLoading) return
    if (topicId && !topics.some((topic) => topic.id === topicId)) {
      updateQuery({ topic: null })
    }
  }, [sceneId, topicId, topics, topicsReady, topicsLoading, updateQuery])

  const groupOptions = availableGroups.map((group) => ({
    id: group.id,
    name: group.name,
    count: group.items?.filter((item) => scenes.some((scene) => scene.id === item.sceneId)).length ?? 0,
  }))

  const clearScope = useCallback(() => {
    updateQuery({ type: 'all', category: null, group: null, scene: null, topic: null, page: 1 })
  }, [updateQuery])

  return {
    searchParams,
    updateQuery,
    packageType,
    categoryId,
    groupId,
    sceneId,
    topicId,
    categories,
    visibleScenes,
    topics,
    topicsLoading,
    groupOptions,
    clearScope,
    onPackageTypeChange: (value: LibraryPackageTypeFilter) => {
      updateQuery({ type: value, category: null, group: null, scene: null, topic: null, page: 1 })
    },
    onCategoryChange: (id: string | null) => updateQuery({ category: id, page: 1 }),
    onGroupChange: (id: string | null) => updateQuery({ group: id, page: 1 }),
    onSceneChange: (id: string | null) => updateQuery({ scene: id, topic: null, page: 1 }),
    onTopicChange: (id: string | null) => updateQuery({ topic: id, page: 1 }),
  }
}
