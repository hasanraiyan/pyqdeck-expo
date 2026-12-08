import React, { useEffect, useMemo, useState } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { WebView } from 'react-native-webview';
import * as FileSystem from 'expo-file-system/legacy';
import { Feather } from '@expo/vector-icons';
import { COLORS, FONTS } from '../theme/colors';
import { TopicNotesPdf } from '../types/syllabus';
import { CircleLoader } from './CircleLoader';

const PDFJS_VERSION = '3.11.174';
const PDF_CACHE_DIR = `${FileSystem.cacheDirectory ?? ''}topic-pdfs/`;
const MAX_INLINE_BASE64_BYTES = 15 * 1024 * 1024;

const hashUrl = (input: string): string => {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ ch, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
};

const buildPdfHtml = (source: { url: string; base64?: string | null }) => {
  const safeUrl = JSON.stringify(source.url);
  const safeB64 = source.base64 ? JSON.stringify(source.base64) : 'null';

  return `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=5.0, user-scalable=yes" />
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #f5f5f7;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      -webkit-user-select: none;
      user-select: none;
      -webkit-touch-callout: none;
    }
    #pages {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
      padding: 8px 8px 20px;
    }
    .page-slot {
      width: 100%;
      max-width: 900px;
      background: #ffffff;
      border-radius: 6px;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #9ca3af;
      font-size: 12px;
    }
    .page-slot canvas {
      display: block;
      width: 100%;
      height: auto;
    }
    #error {
      display: none;
      padding: 32px 16px;
      text-align: center;
      color: #b91c1c;
      font-size: 14px;
    }
  </style>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VERSION}/pdf.min.js"></script>
</head>
<body oncontextmenu="return false;">
  <div id="error">Could not render this PDF. Please check your connection and retry.</div>
  <div id="pages"></div>
  <script>
    (function () {
      var url = ${safeUrl};
      var b64 = ${safeB64};
      var pagesEl = document.getElementById('pages');
      var errorEl = document.getElementById('error');

      function post(msg) {
        if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
          window.ReactNativeWebView.postMessage(JSON.stringify(msg));
        }
      }

      if (!window.pdfjsLib) {
        errorEl.style.display = 'block';
        post({ type: 'error' });
        return;
      }

      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VERSION}/pdf.worker.min.js';

      function decodeBase64ToBytes(str) {
        var binary = atob(str);
        var len = binary.length;
        var bytes = new Uint8Array(len);
        for (var i = 0; i < len; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
      }

      var docInput = b64
        ? { data: decodeBase64ToBytes(b64) }
        : { url: url, withCredentials: false };

      window.pdfjsLib.getDocument(docInput).promise
        .then(function (pdf) {
          var total = pdf.numPages;
          var dpr = Math.min(window.devicePixelRatio || 1.5, 2.25);
          var containerWidth = Math.max(window.innerWidth - 16, 300);
          var defaultHeight = Math.round(containerWidth * 1.414);

          var slots = [];
          var rendered = {};
          var queued = {};
          var queue = [];
          var rendering = false;

          function processQueue() {
            if (rendering || queue.length === 0) return;
            rendering = true;
            var pageNum = queue.shift();
            if (rendered[pageNum]) {
              rendering = false;
              processQueue();
              return;
            }
            pdf.getPage(pageNum)
              .then(function (page) {
                var unscaled = page.getViewport({ scale: 1 });
                var scale = (containerWidth / unscaled.width) * dpr;
                var viewport = page.getViewport({ scale: scale });
                var slot = slots[pageNum - 1];
                var canvas = document.createElement('canvas');
                canvas.width = viewport.width;
                canvas.height = viewport.height;
                var ctx = canvas.getContext('2d');
                return page.render({ canvasContext: ctx, viewport: viewport }).promise.then(function () {
                  slot.innerHTML = '';
                  slot.style.minHeight = '0px';
                  slot.appendChild(canvas);
                  rendered[pageNum] = true;
                  if (pageNum === 1) {
                    post({ type: 'loaded', totalPages: total });
                  }
                });
              })
              .catch(function () {
                // Keep placeholder if a single page fails; continue queue
              })
              .finally(function () {
                rendering = false;
                processQueue();
              });
          }

          function enqueue(pageNum) {
            if (rendered[pageNum] || queued[pageNum]) return;
            queued[pageNum] = true;
            queue.push(pageNum);
            processQueue();
          }

          for (var p = 1; p <= total; p++) {
            var slot = document.createElement('div');
            slot.className = 'page-slot';
            slot.style.minHeight = defaultHeight + 'px';
            slot.dataset.page = String(p);
            pagesEl.appendChild(slot);
            slots.push(slot);
          }

          // Render page 1 immediately so first paint is instant
          enqueue(1);
          if (total > 1) enqueue(2);

          if ('IntersectionObserver' in window) {
            var observer = new IntersectionObserver(
              function (entries) {
                entries.forEach(function (entry) {
                  if (entry.isIntersecting) {
                    var num = Number(entry.target.dataset.page);
                    if (num) enqueue(num);
                    if (num + 1 <= total) enqueue(num + 1);
                  }
                });
              },
              { rootMargin: '700px 0px' }
            );
            slots.forEach(function (s) { observer.observe(s); });
          } else {
            for (var k = 1; k <= total; k++) enqueue(k);
          }
        })
        .catch(function (err) {
          errorEl.style.display = 'block';
          post({ type: 'error', message: err && err.message ? err.message : 'Load failed' });
        });
    })();
  </script>
</body>
</html>`;
};

