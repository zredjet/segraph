// @segraph/core 公開 API（純粋 TypeScript・外部依存ゼロ）

export { validateParsedJson, validateText, getRegisteredNodes, hasRegisteredNode } from "./graph/compile";
export type { CompileOptions } from "./graph/compile";
export { EASE_NAMES, applyEase, interpolateValue, isEaseName } from "./graph/easing";
export { EXPR_FUNCTION_NAMES, parseExpr, parseNoteNameToHz } from "./graph/expr";
export { parseJson, type JsonParseResult } from "./graph/json";
export { PART_PREFIX, computePartSha256, expandPartNodes, flattenExternalPartsText, joinRelativePosix, parsePartContract, parsePartsSection, validateExternalPartPath } from "./graph/parts";
export type { ParsePartsOptions, ParsedPartDef } from "./graph/parts";
export { canonicalizeJson, hashCanonicalJson, matchesSha256Prefix, sha256Bytes, sha256Text } from "./graph/hash";
export { suggest } from "./graph/suggest";
export * from "./graph/types";

export {
  NODE_LIST,
  NODE_MAP,
  getNodeDef,
  isLoopFriendlyNode,
  matchesNodeQuery,
  normalizeSearchText,
  scoreNodeQuery,
} from "./nodes/registry";
export {
  WAVETABLE_BANKS,
  WAVETABLE_WARP_MODES,
  applyWavetablePhaseWarp,
  sampleWavetablePreview,
  type WavetableBankName,
  type WavetableWarpMode,
} from "./nodes/osc/wavetable";
export {
  WAVETABLE_FORMULA_PRESETS,
  compileWavetableFormula,
  validateWavetableFormula,
  type FormulaPreset,
  type WavetableFormulaFn,
} from "./nodes/osc/formula";
export { SPECTRAL_SHAPES, type SpectralShape } from "./nodes/osc/spectral";
export {
  GRANULAR_CHORDS,
  GRANULAR_ENVELOPES,
  GRANULAR_SOURCES,
  type GranularChord,
  type GranularEnvelope,
  type GranularSource,
} from "./nodes/osc/granular";
export { SWARM_MODES, type SwarmMode } from "./nodes/osc/swarm";
export {
  VECTOR_CORNERS,
  VECTOR_ORBITS,
  evalVectorOrbit,
  type VectorCorner,
  type VectorOrbit,
} from "./nodes/osc/vector";
export { KARPLUS_EXCITERS, type KarplusExciter } from "./nodes/osc/karplus";
export {
  WESTCOAST_LPG_MODES,
  applyWestCoastFold,
  sampleWestCoastPreview,
  type WestCoastLpgMode,
} from "./nodes/osc/westcoast";
export {
  SUBHARMONIC_MODES,
  sampleSubharmonicPreview,
  type SubharmonicMode,
  type SubharmonicPreview,
} from "./nodes/osc/subharmonic";
export {
  STUTTER_MODES,
  buildStutterSchedule,
  type StutterMode,
  type StutterSliceEvent,
} from "./nodes/time/stutter";
export { NOISE_SYNTH_MODELS, type NoiseSynthModel } from "./nodes/noise/synth";
export {
  DUAL_FILTER_TYPES,
  evalSingleFilterMagDb,
  sampleDualFilterResponse,
  type DualFilterType,
  type FilterResponsePreview,
} from "./nodes/filter/dual";
export {
  ZPLANE_POLE_TABLE,
  ZPLANE_SHAPES,
  sampleZPlaneResponse,
  type ZPlanePole,
  type ZPlaneResponsePreview,
  type ZPlaneShape,
} from "./nodes/filter/zplane";
export {
  CORPUS_MATERIALS,
  sampleCorpusPreview,
  type CorpusMaterial,
  type CorpusModePreview,
} from "./nodes/filter/corpus";
export { MAX_MIX_LAYERS } from "./nodes/mix/layers";
export {
  DISPERSION_MATERIALS,
  applyFlexuralDispersion,
  buildFlexuralDispersionIr,
  type DispersionMaterial,
  type FlexuralDispersionParams,
} from "./nodes/filter/dispersion";
export { DIFFUSER_MODES, type DiffuserMode } from "./nodes/space/diffuser";
export {
  SPECTRAL_WARP_CHORDS,
  SPECTRAL_WARP_MODES,
  type SpectralWarpChord,
  type SpectralWarpMode,
} from "./nodes/spectral/warp";
export {
  SHAPER_FILTER_MODES,
  SHAPER_FILTER_POS,
  SHAPER_MODES,
  evalShaperTransfer,
  type ShaperFilterMode,
  type ShaperFilterPos,
  type ShaperMode,
} from "./nodes/distort/shaper";
export { MOD_REMAP_OPS, type ModRemapOp } from "./nodes/mod/remap";
export {
  STEP_MODES,
  STEP_PRESETS,
  STEP_PRESET_VALUES,
  parseStepPattern,
  validateStepPattern,
  type StepMode,
  type StepPreset,
} from "./nodes/mod/step";
export {
  FUNCTION_CV_MODES,
  sampleFunctionCvPreview,
  type FunctionCvMode,
  type FunctionCvParams,
} from "./nodes/mod/function";
export { ENV_CURVE_PRESETS, type EnvCurvePreset } from "./nodes/env/curve";
export { getRawNodeParamValue, resolveCanonicalParamName } from "./nodes/define";
export type {
  BoolParamSpec,
  EnumParamSpec,
  FileParamSpec,
  InputSpec,
  IntParamSpec,
  NodeDef,
  NotesParamSpec,
  NumberParamSpec,
  ParamSpec,
  ProcessContext,
  StringParamSpec,
} from "./nodes/define";

