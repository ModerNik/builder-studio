import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { zipSync } from 'fflate'
import { NbtWriter, packLongsBigInt } from '../../src/main/testing/nbt-writer.ts'

const DEFAULT_MINECRAFT_VERSION = '26.3'

export interface ScenarioFixtureEnv {
  root: string
  workspaceDir: string
  resourcesDir: string
  exportDir: string
  cacheDir: string
  packPath: string
  pythonPath: string
  gitPath: string
}

/** Creates a valid 16x16 solid RGBA PNG (zero external dependencies). */
function makeSolidPng(r: number, g: number, b: number, a = 255, size = 16): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const typeBuf = Buffer.from(type, 'ascii')
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32BE(data.length, 0)
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0, 0)
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const rowStride = 1 + size * 4
  const raw = Buffer.alloc(rowStride * size)
  for (let y = 0; y < size; y++) {
    const rowOff = y * rowStride
    raw[rowOff] = 0 // filter: none
    for (let x = 0; x < size; x++) {
      const px = rowOff + 1 + x * 4
      raw[px] = r
      raw[px + 1] = g
      raw[px + 2] = b
      raw[px + 3] = a
    }
  }
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/** Creates a valid 4x4x4 gzipped `.litematic` schematic parseable by Studio's 3D viewer. */
export function buildScenarioLitematic(variant: 'v1' | 'v2' | 'added' | 'changed'): Uint8Array {
  const palette =
    variant === 'v2'
      ? ['minecraft:air', 'minecraft:stone_bricks', 'minecraft:oak_planks', 'minecraft:lantern']
      : variant === 'added'
        ? ['minecraft:air', 'minecraft:lime_stained_glass']
        : variant === 'changed'
          ? ['minecraft:air', 'minecraft:amber_stained_glass']
          : ['minecraft:air', 'minecraft:stone_bricks', 'minecraft:oak_planks']

  const size = 4
  const cells: number[] = []
  // Litematica index order: x + z * sizeX + y * sizeX * sizeZ
  for (let y = 0; y < size; y++) {
    for (let z = 0; z < size; z++) {
      for (let x = 0; x < size; x++) {
        if (variant === 'v1') {
          cells.push(y < 3 ? 1 : 0) // 48 stone_bricks (4x3x4), top layer empty
        } else if (variant === 'v2') {
          if (y < 2)
            cells.push(1) // 32 stone_bricks
          else if (y === 2)
            cells.push(2) // 16 oak_planks (changed vs v1's stone_bricks)
          else cells.push((x === 0 || x === 3) && (z === 0 || z === 3) ? 3 : 0) // 4 lanterns added at y=3 corners
        } else if (variant === 'added') {
          cells.push(y === 3 && (x === 0 || x === 3) && (z === 0 || z === 3) ? 1 : 0)
        } else {
          cells.push(y === 2 ? 1 : 0)
        }
      }
    }
  }

  const bits = Math.max(2, (palette.length - 1).toString(2).length)
  const w = new NbtWriter()
  w.compound('', () => {
    w.tInt('Version', 6)
    w.tInt('MinecraftDataVersion', 3955)
    w.compound('Metadata', () => {
      w.tStr('Name', `scenario-${variant}`)
      w.tStr('Author', 'Builder Studio Scenarios')
      w.tInt('TotalBlocks', cells.filter((c) => c > 0).length)
      w.tInt('TotalVolume', cells.length)
      w.tInt('RegionCount', 1)
    })
    w.compound('Regions', () => {
      w.compound('main', () => {
        w.compound('Position', () => {
          w.tInt('x', 0)
          w.tInt('y', 0)
          w.tInt('z', 0)
        })
        w.compound('Size', () => {
          w.tInt('x', size)
          w.tInt('y', size)
          w.tInt('z', size)
        })
        w.list('BlockStatePalette', 10, palette.length)
        for (const name of palette) {
          w.tStr('Name', name)
          w.byte(0)
        }
        w.longArray('BlockStates', packLongsBigInt(cells, bits, false))
      })
    })
  })
  return w.gzip()
}

