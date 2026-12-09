import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import { Button } from './UI.tsx';
import { IconX } from './Icons.tsx';

/** Renders text as an SVG QR code (generated locally, nothing is sent anywhere). */
export function QRCodeView({ text }: { text: string }) {
  const [svg, setSvg] = useState('');
  useEffect(() => {
    let alive = true;
    QRCode.toString(text, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#0d0f14', light: '#ffffff' } })
      .then((s) => alive && setSvg(s))
      .catch(() => alive && setSvg(''));
    return () => {
      alive = false;
    };
  }, [text]);
  return <div className="qr aspect-square w-full" data-testid="qr" dangerouslySetInnerHTML={{ __html: svg }} />;
}

/**
 * Camera QR scanner for the web (Safari iOS supports getUserMedia in secure contexts).
 * In the iOS app the native AVFoundation scanner is used instead.
 */
export function QRScanner({ onResult, onClose }: { onResult: (text: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let raf = 0;
    let stopped = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        const v = videoRef.current;
        if (!v || stopped) return;
        v.srcObject = stream;
        v.setAttribute('playsinline', 'true');
        await v.play();
        let last = 0;
        const tick = (ts: number) => {
          if (stopped) return;
          raf = requestAnimationFrame(tick);
          if (ts - last < 180 || !ctx || v.readyState < 2) return;
          last = ts;
          const w = 480;
          const h = Math.round((v.videoHeight / v.videoWidth) * w) || 480;
          canvas.width = w;
          canvas.height = h;
          ctx.drawImage(v, 0, 0, w, h);
          const img = ctx.getImageData(0, 0, w, h);
          const code = jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' });
          if (code?.data) {
            stopped = true;
            onResult(code.data);
          }
        };
        raf = requestAnimationFrame(tick);
      } catch (e) {
        setError((e as Error).name === 'NotAllowedError' ? 'Permissão da câmera negada. Ative-a nos ajustes do navegador.' : 'Não foi possível abrir a câmera.');
      }
    })();
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onResult]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black">
      <video ref={videoRef} className="absolute inset-0 h-full w-full object-cover" muted playsInline />
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="h-64 w-64 rounded-[28px] border-[3px] border-white/90 shadow-[0_0_0_100vmax_rgb(0_0_0/0.45)]" />
      </div>
      <div className="safe-top relative flex justify-end p-4">
        <button onClick={onClose} className="press flex h-11 w-11 items-center justify-center rounded-full bg-white/20 text-white backdrop-blur" aria-label="Fechar">
          <IconX />
        </button>
      </div>
      <div className="safe-bottom relative mt-auto p-6 text-center text-white">
        {error ? (
          <>
            <p className="mb-4">{error}</p>
            <Button onClick={onClose}>Fechar</Button>
          </>
        ) : (
          <p className="text-[15px] text-white/85">Aponte para o QR Code exibido no outro dispositivo</p>
        )}
      </div>
    </div>
  );
}
