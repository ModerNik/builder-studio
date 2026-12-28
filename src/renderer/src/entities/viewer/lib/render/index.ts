// The renderer module: the app imports it directly, and `npm run build:renderer-lib` bundles it (three included)
// for the engine's headless tools/render/viewer.html.
export * as THREE from 'three'
export {
  Renderer,
  SchematicObject,
  CameraManager,
  type Projection,
  type SSAOPreset
} from './renderer'
export { loadResources, acquireResources, releaseResources, type Resources } from './resources'
export {
  readSchematic,
  blockAt,
  isAir,
  countMaterials,
  type Schematic,
  type Vec3
} from './schematic'
export {
  parseSchematic,
  SchematicParserPool,
  getDefaultSchematicParser,
  disposeSchematicParser,
  isAbortError,
  type SchematicParser,
  type ParseSchematicOptions,
  type ParserWorkerLike,
  type SchematicParserPoolOptions,
  type SchematicParserStats
} from './schematic-worker'
export { applyLook, DEFAULT_LOOK, type Look, type LookOptions, type Scene } from './look'
export {
  Mesher,
  BUCKETS,
  chunksAround,
  disposeChunkGeometry,
  type BlockColorMap,
  type MesherBuildOptions
} from './mesher'
export {
  ChunkMesherPool,
  getDefaultChunkMesher,
  disposeChunkMesher,
  computeChunkPriority,
  extractCameraHint,
  type ChunkMesher,
  type ChunkPriorityHint,
  type ChunkMesherPoolOptions,
  type ChunkMesherStats,
  type MesherWorkerLike
} from './mesher-worker'