export const TopicPdfViewer = ({ pdf }: { pdf: TopicNotesPdf }) => {
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [cachedBase64, setCachedBase64] = useState<string | null | undefined>(
    Platform.OS === 'web' ? null : undefined
  );

  useEffect(() => {
    if (Platform.OS === 'web') {
      setCachedBase64(null);
      return;
    }
    let cancelled = false;
    setCachedBase64(undefined);
    setLoading(true);
    setFailed(false);

    (async () => {
      try {
        if (!FileSystem.cacheDirectory) {
          if (!cancelled) setCachedBase64(null);
          return;
        }
        const localPath = `${PDF_CACHE_DIR}${hashUrl(pdf.url)}.pdf`;
        let info = await FileSystem.getInfoAsync(localPath);
        if (!info.exists || !info.size) {
          await FileSystem.makeDirectoryAsync(PDF_CACHE_DIR, { intermediates: true }).catch(() => {});
          const downloaded = await FileSystem.downloadAsync(pdf.url, localPath);
          if (downloaded.status >= 200 && downloaded.status < 300) {
            info = await FileSystem.getInfoAsync(localPath);
          }
        }
        if (info.exists && info.size && info.size <= MAX_INLINE_BASE64_BYTES) {
          const b64 = await FileSystem.readAsStringAsync(localPath, {
            encoding: FileSystem.EncodingType.Base64,
          });
          if (!cancelled) {
            setCachedBase64(b64);
            return;
          }
        }
      } catch {
        // Fall back to streaming URL inside WebView
      }
      if (!cancelled) setCachedBase64(null);
    })();

    return () => {
      cancelled = true;
    };
  }, [pdf.url, reloadKey]);

  const html = useMemo(() => {
    if (cachedBase64 === undefined) return '';
    return buildPdfHtml({ url: pdf.url, base64: cachedBase64 });
  }, [pdf.url, cachedBase64]);

  const retry = () => {
    setFailed(false);
    setLoading(true);
    setReloadKey((k) => k + 1);
  };

  if (Platform.OS === 'web') {
    return (
      <View style={styles.container}>
        <iframe
          key={reloadKey}
          src={pdf.url}
          title={pdf.fileName || 'Topic Notes PDF'}
          style={{ flex: 1, width: '100%', height: '100%', border: 'none', minHeight: 520 } as any}
        />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {failed ? (
        <View style={styles.center}>
          <Feather name="alert-circle" size={24} color={COLORS.primary} />
          <Text style={styles.errorText}>Could not load the PDF inside the viewer.</Text>
          <TouchableOpacity style={styles.retryBtn} onPress={retry} activeOpacity={0.75}>
            <Text style={styles.retryText}>Retry</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View style={styles.webWrap}>
          {html ? (
            <WebView
              key={`${pdf.url}:${reloadKey}:${cachedBase64 ? 'cached' : 'net'}`}
              source={{ html }}
              originWhitelist={['*']}
              javaScriptEnabled
              domStorageEnabled
              allowFileAccess={false}
              setSupportMultipleWindows={false}
              onMessage={(e) => {
                try {
                  const msg = JSON.parse(e.nativeEvent.data);
                  if (msg.type === 'loaded') setLoading(false);
                  if (msg.type === 'error') {
                    setLoading(false);
                    setFailed(true);
                  }
                } catch {}
              }}
              onError={() => {
                setLoading(false);
                setFailed(true);
              }}
              style={styles.webView}
            />
          ) : null}
          {loading && (
            <View style={styles.loaderOverlay} pointerEvents="none">
              <CircleLoader color={COLORS.primary} dotSize={6} size={40} />
              <Text style={styles.loadingText}>Rendering PDF...</Text>
            </View>
          )}
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  webWrap: { flex: 1, position: 'relative' },
  webView: { flex: 1, backgroundColor: '#f5f5f7' },
  loaderOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.88)',
    gap: 10,
  },
  loadingText: { fontSize: 12.5, color: COLORS.textSubtle },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 10,
  },
  errorText: { fontSize: 13.5, color: COLORS.textMuted, textAlign: 'center' },
  retryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: COLORS.primary,
  },
  retryText: { color: '#fff', fontSize: 13, fontFamily: FONTS.bodySemi },
});
