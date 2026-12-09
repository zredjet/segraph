// トランスポート＆ゲーム内試聴バー（Space 即再生・連打＆ランダムピッチ・BGM 重ね・モノラル／スマホ模擬・A/B 聴き比べ）。

import type { ReactNode } from "react";
import { Badge, Button, Icon } from "../aizome/components";
import type { BgmBedLevel, MonitorMode } from "../audio/engine";
import { useAudioSnapshot, useDoc, useEditor, useUi } from "./state";

const MONITOR_OPTIONS: readonly { id: MonitorMode; label: string; title: string }[] = [
  { id: "stereo", label: "Stereo", title: "ステレオ原音で試聴" },
  { id: "mono", label: "Mono", title: "モノラル合算（位相打ち消し確認）" },
  { id: "phone", label: "Phone", title: "スマホ小型スピーカー帯域（300Hz–3.4kHz）模擬" },
];

const BGM_OPTIONS: readonly { id: BgmBedLevel; label: string }[] = [
  { id: "off", label: "OFF" },
  { id: "low", label: "弱" },
  { id: "mid", label: "中" },
  { id: "high", label: "強" },
];

export function AuditionBar({ compact = false }: { compact?: boolean }): ReactNode {
  const { engine, ui } = useEditor();
  const doc = useDoc();
  const state = useUi();
  const snap = useAudioSnapshot();
  const hasBefore = doc.beforeExternalText !== null;

  return (
    <div className={`se-audition ${compact ? "se-audition--compact" : ""}`} data-testid="audition-bar">
      <div className="se-audition__group">
        <Button
          variant="primary"
          size="sm"
          iconStart={snap.playing ? "stop" : "play"}
          onClick={() => engine.togglePlay()}
          title="再生 / 停止 (Space)"
          data-testid="play-btn"
        >
          {snap.playing ? "停止" : "再生"}
        </Button>

        <Button
          variant={state.forceLoop ? "primary" : "secondary"}
          size="sm"
          iconStart="repeat"
          onClick={() => ui.set({ forceLoop: !state.forceLoop })}
          title="ループ再生切替"
          aria-pressed={state.forceLoop}
        >
          {!compact && "ループ"}
        </Button>

        <Button
          variant="secondary"
          size="sm"
          iconStart="zap"
          onClick={() => engine.triggerOneShot(state.randomPitch)}
          title="連打試聴 (R) — 前の音を止めずに重ねて発音"
          data-testid="burst-btn"
        >
          連打
        </Button>

        <button
          type="button"
          className={`se-chip ${state.randomPitch ? "is-active" : ""}`}
          onClick={() => ui.set({ randomPitch: !state.randomPitch })}
          title="連打時の ±8% ランダムピッチ揺らぎ"
        >
          ±Pitch
        </button>

        <button
          type="button"
          className={`se-chip ${state.autoPlayOnEdit ? "is-active" : ""}`}
          data-testid="auto-audition-btn"
          onClick={() => ui.set({ autoPlayOnEdit: !state.autoPlayOnEdit })}
          title="ノブやスライダーを離した瞬間に自動で 1 ショット試聴"
        >
          自動試聴
        </button>
      </div>

      {state.midiDevice && (
        <Badge tone="primary" dot>
          {`MIDI: ${state.midiDevice.slice(0, 14)}`}
        </Badge>
      )}
      {snap.rendering && (
        <span className="se-mono se-muted" style={{ fontSize: 10 }}>
          DSP…
        </span>
      )}

      <span className="se-audition__sep" />

      <div className="se-audition__group" role="group" aria-label="再生環境モニター">
        <span className="se-audition__label">
          <Icon name="headphones" size={14} />
          {!compact && "モニター"}
        </span>
        <div className="se-seg">
          {MONITOR_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`se-seg__btn ${state.monitorMode === opt.id ? "is-active" : ""}`}
              onClick={() => ui.set({ monitorMode: opt.id })}
              title={opt.title}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {!compact && (
        <>
          <span className="se-audition__sep" />
          <div className="se-audition__group" role="group" aria-label="BGM 風ノイズ重ね">
            <span className="se-audition__label">BGM重ね</span>
            <div className="se-seg">
              {BGM_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`se-seg__btn ${state.bgmLevel === opt.id ? "is-active" : ""}`}
                  onClick={() => ui.set({ bgmLevel: opt.id })}
                  title="ゲーム BGM ベッドを重ねて抜けを確認"
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </>
      )}

      {state.soloNodeId && (
        <>
          <span className="se-audition__sep" />
          <Badge tone="primary" dot>
            SOLO: {state.soloNodeId}
          </Badge>
          <Button size="sm" variant="ghost" iconStart="x" onClick={() => ui.set({ soloNodeId: null })} title="ソロ解除" />
        </>
      )}

      {hasBefore && (
        <>
          <span className="se-audition__sep" />
          <Button
            size="sm"
            variant={state.compareBefore ? "primary" : "secondary"}
            onClick={() => {
              const next = !state.compareBefore;
              ui.set({ compareBefore: next });
              engine.play(0);
            }}
            data-testid="compare-ab-btn"
          >
            {state.compareBefore ? "A: 外部変更前を再生中" : "A/B 変更前を聴く"}
          </Button>
        </>
      )}

      <span className="se-grow" />

      <div className="se-audition__group">
        <Icon name="volume" size={14} className="se-muted" />
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={state.volume}
          aria-label="音量"
          className="se-vol-slider"
          onChange={(e) => ui.set({ volume: Number(e.target.value) })}
        />
        <span className="se-time-readout">
          {Math.round(snap.playheadSec * 1000)} / {Math.round(snap.durationSec * 1000)} ms
        </span>
      </div>
    </div>
  );
}