export { ParamStream, clamp, clampFinite, createStereoBuffer, dbToGain, gainToDb, panGains } from "./dsp/buffer";
export type { ScheduledImpactEvent, StereoBuffer } from "./dsp/buffer";
export { ERB_BAND_COUNT, analyzeStft, computeErbBandEnergies, computeErbMaskingThresholds, computeWindowedErbProfile, erbRateToHz, getErbFilterBank, hzToErbRate, synthesizeStft } from "./dsp/erb";
export type { ErbFilterBank, StftFrames } from "./dsp/erb";
export { MAX_CUSTOM_MODES, MAX_IMPACT_EVENTS, computeHertzContactSec, formatCustomModesSpec, generateImpactEvents, parseCustomModesSpec, parseEventsSpec, renderStatefulObject, synthesizeExcitationBuffer } from "./dsp/objectVoice";
export type { CustomModalEntry, EventScheduleModel, ExciterOutputMode, GenerateImpactOptions, StatefulObjectOptions } from "./dsp/objectVoice";
export { BUILTIN_TEXTURE_DNAS, MOD_BAND_COUNT, TEXTURE_DNA_MAX_CHARS, TEXTURE_PRESET_NAMES, extractTextureDna, parseTextureDnaString, safeCholesky, serializeTextureDna, synthesizeTexture } from "./dsp/textureStats";
export type { TextureDna, TexturePresetName, TextureSynthesisOptions } from "./dsp/textureStats";
export { MAX_SURFACE_DEFECTS, MAX_SURFACE_TEETH, invertRhythmToSurface, parseDefectsSpec, parseTeethSpec, renderSurfaceAudio } from "./dsp/surface";
export type { RhythmInversionResult, RhythmInvertMode, SurfaceDefect, SurfaceRenderOptions } from "./dsp/surface";
export { MAX_DECOMPOSE_SAMPLES, MAX_DECOMPOSE_TAKES, analyzeReciprocalStrokes, buildDecomposedStarterGraph, decomposeFoleyRecordings, resampleBufferToRate, runComponentSwapCheck } from "./dsp/decompose";
export type { ComponentSwapReport, ComponentSwapVariant, DecomposeResult, DecomposedMode, ReciprocalStrokeResult } from "./dsp/decompose";
export { MAX_GLB_BYTES, MAX_MOTION_KEYFRAMES, MAX_MOTION_TRACKS, analyzeMotionAudioCorrespondence, buildMinimalGlb, evaluateMotionTrackChannel, parseGlbBinary, parseGltfJsonWithBuffers, parseInlineMotionKeys, parseMotionJson, slerpQuat } from "./dsp/motion";
export type { MotionAudioCorrespondence, MotionChannelKind } from "./dsp/motion";
export { MAX_DIRECTION_PROBES, MAX_ORTHOGONALITY_PARAMS, runDirectionProbes } from "./dsp/probe";
export type { DirectionProbeReport, OrthogonalityPairReport, OrthogonalityParamStatus, ProbeResult, ProbeStageClassification, ProbeStageMeasurement, RunDirectionProbesOptions } from "./dsp/probe";
export { Prng, hashU32, seedMix } from "./dsp/prng";
export { DcBlocker, ZdfSvf } from "./dsp/svf";
export type { FilterMode } from "./dsp/svf";
export { DspRenderError, renderGraph } from "./dsp/render";
export type { LayerBufferInfo, NodeTiming, RenderOptions, RenderOutput, StemBufferInfo, StemsExportBundle } from "./dsp/render";
export { classifyFailureAttribution, evaluatePartContracts, evaluateSinglePartContract } from "./dsp/contract";
export type { FailureAttribution, PartContractReport, PartContractViolation } from "./dsp/contract";
export { DOWNSTREAM_SOFT_PROOF_PRESETS, applyDownstreamSoftProof } from "./dsp/softproof";
export type { DownstreamBusProfile, DownstreamContextFile } from "./dsp/softproof";
export { UCS_CATALOG, UCS_MAP, formatUcsFilename, getUcsCategory, inferUcsCategory, validateUcsFilename } from "./dsp/ucs";
export type { UcsCategoryDef, UcsFilenameOptions, UcsFilenameValidation } from "./dsp/ucs";
export {
  analyzeAudio,
  analyzeReferenceAudio,
  diffAudioStats,
  hasActiveNoteSequencer,
  isSustainedMusicalTone,
} from "./dsp/analyze";
export type {
  AnalyzeOptions,
  AudioDiffResult,
  AudioStats,
  AudioSummary,
  AudioWarning,
  AudioWarningCode,
  BandEnergy,
  LoopSeamStats,
  ReferenceAnalysis,
  ResonantPeak,
  SliceStats,
  TransientEvent,
} from "./dsp/analyze";
export { decodeWav, encodeWav, hermiteAt, inspectWavChunks, resampleStereo } from "./dsp/wav";
export type {
  DecodeWavResult,
  WavBextMetadata,
  WavBitDepth,
  WavCueMarker,
  WavDitherMode,
  WavEncodeOptions,
  WavInspectionResult,
  WavIxmlMetadata,
  WavLoopMetadata,
} from "./dsp/wav";
export { applyVariationPitch, normalizeLoudness } from "./dsp/normalize";
export type { NormalizeResult } from "./dsp/normalize";
export { evaluateAudioScore } from "./dsp/score";
export type { AudioQualityBreakdown, AudioQualityGrade, AudioQualityScore } from "./dsp/score";
export { exploreGraphParams } from "./dsp/explore";
export type { ExploreGraphOptions, ExploreGraphResult, ExploredGraphCandidate } from "./dsp/explore";
export { computeAudioSignature, generateStarterGraphFromReference, scoreSignatureSimilarity } from "./dsp/suggest";
export type { AudioSignature, SampleSimilarityMatch } from "./dsp/suggest";
export { renderAudioSheetRgba, renderCompareSheetRgba, renderDiffSheetRgba, renderLayersSheetRgba } from "./dsp/sheet";
export type { CompareSheetEntry, RgbaImage, SheetRenderOptions, SheetZoomRange } from "./dsp/sheet";
export { renderFamilyMatrixSheetRgba } from "./dsp/matrixSheet";
export {
  analyzeFamilyImpact,
  applyRelativeParamEditText,
  computePerceptualDistance,
  evaluateFamilyMatrix,
  materializeFamilyCell,
  parseFamilySpec,
  readParamTableEntry,
  suggestSharedPartCandidates,
} from "./family/family";
export type {
  ExtractedPartCandidate,
  FamilyAxisDef,
  FamilyAxisEntry,
  FamilyCellOverride,
  FamilyDiscriminationCollision,
  FamilyImpactCellDiff,
  FamilyImpactReport,
  FamilyMatrixCellReport,
  FamilyMatrixReport,
  MaterializedCell,
  ParamTableEntry,
  ParseFamilyResult,
  SharedPartContractSummary,
  SoundFamilySpec,
} from "./family/family";
export { computeMagnitudeSpectrum, convolveMonoFft, estimatePitchHz, estimateTruePeak, fftInPlace, hannWindow, hzToNoteString, ifftInPlace } from "./dsp/fft";
export type {
  AudioFileEntry,
  ChangeEvent,
  EditorAuditItem,
  EditorAuditWorkspaceResponse,
  EditorBatchExportItem,
  EditorBatchExportResponse,
  EditorBatchParamEditRequest,
  EditorBatchParamEditResponse,
  EditorCatalogEntry,
  EditorCatalogResponse,
  EditorExportCodec,
  EditorExportFormat,
  EditorExportStudioRequest,
  EditorExportStudioResponse,
  EditorFamilyFileSummary,
  EditorFamilyMatrixCell,
  EditorFamilyMatrixResponse,
  EditorFamilyWorkspaceResponse,
  EditorParamTableRow,
  EditorPresetEntry,
  EditorPresetsResponse,
  EditorProbeItemDto,
  EditorProbeRequest,
  EditorProbeResponse,
  EditorProbeStageDto,
  EditorSurfaceInvertRequest,
  EditorSurfaceInvertResponse,
  EditorUploadWavResponse,
  GraphResponse,
} from "./editor-api";
export * from "./edit/index";
