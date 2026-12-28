import { useEffect, useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from 'react'
import { useQuery } from '@tanstack/react-query'
import { create } from 'zustand'
import {
  type BillResult,
  type BridgeMethods,
  type LinterSettings,
  type LintRule
} from '@shared/api'
import { DEFAULT_LINTER_SETTINGS, LINT_RULES } from '@shared/constants'
import { DEFAULT_MINECRAFT_VERSION } from '@shared/minecraft'
import type { Cell, Marker, ViewerOverlayFile } from '@/entities/viewer/ui/BuildViewer'
import { partsCall } from '@/entities/parts/model/parts-progress'
import { pickPart } from '@/entities/parts/model/parts'
import { queryClient, studio } from '@/shared/api/studio'
import { buildUrl } from '@/shared/lib/urls'
import { useMinecraftPack } from '@/entities/settings/model/settings'
import { cssColor } from '@/shared/lib/theme'
import { hasEnabledLintRule, isLintRuleEnabled } from '@/shared/lib/format'
import {
  CHECK_COLORS,
  locatableChecks,
  shouldAutoAnalyze,
  type BuildVersion
} from '@/entities/build/model/workspace'

type Bridged<M extends keyof BridgeMethods> = {
  queryKey: unknown[]
  queryFn: () => Promise<BridgeMethods[M]['result']>
}

/** The 3D view's frame rate, read only by Activity: a per-second state would re-render the screen. */
export const useFps = create(() => ({ fps: 0 }))
export const setFps = (fps: number): void => useFps.setState({ fps })

/** Runs `bridge:call('lint')`, passing `rules` when narrowed and falling back on older engines that reject it. */
export async function callLint(
  call: typeof studio.bridge.call,
  opts: {
    path: string
    anchor?: 'edges'
    dark: boolean
    enabledRules: readonly LintRule[]
    minecraftVersion?: string
  }
): Promise<BridgeMethods['lint']['result']> {
  const baseParams = { path: opts.path, n: 25, anchor: opts.anchor, dark: opts.dark }
  if (opts.enabledRules.length < LINT_RULES.length) {
    try {
      return await call(
        'lint',
        { ...baseParams, rules: [...opts.enabledRules] },
        undefined,
        opts.minecraftVersion
      )
    } catch (e) {
      if (!(e instanceof Error) || !/bad_params[\s\S]*rules/i.test(e.message)) throw e
    }
  }
  return call('lint', baseParams, undefined, opts.minecraftVersion)
}

export function analysisTriggers(opts: {
  version: BuildVersion | null
  engine: boolean
  editorTab?: 'edit' | 'parts' | 'checks' | 'materials'
  viewerMounted: boolean
  hasPack: boolean
  viewerFailed: boolean
  dims?: Cell | null
  viewerBill?: BillResult | null
  forced: boolean
  partsView: boolean
  hasSelection: boolean
}): {
  expectViewer: boolean
  waitingForDims: boolean
  auto: boolean
  wantParts: boolean
  wantBridgeBill: boolean
} {
  const expectViewer = !!opts.version && opts.viewerMounted && opts.hasPack && !opts.viewerFailed
  const waitingForDims = expectViewer && !opts.dims && !opts.forced
  const auto =
    !!opts.version &&
    (opts.forced || (!waitingForDims && shouldAutoAnalyze(opts.version.size, opts.dims)))
  const wantParts =
    opts.editorTab === undefined ||
    opts.editorTab === 'parts' ||
    opts.partsView ||
    opts.hasSelection
  const wantBridgeBill =
    !opts.viewerBill &&
    !expectViewer &&
    (opts.editorTab === undefined || opts.editorTab === 'materials') &&
    auto &&
    opts.engine
  return { expectViewer, waitingForDims, auto, wantParts, wantBridgeBill }
}

/** Selected parts are tracked by name so the selection carries over across versions. */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- VersionAnalysis below is this inferred shape
export function useVersionAnalysis({
  version,
  engine,
  jobCounts,
  anchor,
  theme,
  linter = DEFAULT_LINTER_SETTINGS,
  editorTab,
  viewerMounted = false,
  dims,
  viewerBill,
  viewerFailed = false
}: {
  version: BuildVersion | null
  engine: boolean
  /** The writing job's check counts, when this session generated the version. */
  jobCounts?: Record<string, number>
  anchor?: 'edges'
  /** Read the marker colors again when it changes. */
  theme: string
  linter?: LinterSettings
  editorTab?: 'edit' | 'parts' | 'checks' | 'materials'
  viewerMounted?: boolean
  /** Unpacked dimensions from the 3D viewer once loaded. */
  dims?: Cell | null
  /** Material counts computed directly from the 3D viewer's parsed schematic. */
  viewerBill?: BillResult | null
  viewerFailed?: boolean
}) {
  const source = version ? buildUrl(version.path, Math.round(version.mtime)) : null
  const minecraftVersion = version
    ? (version.minecraftVersion ?? DEFAULT_MINECRAFT_VERSION)
    : undefined
  const pack = useMinecraftPack(minecraftVersion)
  const [force, setForce] = useState<string | null>(null)
  const [highlightChecks, setHighlightChecks] = useState(false)
  const [selected, selectParts] = useState<string[]>([])
  const selectionRevision = useRef(0)
  const pickQueue = useRef(Promise.resolve())
  const setSelected = (next: SetStateAction<string[]>): void => {
    selectionRevision.current++
    selectParts(next)
  }
  const [partsView, setPartsView] = useState(false)
  const [isolateOn, setIsolate] = useState(false)
  const { expectViewer, waitingForDims, auto, wantParts, wantBridgeBill } = analysisTriggers({
    version,
    engine,
    editorTab,
    viewerMounted,
    hasPack: !pack.error && (!!pack.data || pack.isLoading),
    viewerFailed,
    dims,
    viewerBill,
    forced: force === source,
    partsView,
    hasSelection: selected.length > 0
  })
  const lintActive = linter.enabled && hasEnabledLintRule(linter.rules)
  const wantDark = linter.rules.dark
  const enabledRules = useMemo(
    () => LINT_RULES.filter((r) => isLintRuleEnabled(r, linter.rules)),
    [linter.rules]
  )
  // Parts has its own serial worker so lint cannot delay selection; defer loading until Parts is used.
  const canParts = !!version?.parts && engine
  const key = [version?.path, version?.mtime, minecraftVersion]
  const progressKey = (kind: string, subset?: string[]): string =>
    JSON.stringify([kind, ...key, subset])

  const parts = useQuery({
    queryKey: ['parts', ...key],
    queryFn: () =>
      partsCall(progressKey('parts'), 'parts', { path: version!.path }, minecraftVersion),
    enabled: canParts && wantParts
  })
  const lint = useQuery({
    queryKey: ['lint', ...key, anchor, wantDark, enabledRules],
    queryFn: () =>
      callLint(studio.bridge.call, {
        path: version!.path,
        anchor,
        dark: wantDark,
        enabledRules,
        minecraftVersion
      }),
    enabled: lintActive && auto && engine
  })
  const bridgeBill = useQuery({
    queryKey: ['bill', ...key],
    queryFn: () =>
      studio.bridge.call('bill', { path: version!.path, top: 100000 }, undefined, minecraftVersion),
    enabled: wantBridgeBill
  })
  const bill = viewerBill
    ? { data: viewerBill, isFetching: false, error: null as Error | null }
    : expectViewer
      ? { data: undefined as BillResult | undefined, isFetching: true, error: null as Error | null }
      : {
          data: bridgeBill.data,
          isFetching: bridgeBill.isFetching,
          error: bridgeBill.error
        }
  const partList = parts.data?.parts ?? null
  const chosen = useMemo(
    () => (partList ?? []).filter((p) => selected.includes(p.name)),
    [partList, selected]
  )
  const names = useMemo(() => chosen.map((p) => p.name), [chosen])
  if (isolateOn && partList && !names.length) setIsolate(false) // the next pick shouldn't hide the build
  if (partsView && (!canParts || (parts.isFetched && !parts.error && !partList?.length)))
    setPartsView(false)
  const isolating = isolateOn && names.length > 0
  const selectionKey = JSON.stringify([source, names])
  const [settledSelection, settleSelection] = useState(selectionKey)
  useEffect(() => {
    const timer = setTimeout(() => settleSelection(selectionKey), 100)
    return () => clearTimeout(timer)
  }, [selectionKey])
  const settled = settledSelection === selectionKey
  const partFile = useQuery({
    queryKey: ['part-file', ...key, names],
    queryFn: () =>
      partsCall(
        progressKey('file', names),
        'part_file',
        {
          path: version!.path,
          names,
          output: 'isolated',
          crop: true
        },
        minecraftVersion
      ),
    enabled: canParts && names.length > 0 && !partsView && settled
  })
  const colorQuery = (subset: string[] | null): Bridged<'part_colors'> => ({
    queryKey: ['part-colors', ...key, subset],
    queryFn: () =>
      partsCall(
        progressKey('colors', subset ?? undefined),
        'part_colors',
        {
          path: version!.path,
          names: subset ?? undefined,
          crop: !!subset
        },
        minecraftVersion
      )
  })
  const colors = useQuery({
    ...colorQuery(null),
    enabled: canParts && partsView && !!partList && !isolating
  })
  const isoColors = useQuery({
    ...colorQuery(names),
    enabled: canParts && partsView && names.length > 0 && settled
  })
  const partAtQuery = (cell: Cell): Bridged<'parts'> => ({
    queryKey: ['part-at', ...key, cell],
    queryFn: () =>
      studio.bridge.call('parts', { path: version!.path, cell }, undefined, minecraftVersion)
  })
  const [pick, setPick] = useState<{ cell: Cell; state?: string } | null>(null)
  const [pickedIn, setPickedIn] = useState(source)
  if (pickedIn !== source) {
    setPickedIn(source)
    setPick(null)
  }
  const partAt = useQuery({
    ...partAtQuery(pick?.cell ?? [0, 0, 0]),
    enabled: canParts && !!partList && !!pick?.state
  })

  const shownColors = partsView ? (isolating ? isoColors : colors) : null
  const overlays: ViewerOverlayFile[] = []
  if (shownColors?.data)
    overlays.push({
      src: buildUrl(shownColors.data.path, shownColors.dataUpdatedAt),
      visible: true,
      selection: isolating,
      maskOnly: false
    })
  if (names.length && !partsView && partFile.data)
    overlays.push({
      src: buildUrl(partFile.data.isolated, partFile.dataUpdatedAt),
      visible: true,
      selection: true,
      maskOnly: !isolating
    })
  if (names.length && partsView && !isolating && isoColors.data)
    overlays.push({
      src: buildUrl(isoColors.data.path, isoColors.dataUpdatedAt),
      visible: true,
      selection: true,
      maskOnly: true
    })
  const partsBusy =
    canParts &&
    (((partsView || selected.length > 0) && parts.isFetching) ||
      (names.length > 0 &&
        (!settled || (partsView ? isoColors.isFetching : partFile.isFetching))) ||
      (partsView && !isolating && colors.isFetching))
  const partsFailed = !!(
    ((partsView || selected.length > 0) && parts.error) ||
    (partsView ? isoColors.error || (!isolating && colors.error) : partFile.error)
  )
  const complete =
    !partsBusy &&
    !partsFailed &&
    (!names.length || (partsView ? !!isoColors.data : !!partFile.data)) &&
    (!partsView || isolating || !!colors.data)
  const hideBuild = !!(partsView ? shownColors?.data : isolating && partFile.data)
  // Retain a coherent view until every requested overlay is ready, never a different version.
  const displayKey = JSON.stringify([source, overlays, hideBuild])
  const [previous, setPrevious] = useState({ key: displayKey, source, overlays, hideBuild })
  if (complete && previous.key !== displayKey)
    setPrevious({ key: displayKey, source, overlays, hideBuild })
  // After a failure, show what loaded: keeping the old selection's highlight would contradict the toolbar.
  const shown =
    complete || partsFailed || previous.source !== source ? { overlays, hideBuild } : previous
  const progressKeys = [
    progressKey('parts'),
    ...(partsView ? [progressKey('colors', isolating ? names : undefined)] : []),
    ...(names.length ? [progressKey(partsView ? 'colors' : 'file', names)] : [])
  ]

  const onPick = (p: { cell: Cell; state: string | undefined; add: boolean }): void => {
    setPick({ cell: p.cell, state: p.state })
    if (!partsView || !partList || !p.state) return
    const revision = selectionRevision.current
    const result = queryClient.fetchQuery(partAtQuery(p.cell)).catch(() => null)
    // Cached picks can finish before older requests; apply clicks in order, including Shift-clicks.
    pickQueue.current = pickQueue.current.then(async () => {
      const r = await result
      if (pickSource.current === source && selectionRevision.current === revision && r?.at)
        selectParts((s) => pickPart(s, r.at!, p.add))
    })
  }
  const pickSource = useRef(source)
  useLayoutEffect(() => {
    if (pickSource.current !== source) selectionRevision.current++
    pickSource.current = source
  }, [source])

  const where = useMemo(
    () =>
      lintActive && lint.data
        ? locatableChecks(lint.data.where, lint.data.counts, jobCounts, linter.rules)
        : [],
    [lintActive, lint.data, jobCounts, linter.rules]
  )
  const markers = useMemo<Marker[]>(
    () =>
      highlightChecks
        ? where.flatMap(([k, rows]) => {
            const color = cssColor(CHECK_COLORS[k] ?? '--fg')
            return rows.map(([, , cell]) => ({ cell, color }))
          })
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read the colors again when the theme changes
    [highlightChecks, where, theme]
  )

  return {
    source,
    /** Where the file's (0, 0, 0) sits in build coordinates. */
    origin: version?.origin,
    minecraftVersion,
    pack: pack.data,
    packLoading: pack.isLoading,
    packError: pack.error,
    auto,
    waitingForDims,
    dims: dims ?? null,
    canParts,
    analyze: () => setForce(source),
    highlightChecks,
    setHighlightChecks,
    parts,
    lint,
    bill,
    partList,
    chosen,
    names,
    selected,
    setSelected,
    partsView,
    setPartsView,
    isolate: isolateOn,
    setIsolate,
    colors,
    overlays: shown.overlays,
    hideBuild: shown.hideBuild,
    partsBusy,
    partsFailed,
    progressKeys,
    pick,
    setPick,
    onPick,
    pickedPart: partList && pick?.state ? partAt.data?.at : null,
    where,
    markers
  }
}
export type VersionAnalysis = ReturnType<typeof useVersionAnalysis>
