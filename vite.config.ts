import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// @novnc/novnc 1.7.0 runs a top-level `await _checkWebCodecsH264DecodeSupport()`
// in core/util/browser.js. On mobile Chromium (e.g. Android 15/16 MediaCodec,
// noVNC #2034), `decoder.flush()` can hang forever with no timeout, deadlocking
// dynamic import('./DesktopPane') on "Loading desktop…". Make the probe
// non-blocking, timeout-bounded, and leak-free in both dev and production builds.
const NOVNC_BROWSER_RE = /@novnc[\\/]+novnc[\\/]+core[\\/]+util[\\/]+browser\.js(?:\?|$)/;
const NOVNC_TLA_RE = /async function _checkWebCodecsH264DecodeSupport\(\)\s*\{[\s\S]*?supportsWebCodecsH264Decode\s*=\s*await\s+_checkWebCodecsH264DecodeSupport\(\);/;

const SAFE_WEBCODECS_PROBE = `async function _checkWebCodecsH264DecodeSupport() {
    if (!('VideoDecoder' in window) || typeof VideoDecoder.isConfigSupported !== 'function') {
        return false;
    }

    const config = {
        codec: 'avc1.42401f',
        codedWidth: 1920,
        codedHeight: 1080,
        optimizeForLatency: true,
    };

    let decoder = null;
    let timer = null;
    try {
        const support = await Promise.race([
            VideoDecoder.isConfigSupported(config),
            new Promise((resolve) => { timer = setTimeout(() => resolve({ supported: false }), 1500); }),
        ]);
        clearTimeout(timer);
        timer = null;
        if (!support || !support.supported) {
            return false;
        }

        const data = new Uint8Array(Base64.decode(
            'AAAAAWdCwBTZnpuAgICgAAADACAAAAZB4oVNAAAAAWjJYyyAAAABBgX//4Hc' +
            'Rem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY0IHIzMTA4IDMxZTE5Zjkg' +
            'LSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDIz' +
            'IC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9u' +
            'czogY2FiYWM9MCByZWY9NSBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgxOjB4' +
            'MTExIG1lPWhleCBzdWJtZT04IHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4' +
            'ZWRfcmVmPTEgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0yIDh4' +
            'OGRjdD0wIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJv' +
            'bWFfcXBfb2Zmc2V0PS0yIHRocmVhZHM9MSBsb29rYWhlYWRfdGhyZWFkcz0x' +
            'IHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9' +
            'MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVz' +
            'PTAgd2VpZ2h0cD0wIGtleWludD1pbmZpbml0ZSBrZXlpbnRfbWluPTI1IHNj' +
            'ZW5lY3V0PTQwIGludHJhX3JlZnJlc2g9MCByY19sb29rYWhlYWQ9NTAgcmM9' +
            'YWJyIG1idHJlZT0xIGJpdHJhdGU9NDAwIHJhdGV0b2w9MS4wIHFjb21wPTAu' +
            'NjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFx' +
            'PTE6MS4wMACAAAABZYiEBrxmKAAPVccAAS044AA5DRJMnkycJk4TPw=='));

        let gotframe = false;
        let error = null;

        decoder = new VideoDecoder({
            output: (frame) => { gotframe = true; frame.close(); },
            error: (e) => { error = e; },
        });
        const chunk = new EncodedVideoChunk({
            timestamp: 0,
            type: 'key',
            data: data,
        });

        decoder.configure(config);
        decoder.decode(chunk);

        const flushed = await Promise.race([
            decoder.flush().then(() => true, (e) => { error = e; return false; }),
            new Promise((resolve) => { timer = setTimeout(() => resolve(false), 1500); }),
        ]);
        clearTimeout(timer);
        timer = null;

        return Boolean(flushed && gotframe && error === null);
    } catch {
        return false;
    } finally {
        if (timer !== null) {
            clearTimeout(timer);
        }
        try {
            if (decoder && decoder.state !== 'closed') {
                decoder.close();
            }
        } catch {}
    }
}
void _checkWebCodecsH264DecodeSupport()
    .then((supported) => { supportsWebCodecsH264Decode = supported; })
    .catch(() => { supportsWebCodecsH264Decode = false; });`;

function noVncMobileWebCodecsPlugin(): Plugin {
  return {
    name: 'novnc-nonblocking-webcodecs',
    enforce: 'pre',
    transform(code, id) {
      if (!NOVNC_BROWSER_RE.test(id)) return null;
      if (!NOVNC_TLA_RE.test(code)) return null;
      return { code: code.replace(NOVNC_TLA_RE, SAFE_WEBCODECS_PROBE), map: null };
    },
  };
}

export default defineConfig({
  plugins: [noVncMobileWebCodecsPlugin(), react()],
  optimizeDeps: { exclude: ['@novnc/novnc'] },
  build: { outDir: 'dist/client', emptyOutDir: true },
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
});
