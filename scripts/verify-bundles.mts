import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  analyzeBuildBundles,
  formatBundleBudgetMarkdown,
  type BundleBudgetConfig
} from '../src/shared/bundle-budget.ts'

const KB = 1024

export const MINECRAFT_BUNDLE_BUDGET: BundleBudgetConfig = {
  product: 'minecraft',
  limits: {
    // Measured post-Step-10 baseline: ~478 KB raw / ~149 KB gzip entry, ~749 KB raw / ~243 KB gzip total eager JS.
    maxEntryJsBytes: 540 * KB,
    maxEntryJsGzipBytes: 170 * KB,
    maxTotalEagerJsBytes: 830 * KB,
    maxTotalEagerJsGzipBytes: 275 * KB,
    maxTotalEagerCssBytes: 175 * KB,
    maxPreloadJsBytes: 16 * KB,
    maxMainJsBytes: 380 * KB
  },
  forbidden: [
    {
      name: 'zod',
      pattern: /\bZodError\b|\$zod\b/,
      reason: 'Validation schemas stay in main or lazy chunks, never the renderer entry chunk.'
    },
    {
      name: 'three',
      pattern: 'WebGLRenderer',
      reason: '3D rendering (Three.js) loads lazily with viewer/render routes.'
    },
    {
      name: 'deepslate',
      pattern: 'deepslate',
      reason: 'Minecraft block/model meshing loads lazily with the 3D viewer.'
    },
    {
      name: 'n8ao / postprocessing',
      pattern: 'N8AOPass',
      reason: 'Post-processing shaders load lazily with the 3D viewer.'
    },
    {
      name: 'codemirror',
      pattern: 'cm-editor',
      reason: 'CodeMirror diff/editor loads lazily with Workspace/Diff views.'
    },
    {
      name: 'react-markdown',
      pattern: 'react-markdown',
      reason: 'Markdown rendering loads lazily with Docs, Chat, and Design Log.'
    },
    {
      name: 'cmdk',
      pattern: 'cmdk-input',
      reason: 'Command palette loads lazily on first Ctrl+K or search click.'
    },
    {
      name: 'react-resizable-panels',
      pattern: 'groupResizeBehavior',
      reason: 'Resizable dock layout loads lazily only on screens that declare docks.'
    },
    {
      name: 'ImportProjects dialog',
      pattern: 'Copy builds from an older folder',
      reason: 'Project import dialog loads lazily on first open.'
    },
    {
      name: 'NewBuildDialog / ImportSchematic',
      pattern: 'Harbor Lighthouse #2',
      reason: 'New build and schematic import controls load lazily on first open.'
    },
    {
      name: 'Settings page',
      pattern: 'Run setup again',
      reason: 'Settings route loads lazily on navigation.'
    },
    {
      name: 'PerfHud',
      pattern: 'Performance HUD (dev)',
      reason: 'Development performance HUD must be stripped from production builds.'
    }
  ]
}

function main(): void {
  const args = new Set(process.argv.slice(2))
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const outDir = path.join(repoRoot, 'out')

  if (args.has('--build') || !existsSync(path.join(outDir, 'renderer', 'index.html'))) {
    if (args.has('--build')) {
      execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], {
        cwd: repoRoot,
        stdio: 'inherit'
      })
    } else {
      throw new Error(
        `Missing built output under ${outDir}. Run "npm run build" first (or pass --build).`
      )
    }
  }

  const report = analyzeBuildBundles(outDir, MINECRAFT_BUNDLE_BUDGET)
  if (args.has('--json')) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(formatBundleBudgetMarkdown(report))
  }

  if (!report.ok) {
    process.exitCode = 1
  }
}

main()
