// Web: plays a voice sample (base64 mp3) from a Blob URL with an <audio> element (see samplePlayer.ts).
let audio: HTMLAudioElement | null = null;
let url = '';

export function stopSample() {
  if (audio) {
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
  }
  if (url) URL.revokeObjectURL(url);
  audio = null;
  url = '';
}

export async function playSample(base64: string, mime: string, onEnd: () => void): Promise<boolean> {
  stopSample();
  let a: HTMLAudioElement | null = null;
  try {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    url = URL.createObjectURL(new Blob([bytes], { type: mime || 'audio/mpeg' }));
    const el = new Audio(url);
    a = el;
    audio = el;
    const end = () => {
      if (audio !== el) return;
      stopSample();
      onEnd();
    };
    el.onended = end;
    el.onerror = end;
    await el.play();
    return audio === el;
  } catch {
    if (!a || audio === a) stopSample(); // not when a newer sample already replaced it
    return false;
  }
}
