// Web MIDI API 接続ヘルパ（外部鍵盤からのリアルタイム音階試聴・未対応環境では無エラーで自動無効化）。

interface MidiMessageEventLike {
  readonly data: Uint8Array | null;
}

interface MidiInputLike {
  readonly name?: string | null;
  onmidimessage: ((ev: MidiMessageEventLike) => void) | null;
}

interface MidiAccessLike {
  readonly inputs: { values(): IterableIterator<MidiInputLike> };
  onstatechange: (() => void) | null;
}

interface NavigatorWithMidi {
  requestMIDIAccess?: () => Promise<MidiAccessLike>;
}

export interface MidiController {
  dispose(): void;
}

export function attachMidiController(options: {
  onNoteOn: (semitonesFromC4: number, velocityNorm: number) => void;
  onStatus: (deviceName: string | null) => void;
}): MidiController {
  let disposed = false;
  let access: MidiAccessLike | null = null;
  const bound: MidiInputLike[] = [];

  const detachInputs = (): void => {
    for (const inp of bound) {
      inp.onmidimessage = null;
    }
    bound.length = 0;
  };

  const syncInputs = (): void => {
    if (disposed || !access) return;
    detachInputs();
    let firstName: string | null = null;
    for (const input of access.inputs.values()) {
      if (!firstName) firstName = input.name || "MIDI Keyboard";
      input.onmidimessage = (ev) => {
        if (disposed || !ev.data || ev.data.length < 3) return;
        const status = ev.data[0]! & 0xf0;
        const note = ev.data[1]!;
        const vel = ev.data[2]!;
        if (status === 0x90 && vel > 0) {
          options.onNoteOn(note - 60, Math.max(0.12, Math.min(1, vel / 127)));
        }
      };
      bound.push(input);
    }
    options.onStatus(firstName);
  };

  const nav = typeof navigator !== "undefined" ? (navigator as unknown as NavigatorWithMidi) : null;
  if (nav && typeof nav.requestMIDIAccess === "function") {
    nav.requestMIDIAccess().then(
      (midi) => {
        if (disposed) return;
        access = midi;
        access.onstatechange = () => syncInputs();
        syncInputs();
      },
      () => {
        if (!disposed) options.onStatus(null);
      },
    );
  }

  return {
    dispose() {
      disposed = true;
      detachInputs();
      if (access) access.onstatechange = null;
      access = null;
    },
  };
}