function findHostPython(): string {
  const candidates =
    process.platform === 'win32'
      ? [
          ['py', ['-3', '-c', 'import sys; print(sys.executable)']],
          ['python', ['-c', 'import sys; print(sys.executable)']]
        ]
      : [
          ['python3', ['-c', 'import sys; print(sys.executable)']],
          ['python', ['-c', 'import sys; print(sys.executable)']]
        ]
  for (const [cmd, args] of candidates as [string, string[]][]) {
    try {
      const out = execFileSync(cmd, args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim()
      if (out && existsSync(out)) return out
    } catch {
      // Try next candidate
    }
  }
  throw new Error(
    'Automated scenarios require a local Python 3 interpreter to create an isolated stub venv.'
  )
}

function findHostGit(): string {
  const cmd = process.platform === 'win32' ? 'where' : 'which'
  try {
    const out = execFileSync(cmd, ['git'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && existsSync(l))
    if (out) return out
  } catch {
    // Fallback
  }
  return 'git'
}

function createSyntheticTexturePack(packPath: string): void {
  mkdirSync(path.dirname(packPath), { recursive: true })
  const blocks: [string, [number, number, number]][] = [
    ['stone_bricks', [132, 134, 138]],
    ['oak_planks', [168, 135, 86]],
    ['lantern', [235, 196, 82]],
    ['deepslate_bricks', [74, 76, 84]],
    ['spruce_planks', [118, 86, 54]],
    ['cobblestone', [124, 124, 124]],
    ['lime_stained_glass', [95, 200, 95]],
    ['amber_stained_glass', [235, 180, 65]],
    ['glass', [200, 224, 240]]
  ]
  const files: Record<string, Uint8Array> = {
    'pack.mcmeta': Buffer.from(
      JSON.stringify({ pack: { pack_format: 46, description: 'Builder Studio Scenario Pack' } })
    )
  }
  for (const [name, [r, g, b]] of blocks) {
    files[`assets/minecraft/textures/block/${name}.png`] = makeSolidPng(r, g, b)
    files[`assets/minecraft/models/block/${name}.json`] = Buffer.from(
      JSON.stringify({
        parent: 'minecraft:block/cube_all',
        textures: { all: `minecraft:block/${name}` }
      })
    )
    files[`assets/minecraft/blockstates/${name}.json`] = Buffer.from(
      JSON.stringify({ variants: { '': { model: `minecraft:block/${name}` } } })
    )
  }
  files['assets/minecraft/models/block/cube_all.json'] = Buffer.from(
    JSON.stringify({
      elements: [
        {
          from: [0, 0, 0],
          to: [16, 16, 16],
          faces: {
            down: { texture: '#all', cullface: 'down' },
            up: { texture: '#all', cullface: 'up' },
            north: { texture: '#all', cullface: 'north' },
            south: { texture: '#all', cullface: 'south' },
            west: { texture: '#all', cullface: 'west' },
            east: { texture: '#all', cullface: 'east' }
          }
        }
      ]
    })
  )
  writeFileSync(packPath, zipSync(files, { level: 0 }))
}

function createSyntheticPythonEnv(repoRoot: string, venvDir: string): string {
  const hostPython = findHostPython()
  execFileSync(hostPython, ['-m', 'venv', '--without-pip', venvDir], { stdio: 'ignore' })

  const pythonPath =
    process.platform === 'win32'
      ? path.join(venvDir, 'Scripts', 'python.exe')
      : path.join(venvDir, 'bin', 'python')
  const sitePackages =
    process.platform === 'win32'
      ? path.join(venvDir, 'Lib', 'site-packages')
      : path.join(venvDir, 'lib', 'site-packages')
  mkdirSync(sitePackages, { recursive: true })

  // Read exact MINECRAFT_VERSIONS list from repo so engineCheck & catalog match every version.
  const versions = JSON.parse(
    readFileSync(path.join(repoRoot, 'src', 'shared', 'minecraft-versions.json'), 'utf8')
  ) as string[]

  // Write deflated block catalog consumed by src/main/runtime/blocks.ts (`blocks:list`).
  const catalogDir = path.join(sitePackages, 'schematica', 'blocks', 'data')
  mkdirSync(catalogDir, { recursive: true })
  const definitions = [
    { name: 'stone_bricks', displayName: 'Stone Bricks', states: [] },
    { name: 'oak_planks', displayName: 'Oak Planks', states: [] },
    {
      name: 'lantern',
      displayName: 'Lantern',
      states: [{ name: 'hanging', type: 'bool', default: false }]
    },
    { name: 'deepslate_bricks', displayName: 'Deepslate Bricks', states: [] },
    { name: 'spruce_planks', displayName: 'Spruce Planks', states: [] },
    { name: 'cobblestone', displayName: 'Cobblestone', states: [] },
    { name: 'glass', displayName: 'Glass', states: [] }
  ]
  const catalogPayload = {
    versions: Object.fromEntries(versions.map((v) => [v, { registry: 'scenario' }])),
    registries: { scenario: definitions.map((_, idx) => idx) },
    definitions
  }
  writeFileSync(
    path.join(catalogDir, 'release_catalog.json.z'),
    deflateSync(Buffer.from(JSON.stringify(catalogPayload), 'utf8'))
  )

  const writePy = (rel: string, body: string): void => {
    const full = path.join(sitePackages, rel)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, body.trimStart(), 'utf8')
  }

  // Minimal stub third-party imports checked by engineCheck & browserCheck
  for (const mod of ['numpy.py', 'scipy.py', 'noise.py', 'shapely.py', 'matplotlib.py']) {
    writePy(mod, '# Scenario stub module\n')
  }
  writePy('PIL/__init__.py', '# Scenario stub PIL\n')
  writePy('playwright/__init__.py', '# Scenario stub playwright\n')
  writePy(
    'playwright/sync_api.py',
    `
import base64
_TINY_PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")

class _Page:
    def set_content(self, html): pass
    def screenshot(self): return _TINY_PNG

class _Browser:
    version = "136.0.0-scenario"
    def new_page(self): return _Page()
    def close(self): pass

class _Chromium:
    def launch(self, **kwargs): return _Browser()

class _PW:
    chromium = _Chromium()
    def start(self): return self
    def stop(self): pass

def sync_playwright():
    return _PW()
`
  )

  writePy('schematica/__init__.py', '# Scenario stub schematica\n')
  writePy('schematica/blocks/__init__.py', '# Scenario stub schematica.blocks\n')
  writePy(
    'schematica/blocks/catalog.py',
    `
def versions():
    return ${JSON.stringify(versions)}
`
  )

  writePy('tools/__init__.py', '# Scenario stub tools\n')
  writePy('tools/new_build.py', '# Scenario stub new_build\n')
  writePy('tools/render/__init__.py', '# Scenario stub tools.render\n')
  writePy(
    'tools/render/render.py',
    `
import os

def browser_options():
    return {}

def ensure_pack():
    return os.environ.get("MCB_PACK", "")
`
  )

  // Pre-generate base64 overlay schematics so mcb.bridge diff writes real parseable .litematic overlays
  const addedOverlayB64 = Buffer.from(buildScenarioLitematic('added')).toString('base64')
  const changedOverlayB64 = Buffer.from(buildScenarioLitematic('changed')).toString('base64')

  writePy('mcb/__init__.py', '# Scenario stub mcb\n')
  writePy(
    'mcb/bridge.py',
    `
import base64
import json
import os
import pathlib
import sys

ADDED_OVERLAY = base64.b64decode(${JSON.stringify(addedOverlayB64)})
CHANGED_OVERLAY = base64.b64decode(${JSON.stringify(changedOverlayB64)})

def ping():
    return {"protocol": 1, "python": "3.14.7"}

def check_setup():
    return {"blocks": {"ok": True}}

def handle_call(method, params):
    if method == "ping":
        return ping()
    if method == "check_setup":
        return check_setup()
    if method == "lint":
        return {"counts": {"floating": 0, "dark": 0}, "where": {}}
    if method == "bill":
        target = str(params.get("path", ""))
        total = 52 if ("v2" in target or "full" in target or "tower" in target) else 48
        return {
            "total": total,
            "top": [["minecraft:stone_bricks", 32], ["minecraft:oak_planks", 16], ["minecraft:lantern", 4]],
        }
    if method == "layer":
        return {
            "shape": [4, 4, 4],
            "y": int(params.get("y", 0)),
            "states": ["minecraft:air", "minecraft:stone_bricks"],
            "cells": [[1, 1, 1, 1] for _ in range(4)],
        }
    if method == "parts":
        return {"parts": None, "at": None}
    if method == "diff":
        b_rel = str(params.get("b", "builds/tower/out/v2_roof.litematic")).replace("\\\\", "/")
        build_part = b_rel.split("/out/")[0] if "/out/" in b_rel else "builds/tower"
        diff_rel_dir = f"{build_part}/out/.diff"
        ws = pathlib.Path(os.environ.get("MCB_WORKSPACE", os.getcwd()))
        diff_abs = ws / diff_rel_dir
        diff_abs.mkdir(parents=True, exist_ok=True)
        added_rel = f"{diff_rel_dir}/added.litematic"
        changed_rel = f"{diff_rel_dir}/changed.litematic"
        (ws / added_rel).write_bytes(ADDED_OVERLAY)
        (ws / changed_rel).write_bytes(CHANGED_OVERLAY)
        return {
            "added": 4,
            "removed": 0,
            "changed": 16,
            "path": diff_rel_dir,
            "paths": {
                "added": added_rel,
                "removed": None,
                "changed": changed_rel,
            },
        }
    raise RuntimeError(f"Unsupported scenario bridge method: {method}")

def main():
    for raw in sys.stdin:
        raw = raw.strip()
        if not raw:
            continue
        req = json.loads(raw)
        rid = req.get("id", 0)
        method = req.get("method", "")
        params = req.get("params") or {}
        try:
            data = handle_call(method, params)
            sys.stdout.write(json.dumps({"id": rid, "type": "result", "data": data}) + "\\n")
        except Exception as exc:
            sys.stdout.write(json.dumps({"id": rid, "type": "error", "error": {"code": "scenario", "message": str(exc)}}) + "\\n")
        sys.stdout.flush()

if __name__ == "__main__":
    main()
`
  )

  return pythonPath
}

function createSyntheticBuildScript(buildName: string, fullSchematicB64: string): string {
  return `import base64
import json
import os
import pathlib
import sys

SCHEMATIC_BYTES = base64.b64decode(${JSON.stringify(fullSchematicB64)})

def emit(obj):
    sys.stdout.write("@mcb " + json.dumps(obj) + "\\n")
    sys.stdout.flush()

def main():
    part = sys.argv[1] if len(sys.argv) > 1 else "proto"
    build_dir = pathlib.Path(__file__).resolve().parent
    out_dir = build_dir / "out"
    out_dir.mkdir(parents=True, exist_ok=True)
    if part == "check":
        emit({"event": "stage", "name": "lint"})
        emit({"event": "lint", "counts": {"floating": 0, "dark": 0}})
        emit({"event": "done", "seconds": 0.1})
        return
    if part == "full":
        emit({"event": "stage", "name": "build"})
        out_file = out_dir / "full.litematic"
        out_file.write_bytes(SCHEMATIC_BYTES)
        emit({"event": "wrote", "path": "builds/${buildName}/out/full.litematic", "shape": [4, 4, 4], "paste": [0, 64, 0]})
        emit({"event": "bill", "total": 52})
        staging = os.environ.get("MCB_SCHEMATICS")
        if staging:
            stage_dir = pathlib.Path(staging)
            stage_dir.mkdir(parents=True, exist_ok=True)
            copied = stage_dir / "${buildName}.litematic"
            copied.write_bytes(SCHEMATIC_BYTES)
            emit({"event": "copied", "path": str(copied)})
        emit({"event": "done", "seconds": 0.2})
        return
    emit({"event": "stage", "name": "proto"})
    out_file = out_dir / "v2_roof.litematic"
    out_file.write_bytes(SCHEMATIC_BYTES)
    emit({"event": "wrote", "path": "builds/${buildName}/out/v2_roof.litematic", "shape": [4, 4, 4], "paste": [0, 64, 0]})
    emit({"event": "done", "seconds": 0.1})

if __name__ == "__main__":
    main()
`
}

export function createScenarioFixtureEnv(repoRoot: string, rootDir: string): ScenarioFixtureEnv {
  rmSync(rootDir, { recursive: true, force: true, maxRetries: 5 })
  const workspaceDir = path.join(rootDir, 'workspace')
  const resourcesDir = path.join(rootDir, 'resources')
  const exportDir = path.join(rootDir, 'exports')
  const cacheDir = path.join(rootDir, 'cache')
  const packPath = path.join(rootDir, 'pack', `synthetic-${DEFAULT_MINECRAFT_VERSION}.zip`)
  const venvDir = path.join(rootDir, 'python-env')

  mkdirSync(workspaceDir, { recursive: true })
  mkdirSync(resourcesDir, { recursive: true })
  mkdirSync(exportDir, { recursive: true })
  mkdirSync(cacheDir, { recursive: true })

  // Resources
  const writeRes = (rel: string, content: string): void => {
    const full = path.join(resourcesDir, rel)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, content, 'utf8')
  }
  writeRes('CLAUDE.md', 'Scenario fixture workflow instructions.\n')
  writeRes('.claude/skills/mc-build/SKILL.md', 'Scenario build checklist.\n')
  writeRes(
    '.claude/agents/render-critic.md',
    '---\nname: scenario-critic\n---\nverdict: ready to show\n'
  )
  writeRes('.claude/skills/schematica/minecraft_data/README.txt', 'Synthetic minecraft data.\n')
  writeRes(
    'lib/mcb/data/block_colors.json',
    JSON.stringify({
      colors: {
        'minecraft:stone_bricks': [0.52, 0.53, 0.54],
        'minecraft:oak_planks': [0.66, 0.53, 0.34],
        'minecraft:lantern': [0.92, 0.77, 0.32],
        'minecraft:deepslate_bricks': [0.29, 0.3, 0.33],
        'minecraft:spruce_planks': [0.46, 0.34, 0.21],
        'minecraft:cobblestone': [0.49, 0.49, 0.49],
        'minecraft:glass': [0.78, 0.88, 0.94]
      }
    })
  )

  createSyntheticTexturePack(packPath)
  const pythonPath = createSyntheticPythonEnv(repoRoot, venvDir)
  const gitPath = findHostGit()

  // Seed two builds (`tower` with 2 versions for compare/review/edit/export, `harbor_keep` for multi-build isolation)
  const v1Bytes = buildScenarioLitematic('v1')
  const v2Bytes = buildScenarioLitematic('v2')
  const v2B64 = Buffer.from(v2Bytes).toString('base64')
  const previewPng = makeSolidPng(92, 128, 178, 255, 16)

  const seedBuild = (name: string, displayName: string, includeV2: boolean): void => {
    const bDir = path.join(workspaceDir, 'builds', name)
    const outDir = path.join(bDir, 'out')
    mkdirSync(outDir, { recursive: true })
    writeFileSync(
      path.join(bDir, 'project.json'),
      JSON.stringify({ name: displayName }) + '\n',
      'utf8'
    )
    writeFileSync(
      path.join(bDir, 'minecraft.json'),
      JSON.stringify({ minecraftVersion: DEFAULT_MINECRAFT_VERSION }) + '\n',
      'utf8'
    )
    writeFileSync(
      path.join(bDir, 'DESIGN.md'),
      `# ${displayName}\n\n## Status\n- Current version: ${includeV2 ? 'v2_roof' : 'v1_base'}\n- Readiness: scenario baseline\n\n## Process log\n`,
      'utf8'
    )
    writeFileSync(path.join(bDir, 'build.py'), createSyntheticBuildScript(name, v2B64), 'utf8')

    const v1File = path.join(outDir, 'v1_base.litematic')
    writeFileSync(v1File, v1Bytes)
    const olderAt = new Date(Date.now() - 60_000)
    utimesSync(v1File, olderAt, olderAt)
    writeFileSync(
      path.join(outDir, 'v1_base.minecraft.json'),
      JSON.stringify({ minecraftVersion: DEFAULT_MINECRAFT_VERSION, origin: [0, 64, 0] }) + '\n',
      'utf8'
    )
    mkdirSync(path.join(outDir, 'v1_base_3d'), { recursive: true })
    writeFileSync(path.join(outDir, 'v1_base_3d', 'sheet.png'), previewPng)
    writeFileSync(path.join(outDir, 'v1_base_3d', 'preview.png'), previewPng)

    if (includeV2) {
      const v2File = path.join(outDir, 'v2_roof.litematic')
      writeFileSync(v2File, v2Bytes)
      const newerAt = new Date(Date.now() - 10_000)
      utimesSync(v2File, newerAt, newerAt)
      writeFileSync(
        path.join(outDir, 'v2_roof.minecraft.json'),
        JSON.stringify({ minecraftVersion: DEFAULT_MINECRAFT_VERSION, origin: [0, 64, 0] }) + '\n',
        'utf8'
      )
      mkdirSync(path.join(outDir, 'v2_roof_3d'), { recursive: true })
      writeFileSync(path.join(outDir, 'v2_roof_3d', 'sheet.png'), previewPng)
      writeFileSync(path.join(outDir, 'v2_roof_3d', 'preview.png'), previewPng)
    }
  }

  seedBuild('tower', 'Watch Tower', true)
  seedBuild('harbor_keep', 'Harbor Keep', false)

  // Initialize isolated Git repo inside workspace so setup identity check & ship:commit work cleanly.
  const runGit = (args: string[]): void => {
    execFileSync(gitPath, args, { cwd: workspaceDir, stdio: 'ignore' })
  }
  runGit(['init'])
  runGit(['config', 'user.name', 'Scenario Runner'])
  runGit(['config', 'user.email', 'scenarios@builder-studio.local'])
  writeFileSync(path.join(workspaceDir, '.gitignore'), 'builds/*/out/\nassets/\n', 'utf8')
  runGit(['add', '-A'])
  runGit(['commit', '-m', 'chore: seed scenario workspace'])

  return {
    root: rootDir,
    workspaceDir,
    resourcesDir,
    exportDir,
    cacheDir,
    packPath,
    pythonPath,
    gitPath
  }
}

export function writeProfileSettings(
  profileDir: string,
  env: ScenarioFixtureEnv,
  overrides: Record<string, unknown> = {}
): void {
  mkdirSync(profileDir, { recursive: true })
  const base = {
    workspace: env.workspaceDir,
    resources: env.resourcesDir,
    cache: env.cacheDir,
    python: env.pythonPath,
    git: env.gitPath,
    pack: env.packPath,
    schematics: env.exportDir,
    minecraftVersion: DEFAULT_MINECRAFT_VERSION,
    provider: 'claude',
    setup: { step: 'verify', completed: true },
    ...overrides
  }
  writeFileSync(
    path.join(profileDir, 'settings.json'),
    JSON.stringify(base, null, 2) + '\n',
    'utf8'
  )
}
